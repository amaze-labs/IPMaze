package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var (
	ipmazeURL string
	siteID    string
	token     string

	intervalSeconds         int
	speedtestTimeoutSeconds int
	httpTimeoutSeconds      int
	speedtestServerID       string
	publicIPURL             string
	reportPublicIP          bool
)

func mustEnv(key string) string {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		slog.Error("missing required environment variable", "key", key)
		os.Exit(2)
	}
	return v
}

func envOr(key, def string) string {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def
	}
	return v
}

func envBool(key string, def bool) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if v == "" {
		return def
	}
	return v != "false"
}

func envInt(key string, def, min int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		slog.Warn("invalid integer env, using default", "key", key, "value", v, "default", def)
		return def
	}
	if n < min {
		return min
	}
	return n
}

func parseLogLevel(s string) slog.Level {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "DEBUG":
		return slog.LevelDebug
	case "WARN", "WARNING":
		return slog.LevelWarn
	case "ERROR":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

func loadConfig() {
	level := parseLogLevel(envOr("AGENT_LOG_LEVEL", "INFO"))
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level})))

	ipmazeURL = strings.TrimRight(mustEnv("IPMAZE_URL"), "/")
	siteID = mustEnv("IPMAZE_SITE_ID")
	token = mustEnv("IPMAZE_TOKEN")
	if !strings.HasPrefix(ipmazeURL, "https://") {
		slog.Warn("IPMAZE_URL is not https:// — the API token travels in " +
			"cleartext on every report; anyone on the path can read it. " +
			"Use HTTPS for anything beyond a trusted local network.")
	}

	intervalSeconds = envInt("AGENT_INTERVAL_SECONDS", 3600, 60)
	speedtestTimeoutSeconds = envInt("AGENT_SPEEDTEST_TIMEOUT_SECONDS", 180, 30)
	httpTimeoutSeconds = envInt("AGENT_HTTP_TIMEOUT_SECONDS", 30, 5)
	speedtestServerID = envOr("AGENT_SPEEDTEST_SERVER_ID", "")
	publicIPURL = envOr("AGENT_PUBLIC_IP_URL", "https://api.ipify.org?format=json")
	reportPublicIP = envBool("AGENT_REPORT_PUBLIC_IP", true)
}

// Hard cap on any HTTP response body the agent reads. Both peers
// (the IPMaze API and the public-IP service) answer with a few hundred
// bytes; anything bigger is a misconfigured endpoint or an attack.
const maxResponseBytes = 64 << 10

// reportClient carries the Bearer token, so it must never follow a
// redirect: Go re-sends the Authorization header to same-host targets
// (and a permissive proxy chain can still bounce the request elsewhere).
// ErrUseLastResponse surfaces the 3xx itself as the final response.
var reportClient = &http.Client{
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

type speedtestResult struct {
	Ping struct {
		Latency float64 `json:"latency"`
	} `json:"ping"`
	Download struct {
		Bandwidth float64 `json:"bandwidth"`
	} `json:"download"`
	Upload struct {
		Bandwidth float64 `json:"bandwidth"`
	} `json:"upload"`
	Server struct {
		Name     string `json:"name"`
		Location string `json:"location"`
	} `json:"server"`
	ISP string `json:"isp"`
}

type agentPayload struct {
	DownloadMbps float64  `json:"download_mbps"`
	UploadMbps   float64  `json:"upload_mbps"`
	PingMs       *float64 `json:"ping_ms,omitempty"`
	Server       string   `json:"server,omitempty"`
	ISP          string   `json:"isp,omitempty"`
	PublicIP     string   `json:"public_ip,omitempty"`
}

// roundTo rounds v to the given number of decimal places using
// half-away-from-zero semantics. `math.Round` implements exactly
// that contract, replacing the previous sign-split manual offset
// (`int64(v*p+0.5)` for non-negative, `int64(v*p-0.5)` for
// negative) — easier to read, no `int64` overflow at the extremes,
// and matches the intent of "round to N decimals" precisely.
func roundTo(v float64, decimals int) float64 {
	p := 1.0
	for i := 0; i < decimals; i++ {
		p *= 10
	}
	return math.Round(v*p) / p
}

func toMbps(bytesPerSec float64) float64 {
	return roundTo((bytesPerSec*8)/1_000_000, 2)
}

func runSpeedtest(ctx context.Context) (*speedtestResult, error) {
	args := []string{"--accept-license", "--accept-gdpr", "-f", "json"}
	if speedtestServerID != "" {
		args = append(args, "-s", speedtestServerID)
	}
	slog.Info("running speedtest CLI", "args", args)
	cctx, cancel := context.WithTimeout(ctx, time.Duration(speedtestTimeoutSeconds)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "speedtest", args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("speedtest failed: %w (stderr: %s)", err, strings.TrimSpace(stderr.String()))
	}
	var r speedtestResult
	if err := json.Unmarshal(stdout.Bytes(), &r); err != nil {
		head := stdout.String()
		if len(head) > 500 {
			head = head[:500]
		}
		return nil, fmt.Errorf("speedtest output not JSON: %w (head: %s)", err, head)
	}
	return &r, nil
}

// validIPv4 returns the canonical dotted-quad form of s if it parses
// as an IPv4 address, or "" otherwise. We reject anything that isn't
// IPv4 because the server-side Site.current_public_ip column stores
// an IPv4 string (IPv6 support would need a schema change) and we'd
// rather drop the field than send a value the API will reject.
func validIPv4(s string) string {
	ip := net.ParseIP(strings.TrimSpace(s))
	if ip == nil {
		return ""
	}
	v4 := ip.To4()
	if v4 == nil {
		return ""
	}
	return v4.String()
}

func fetchPublicIP(ctx context.Context) string {
	if !reportPublicIP || publicIPURL == "" {
		return ""
	}
	cctx, cancel := context.WithTimeout(ctx, time.Duration(httpTimeoutSeconds)*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, publicIPURL, nil)
	if err != nil {
		slog.Warn("public IP request build failed", "error", err)
		return ""
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Warn("public IP lookup failed", "error", err)
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		slog.Warn("public IP lookup non-2xx", "status", resp.StatusCode)
		return ""
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		slog.Warn("public IP read failed", "error", err)
		return ""
	}
	// `raw` holds whatever the service returned (after light JSON
	// unwrap); `validIPv4` is the gate that decides whether it ships.
	// Anything else — HTML error page, IPv6, junk — is logged and
	// dropped so we never POST a garbage `public_ip` string to the API.
	var raw string
	if strings.Contains(resp.Header.Get("Content-Type"), "json") {
		var data map[string]any
		if err := json.Unmarshal(body, &data); err == nil {
			for _, k := range []string{"ip", "origin", "address"} {
				if v, ok := data[k].(string); ok {
					if t := strings.TrimSpace(v); t != "" {
						raw = t
						break
					}
				}
			}
		}
	}
	if raw == "" {
		raw = strings.TrimSpace(string(body))
	}
	ip := validIPv4(raw)
	if ip == "" {
		// Truncate the logged payload so an HTML error page from a
		// captive portal or a misconfigured endpoint doesn't blow up
		// the agent log.
		head := raw
		if len(head) > 80 {
			head = head[:80]
		}
		slog.Warn("public IP response is not a valid IPv4, dropping", "value", head)
		return ""
	}
	return ip
}

func buildPayload(ctx context.Context, st *speedtestResult) agentPayload {
	p := agentPayload{
		DownloadMbps: toMbps(st.Download.Bandwidth),
		UploadMbps:   toMbps(st.Upload.Bandwidth),
		ISP:          st.ISP,
	}
	if st.Ping.Latency > 0 {
		v := roundTo(st.Ping.Latency, 2)
		p.PingMs = &v
	}
	parts := []string{}
	if st.Server.Name != "" {
		parts = append(parts, st.Server.Name)
	}
	if st.Server.Location != "" {
		parts = append(parts, st.Server.Location)
	}
	if len(parts) > 0 {
		p.Server = strings.Join(parts, " — ")
	}
	if ip := fetchPublicIP(ctx); ip != "" {
		p.PublicIP = ip
	}
	return p
}

func postReport(ctx context.Context, p agentPayload) error {
	body, err := json.Marshal(p)
	if err != nil {
		return err
	}
	url := fmt.Sprintf("%s/api/sites/%s/agent/report", ipmazeURL, siteID)
	cctx, cancel := context.WithTimeout(ctx, time.Duration(httpTimeoutSeconds)*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	slog.Info("reporting",
		"url", url,
		"download_mbps", p.DownloadMbps,
		"upload_mbps", p.UploadMbps,
		"ping_ms", p.PingMs,
	)
	resp, err := reportClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		respBody, _ := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
		head := string(respBody)
		if len(head) > 500 {
			head = head[:500]
		}
		return fmt.Errorf("report rejected: %d %s", resp.StatusCode, head)
	}
	return nil
}

func runCycle(ctx context.Context) {
	st, err := runSpeedtest(ctx)
	if err != nil {
		slog.Error("speedtest cycle failed", "error", err)
		return
	}
	if err := postReport(ctx, buildPayload(ctx, st)); err != nil {
		slog.Error("report cycle failed", "error", err)
	}
}

func main() {
	loadConfig()

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	slog.Info("IPMaze agent starting",
		"target", ipmazeURL,
		"site", siteID,
		"interval_seconds", intervalSeconds,
	)

	interval := time.Duration(intervalSeconds) * time.Second
	for {
		cycleStart := time.Now()
		runCycle(ctx)

		sleep := interval - time.Since(cycleStart)
		if sleep < 0 {
			sleep = 0
		}
		slog.Info("sleeping until next cycle", "duration", sleep.String())

		select {
		case <-ctx.Done():
			slog.Info("agent stopped", "reason", ctx.Err())
			return
		case <-time.After(sleep):
		}
	}
}

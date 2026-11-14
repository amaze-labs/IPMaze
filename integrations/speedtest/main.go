package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// The Ookla speedtest CLI is closed-source and licensed by Ookla for
// personal, non-commercial use. This image does NOT ship it: the agent
// downloads it from Ookla, on the operator's machine, the first time it
// runs — and only once the operator has accepted Ookla's terms by setting
// AGENT_ACCEPT_OOKLA_LICENSE=true. The archive is pinned by version and
// SHA-256; regenerate the checksums when bumping ooklaVersion:
//
//	curl -sSL https://install.speedtest.net/app/cli/ookla-speedtest-${V}-linux-x86_64.tgz  | sha256sum
//	curl -sSL https://install.speedtest.net/app/cli/ookla-speedtest-${V}-linux-aarch64.tgz | sha256sum
const ooklaVersion = "1.2.0"

var ooklaArchives = map[string]struct{ arch, sha256 string }{
	"amd64": {"x86_64", "5690596c54ff9bed63fa3732f818a05dbc2db19ad36ed68f21ca5f64d5cfeeb7"},
	"arm64": {"aarch64", "3953d231da3783e2bf8904b6dd72767c5c6e533e163d3742fd0437affa431bd3"},
}

// What the operator accepts with AGENT_ACCEPT_OOKLA_LICENSE=true.
var ooklaTerms = []string{
	"https://www.speedtest.net/about/eula",
	"https://www.speedtest.net/about/terms",
	"https://www.speedtest.net/about/privacy",
}

// Caps on what the download may weigh: the 1.2.0 archive is ~1 MB and
// the binary ~2.5 MB.
const (
	maxOoklaArchiveBytes = 32 << 20
	maxOoklaBinaryBytes  = 64 << 20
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
	ooklaDir                string

	// Path of the downloaded CLI, set once the download succeeded.
	speedtestBin string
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
	ooklaDir = envOr("AGENT_OOKLA_DIR", defaultOoklaDir())

	if !licenseAccepted(os.Getenv("AGENT_ACCEPT_OOKLA_LICENSE")) {
		slog.Error("the Ookla speedtest CLI is not accepted: it is Ookla's "+
			"software, licensed for personal, non-commercial use, and this "+
			"agent downloads it from Ookla only once you accept its terms. "+
			"Read them, then set AGENT_ACCEPT_OOKLA_LICENSE=true",
			"key", "AGENT_ACCEPT_OOKLA_LICENSE", "terms", strings.Join(ooklaTerms, " "))
		os.Exit(2)
	}
}

// licenseAccepted is true only for an explicit yes: anything else,
// a typo included, is not an acceptance.
func licenseAccepted(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "true", "yes", "1":
		return true
	}
	return false
}

func defaultOoklaDir() string {
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".ookla")
	}
	return filepath.Join(os.TempDir(), "ookla")
}

// ensureSpeedtest returns the path of the Ookla CLI, downloading it from
// Ookla on the first call. A container restart keeps the file; a new
// container (a new image) downloads its own pinned version again.
func ensureSpeedtest(ctx context.Context) (string, error) {
	if speedtestBin != "" {
		return speedtestBin, nil
	}
	a, ok := ooklaArchives[runtime.GOARCH]
	if !ok {
		return "", fmt.Errorf("no Ookla speedtest CLI for architecture %s", runtime.GOARCH)
	}
	dest := filepath.Join(ooklaDir, "speedtest-"+ooklaVersion)
	if fi, err := os.Stat(dest); err == nil && fi.Mode().IsRegular() {
		speedtestBin = dest
		return dest, nil
	}
	url := fmt.Sprintf("https://install.speedtest.net/app/cli/ookla-speedtest-%s-linux-%s.tgz", ooklaVersion, a.arch)
	slog.Info("downloading the Ookla speedtest CLI from Ookla", "url", url)
	archive, err := download(ctx, url, maxOoklaArchiveBytes)
	if err != nil {
		return "", fmt.Errorf("Ookla CLI download failed: %w", err)
	}
	if err := checkSHA256(archive, a.sha256); err != nil {
		return "", err
	}
	if err := os.MkdirAll(ooklaDir, 0o755); err != nil {
		return "", err
	}
	if err := extractSpeedtest(bytes.NewReader(archive), dest); err != nil {
		return "", err
	}
	speedtestBin = dest
	return dest, nil
}

func download(ctx context.Context, url string, limit int64) ([]byte, error) {
	cctx, cancel := context.WithTimeout(ctx, time.Duration(speedtestTimeoutSeconds)*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > limit {
		return nil, fmt.Errorf("larger than %d bytes", limit)
	}
	return body, nil
}

func checkSHA256(data []byte, want string) error {
	sum := sha256.Sum256(data)
	if got := hex.EncodeToString(sum[:]); got != want {
		return fmt.Errorf("Ookla CLI archive checksum mismatch: got %s, want %s", got, want)
	}
	return nil
}

// extractSpeedtest writes the archive's top-level `speedtest` file, and
// nothing else, to dest (through a temporary file, so a half-written
// binary is never left at dest).
func extractSpeedtest(r io.Reader, dest string) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return errors.New("no speedtest binary in the Ookla archive")
		}
		if err != nil {
			return err
		}
		if h.Typeflag != tar.TypeReg || filepath.Clean(h.Name) != "speedtest" {
			continue
		}
		if h.Size > maxOoklaBinaryBytes {
			return fmt.Errorf("speedtest binary larger than %d bytes", maxOoklaBinaryBytes)
		}
		tmp, err := os.CreateTemp(filepath.Dir(dest), ".speedtest-*")
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(tmp, io.LimitReader(tr, maxOoklaBinaryBytes))
		closeErr := tmp.Close()
		if err := errors.Join(copyErr, closeErr, os.Chmod(tmp.Name(), 0o755)); err != nil {
			os.Remove(tmp.Name())
			return err
		}
		if err := os.Rename(tmp.Name(), dest); err != nil {
			os.Remove(tmp.Name())
			return err
		}
		return nil
	}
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
	bin, err := ensureSpeedtest(ctx)
	if err != nil {
		return nil, err
	}
	// The operator accepted Ookla's terms with AGENT_ACCEPT_OOKLA_LICENSE
	// (loadConfig exits otherwise); these flags pass that acceptance on.
	args := []string{"--accept-license", "--accept-gdpr", "-f", "json"}
	if speedtestServerID != "" {
		args = append(args, "-s", speedtestServerID)
	}
	slog.Info("running speedtest CLI", "args", args)
	cctx, cancel := context.WithTimeout(ctx, time.Duration(speedtestTimeoutSeconds)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, bin, args...)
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

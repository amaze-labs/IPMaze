// IPMaze position agent (#502): keeps a mobile site's latitude / longitude
// current from a GPS source, through the public API.
//
// Every POSITION_INTERVAL_SECONDS it reads one fix from POSITION_SOURCE
// (signalk, gpsd, nmea0183, http — sources.go) and, when the site moved at
// least POSITION_MIN_MOVE_METERS from the coordinates IPMaze holds, writes
// them with PUT /api/sites/{id}. Nothing else of the site is touched.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const maxResponseBytes = 1 << 20

// config is everything the agent reads from the environment.
type config struct {
	ipmazeURL    string
	siteID       string
	token        string
	extraHeaders map[string]string

	source      string
	interval    time.Duration
	minMove     float64 // metres
	maxAge      time.Duration
	httpTimeout time.Duration
	readTimeout time.Duration
	runOnce     bool
	src         positionSource
}

// fix is one position reading. at is zero when the source gives no time.
type fix struct {
	lat, lon float64
	at       time.Time
}

func (f fix) valid() error {
	if math.IsNaN(f.lat) || math.IsNaN(f.lon) || math.IsInf(f.lat, 0) || math.IsInf(f.lon, 0) {
		return errors.New("not a number")
	}
	if f.lat < -90 || f.lat > 90 {
		return fmt.Errorf("latitude %.6f out of range", f.lat)
	}
	if f.lon < -180 || f.lon > 180 {
		return fmt.Errorf("longitude %.6f out of range", f.lon)
	}
	// 0,0 is what many receivers send before they have a fix.
	if f.lat == 0 && f.lon == 0 {
		return errors.New("0,0: the receiver has no fix")
	}
	return nil
}

// ---------------------------------------------------------------- env

// configError is a configuration problem: exit code 2, the variable named.
type configError struct{ key, msg string }

func (e configError) Error() string { return e.key + ": " + e.msg }

type env func(string) string

func (g env) str(key, def string) string {
	v := strings.TrimSpace(g(key))
	if v == "" {
		return def
	}
	return v
}

func (g env) required(key string) (string, error) {
	v := strings.TrimSpace(g(key))
	if v == "" {
		return "", configError{key, "missing required environment variable"}
	}
	return v, nil
}

func (g env) seconds(key string, def, min int) (time.Duration, error) {
	v := strings.TrimSpace(g(key))
	if v == "" {
		return time.Duration(def) * time.Second, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < min {
		return 0, configError{key, fmt.Sprintf("a whole number of seconds, at least %d", min)}
	}
	return time.Duration(n) * time.Second, nil
}

func (g env) bool(key string) bool {
	switch strings.ToLower(strings.TrimSpace(g(key))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

func loadConfig(get env) (config, error) {
	var c config
	var err error
	// Every missing required variable at once, so the operator fixes them in one go.
	var missing []string
	need := func(key string) string {
		v, e := get.required(key)
		if e != nil {
			missing = append(missing, key)
		}
		return v
	}
	c.ipmazeURL = strings.TrimRight(need("IPMAZE_URL"), "/")
	c.siteID = need("IPMAZE_SITE_ID")
	c.token = need("IPMAZE_TOKEN")
	c.source = strings.ToLower(need("POSITION_SOURCE"))
	if len(missing) > 0 {
		return c, configError{strings.Join(missing, ", "), "missing required environment variable"}
	}
	if !strings.HasPrefix(c.ipmazeURL, "https://") && !strings.HasPrefix(c.ipmazeURL, "http://") {
		return c, configError{"IPMAZE_URL", "must start with https:// (or http:// on a trusted network)"}
	}
	if c.extraHeaders, err = parseExtraHeaders(get("IPMAZE_EXTRA_HEADERS")); err != nil {
		return c, configError{"IPMAZE_EXTRA_HEADERS", err.Error()}
	}
	if c.interval, err = get.seconds("POSITION_INTERVAL_SECONDS", 300, 10); err != nil {
		return c, err
	}
	if c.maxAge, err = get.seconds("POSITION_MAX_AGE_SECONDS", 300, 1); err != nil {
		return c, err
	}
	if c.httpTimeout, err = get.seconds("POSITION_HTTP_TIMEOUT_SECONDS", 20, 1); err != nil {
		return c, err
	}
	if c.readTimeout, err = get.seconds("POSITION_READ_TIMEOUT_SECONDS", 30, 1); err != nil {
		return c, err
	}
	mm := get.str("POSITION_MIN_MOVE_METERS", "25")
	if c.minMove, err = strconv.ParseFloat(mm, 64); err != nil || c.minMove < 0 || math.IsNaN(c.minMove) {
		return c, configError{"POSITION_MIN_MOVE_METERS", "a number of metres, 0 or more"}
	}
	c.runOnce = get.bool("POSITION_RUN_ONCE")
	if c.src, err = newSource(c.source, get, c); err != nil {
		return c, err
	}
	return c, nil
}

// ---------------------------------------------------------------- extra headers (as in the speedtest agent, #497)

var reservedHeaders = map[string]bool{
	"Authorization": true, "Content-Type": true, "Host": true, "Content-Length": true,
}

// parseExtraHeaders reads a one-line JSON object of header name → string
// value. Errors never quote a value: values are credentials.
func parseExtraHeaders(raw string) (map[string]string, error) {
	return parseHeaders(raw, reservedHeaders)
}

func parseHeaders(raw string, reserved map[string]bool) (map[string]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var in map[string]string
	if err := json.Unmarshal([]byte(raw), &in); err != nil {
		return nil, errors.New(`not a JSON object of string values, e.g. {"X-Name":"value"}`)
	}
	out := make(map[string]string, len(in))
	for name, value := range in {
		if !validHeaderName(name) {
			return nil, fmt.Errorf("invalid header name %q", name)
		}
		canon := http.CanonicalHeaderKey(name)
		if reserved[canon] {
			return nil, fmt.Errorf("header %s is set by the agent itself", canon)
		}
		if _, dup := out[canon]; dup {
			return nil, fmt.Errorf("header %s given twice", canon)
		}
		if strings.ContainsAny(value, "\r\n\x00") {
			return nil, fmt.Errorf("value of header %s contains a line break or NUL", canon)
		}
		out[canon] = value
	}
	return out, nil
}

// validHeaderName: an RFC 9110 token (letters, digits and !#$%&'*+-.^_`|~).
func validHeaderName(name string) bool {
	if name == "" {
		return false
	}
	for _, c := range name {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		case strings.ContainsRune("!#$%&'*+-.^_`|~", c):
		default:
			return false
		}
	}
	return true
}

func headerNames(h map[string]string) []string {
	names := make([]string, 0, len(h))
	for k := range h {
		names = append(names, k)
	}
	sort.Strings(names)
	return names
}

// ---------------------------------------------------------------- IPMaze

type ipmaze struct {
	c      config
	client *http.Client
}

type siteCoords struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

func (m ipmaze) do(ctx context.Context, method string, body any) (siteCoords, error) {
	var out siteCoords
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return out, err
		}
		rd = bytes.NewReader(b)
	}
	cctx, cancel := context.WithTimeout(ctx, m.c.httpTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, method, m.c.ipmazeURL+"/api/sites/"+m.c.siteID, rd)
	if err != nil {
		return out, err
	}
	for k, v := range m.c.extraHeaders {
		req.Header.Set(k, v)
	}
	req.Header.Set("Authorization", "Bearer "+m.c.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := m.client.Do(req)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if resp.StatusCode >= 300 {
		head := string(data)
		if len(head) > 300 {
			head = head[:300]
		}
		return out, fmt.Errorf("IPMaze answered %d: %s", resp.StatusCode, head)
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return out, fmt.Errorf("IPMaze answer is not a site: %w", err)
	}
	return out, nil
}

func (m ipmaze) current(ctx context.Context) (siteCoords, error) {
	return m.do(ctx, http.MethodGet, nil)
}

func (m ipmaze) write(ctx context.Context, f fix) (siteCoords, error) {
	return m.do(ctx, http.MethodPut, siteCoords{Latitude: round6(f.lat), Longitude: round6(f.lon)})
}

// round6: 6 decimals ≈ 0.1 m, more than any GPS gives.
func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }

// distance in metres (haversine).
func distance(lat1, lon1, lat2, lon2 float64) float64 {
	const r = 6371008.8
	rad := math.Pi / 180
	dLat := (lat2 - lat1) * rad
	dLon := (lon2 - lon1) * rad
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * r * math.Asin(math.Min(1, math.Sqrt(a)))
}

// ---------------------------------------------------------------- cycle

type agent struct {
	c     config
	site  ipmaze
	known *siteCoords // what IPMaze holds, as last read or written
	now   func() time.Time
}

// cycle reads one fix and writes it when it is fresh and far enough. The
// returned string says what happened, for the log and the tests.
func (a *agent) cycle(ctx context.Context) (string, error) {
	rctx, cancel := context.WithTimeout(ctx, a.c.readTimeout)
	f, err := a.c.src.read(rctx)
	cancel()
	if err != nil {
		return "", fmt.Errorf("reading the position: %w", err)
	}
	if err := f.valid(); err != nil {
		return "", fmt.Errorf("position refused: %w", err)
	}
	if !f.at.IsZero() {
		if age := a.now().Sub(f.at); age > a.c.maxAge {
			return "", fmt.Errorf("fix is %s old (POSITION_MAX_AGE_SECONDS %s): not written",
				age.Round(time.Second), a.c.maxAge)
		}
	}
	if a.known == nil {
		cur, err := a.site.current(ctx)
		if err != nil {
			return "", fmt.Errorf("reading the site: %w", err)
		}
		a.known = &cur
	}
	moved := distance(a.known.Latitude, a.known.Longitude, f.lat, f.lon)
	if moved < a.c.minMove {
		return fmt.Sprintf("unchanged (moved %.0f m, threshold %.0f m)", moved, a.c.minMove), nil
	}
	written, err := a.site.write(ctx, f)
	if err != nil {
		a.known = nil // read it again next time
		return "", fmt.Errorf("writing the site: %w", err)
	}
	a.known = &written
	return fmt.Sprintf("written %.6f,%.6f (moved %.0f m)", written.Latitude, written.Longitude, moved), nil
}

func parseLogLevel(s string) slog.Level {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "DEBUG":
		return slog.LevelDebug
	case "WARN", "WARNING":
		return slog.LevelWarn
	case "ERROR":
		return slog.LevelError
	}
	return slog.LevelInfo
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr,
		&slog.HandlerOptions{Level: parseLogLevel(os.Getenv("POSITION_LOG_LEVEL"))})))
	c, err := loadConfig(os.Getenv)
	if err != nil {
		var ce configError
		if errors.As(err, &ce) {
			slog.Error("configuration error", "key", ce.key, "error", ce.msg)
		} else {
			slog.Error("configuration error", "error", err)
		}
		os.Exit(2)
	}
	if strings.HasPrefix(c.ipmazeURL, "http://") {
		slog.Warn("IPMAZE_URL is not https:// — the API token travels in cleartext on every request")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	a := &agent{c: c, site: ipmaze{c: c, client: &http.Client{}}, now: time.Now}
	slog.Info("IPMaze position agent starting",
		"target", c.ipmazeURL, "site", c.siteID, "source", c.source, "from", c.src.describe(),
		"interval", c.interval.String(), "min_move_m", c.minMove, "max_age", c.maxAge.String(),
		"extra_headers", strings.Join(headerNames(c.extraHeaders), ","))

	for {
		start := time.Now()
		if what, err := a.cycle(ctx); err != nil {
			slog.Warn("cycle failed", "error", err)
			if c.runOnce {
				os.Exit(1)
			}
		} else {
			slog.Info("cycle done", "result", what)
		}
		if c.runOnce {
			return
		}
		select {
		case <-ctx.Done():
			slog.Info("agent stopped")
			return
		case <-time.After(max(0, c.interval-time.Since(start))):
		}
	}
}

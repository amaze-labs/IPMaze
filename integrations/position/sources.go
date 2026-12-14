package main

// Position sources (POSITION_SOURCE). Each one answers ONE fix per read,
// within the read timeout, and dates it when the source says when it was
// taken (the agent skips a fix older than POSITION_MAX_AGE_SECONDS).

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type positionSource interface {
	read(ctx context.Context) (fix, error)
	describe() string // for the start-up log: never a credential
}

const (
	sourceSignalK  = "signalk"
	sourceGPSD     = "gpsd"
	sourceNMEA0183 = "nmea0183"
	sourceHTTP     = "http"
)

func newSource(name string, get env, c config) (positionSource, error) {
	client := &http.Client{Timeout: c.readTimeout}
	switch name {
	case sourceSignalK:
		base, err := get.required("SIGNALK_URL")
		if err != nil {
			return nil, err
		}
		if err := checkHTTPURL(base); err != nil {
			return nil, configError{"SIGNALK_URL", err.Error()}
		}
		return signalK{base: strings.TrimRight(base, "/"), token: strings.TrimSpace(get("SIGNALK_TOKEN")),
			client: client}, nil
	case sourceGPSD:
		return gpsd{address: get.str("GPSD_ADDRESS", "127.0.0.1:2947")}, nil
	case sourceNMEA0183:
		addr, err := get.required("NMEA_ADDRESS")
		if err != nil {
			return nil, err
		}
		s, err := newNMEA(addr)
		if err != nil {
			return nil, configError{"NMEA_ADDRESS", err.Error()}
		}
		return s, nil
	case sourceHTTP:
		var missing []string
		need := func(k string) string {
			v, e := get.required(k)
			if e != nil {
				missing = append(missing, k)
			}
			return v
		}
		u, lat, lon := need("HTTP_URL"), need("HTTP_LAT_PATH"), need("HTTP_LON_PATH")
		if len(missing) > 0 {
			return nil, configError{strings.Join(missing, ", "), "missing required environment variable (POSITION_SOURCE=http)"}
		}
		if err := checkHTTPURL(u); err != nil {
			return nil, configError{"HTTP_URL", err.Error()}
		}
		h, err := parseHeaders(get("HTTP_HEADERS"), map[string]bool{"Host": true, "Content-Length": true})
		if err != nil {
			return nil, configError{"HTTP_HEADERS", err.Error()}
		}
		return httpJSON{url: u, latPath: lat, lonPath: lon, timePath: strings.TrimSpace(get("HTTP_TIME_PATH")),
			headers: h, client: client}, nil
	}
	return nil, configError{"POSITION_SOURCE", fmt.Sprintf("unknown source %q: one of %s, %s, %s, %s",
		name, sourceSignalK, sourceGPSD, sourceNMEA0183, sourceHTTP)}
}

func checkHTTPURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("an http:// or https:// URL")
	}
	if u.User != nil {
		return errors.New("no credentials in the URL: use the token or headers variable")
	}
	return nil
}

// safeURL is the URL without its query (which may carry a key), for the log.
func safeURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "(invalid URL)"
	}
	u.RawQuery, u.Fragment = "", ""
	return u.String()
}

func getJSON(ctx context.Context, client *http.Client, u string, headers map[string]string) (any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, fmt.Errorf("%s: invalid request", safeURL(u))
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		// A *url.Error quotes the whole URL, query included (it may carry a key).
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, fmt.Errorf("%s: %w", safeURL(u), err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered %d", safeURL(u), resp.StatusCode)
	}
	var out any
	dec := json.NewDecoder(io.LimitReader(resp.Body, maxResponseBytes))
	dec.UseNumber()
	if err := dec.Decode(&out); err != nil {
		return nil, fmt.Errorf("%s did not answer JSON", safeURL(u))
	}
	return out, nil
}

// ---------------------------------------------------------------- Signal K

// signalK reads navigation.position of the server's own vessel through the
// REST API: on a boat, the GPS on NMEA 2000 (or 0183) as Signal K sees it.
type signalK struct {
	base, token string
	client      *http.Client
}

func (s signalK) describe() string { return safeURL(s.base) }

func (s signalK) read(ctx context.Context) (fix, error) {
	var h map[string]string
	if s.token != "" {
		h = map[string]string{"Authorization": "Bearer " + s.token}
	}
	doc, err := getJSON(ctx, s.client, s.base+"/signalk/v1/api/vessels/self/navigation/position", h)
	if err != nil {
		return fix{}, err
	}
	return parseSignalK(doc)
}

// parseSignalK: {"value": {"latitude": .., "longitude": ..}, "timestamp": "..."}.
func parseSignalK(doc any) (fix, error) {
	var f fix
	var err error
	if f.lat, err = numberAt(doc, "value.latitude"); err != nil {
		return f, errors.New("Signal K has no position (navigation.position.value.latitude)")
	}
	if f.lon, err = numberAt(doc, "value.longitude"); err != nil {
		return f, errors.New("Signal K has no position (navigation.position.value.longitude)")
	}
	if ts, err := valueAt(doc, "timestamp"); err == nil {
		if f.at, err = parseTime(ts); err != nil {
			return f, fmt.Errorf("Signal K timestamp: %w", err)
		}
	}
	return f, nil
}

// ---------------------------------------------------------------- gpsd

// gpsd speaks JSON on TCP: WATCH, then the first TPV with a 2D/3D fix.
type gpsd struct{ address string }

func (g gpsd) describe() string { return g.address }

func (g gpsd) read(ctx context.Context) (fix, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", g.address)
	if err != nil {
		return fix{}, err
	}
	defer conn.Close()
	if dl, ok := ctx.Deadline(); ok {
		conn.SetDeadline(dl)
	}
	if _, err := io.WriteString(conn, `?WATCH={"enable":true,"json":true};`+"\n"); err != nil {
		return fix{}, err
	}
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		if f, ok := parseGPSDLine(sc.Bytes()); ok {
			return f, nil
		}
	}
	if err := sc.Err(); err != nil {
		return fix{}, fmt.Errorf("no fix from gpsd: %w", err)
	}
	return fix{}, errors.New("gpsd closed the connection without a fix")
}

func parseGPSDLine(line []byte) (fix, bool) {
	var m struct {
		Class string   `json:"class"`
		Mode  int      `json:"mode"`
		Lat   *float64 `json:"lat"`
		Lon   *float64 `json:"lon"`
		Time  string   `json:"time"`
	}
	if json.Unmarshal(line, &m) != nil || m.Class != "TPV" || m.Mode < 2 || m.Lat == nil || m.Lon == nil {
		return fix{}, false
	}
	f := fix{lat: *m.Lat, lon: *m.Lon}
	if m.Time != "" {
		if t, err := time.Parse(time.RFC3339Nano, m.Time); err == nil {
			f.at = t
		}
	}
	return f, true
}

// ---------------------------------------------------------------- NMEA 0183

// nmeaStream reads sentences from tcp://host:port (a multiplexer, a router,
// a chartplotter), udp://[host]:port (listens: many devices broadcast) or a
// serial device path (its speed set beforehand, e.g. stty -F <dev> 4800).
type nmeaStream struct{ scheme, target string }

func newNMEA(addr string) (nmeaStream, error) {
	switch {
	case strings.HasPrefix(addr, "tcp://"):
		return nmeaStream{"tcp", strings.TrimPrefix(addr, "tcp://")}, nil
	case strings.HasPrefix(addr, "udp://"):
		return nmeaStream{"udp", strings.TrimPrefix(addr, "udp://")}, nil
	case strings.HasPrefix(addr, "/"):
		return nmeaStream{"file", addr}, nil
	}
	return nmeaStream{}, errors.New("tcp://host:port, udp://[host]:port or a device path such as /dev/ttyUSB0")
}

func (n nmeaStream) describe() string { return n.scheme + " " + n.target }

func (n nmeaStream) read(ctx context.Context) (fix, error) {
	var r io.ReadCloser
	switch n.scheme {
	case "tcp":
		var d net.Dialer
		conn, err := d.DialContext(ctx, "tcp", n.target)
		if err != nil {
			return fix{}, err
		}
		r = conn
	case "udp":
		pc, err := net.ListenPacket("udp", n.target)
		if err != nil {
			return fix{}, err
		}
		r = packetReader{pc}
	default:
		f, err := os.Open(n.target)
		if err != nil {
			return fix{}, err
		}
		r = f
	}
	// Closing the source is what unblocks a read on any of the three.
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
		case <-done:
		}
		r.Close()
	}()
	f, err := scanNMEA(r)
	if err != nil && ctx.Err() != nil {
		return fix{}, errors.New("no valid RMC/GGA sentence within the read timeout")
	}
	return f, err
}

// packetReader turns UDP datagrams into one stream of lines.
type packetReader struct{ pc net.PacketConn }

func (p packetReader) Read(b []byte) (int, error) {
	n, _, err := p.pc.ReadFrom(b)
	return n, err
}
func (p packetReader) Close() error { return p.pc.Close() }

func scanNMEA(r io.Reader) (fix, error) {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		if f, ok := parseNMEA(sc.Text()); ok {
			return f, nil
		}
	}
	if err := sc.Err(); err != nil {
		return fix{}, err
	}
	return fix{}, errors.New("stream ended without a valid RMC/GGA sentence")
}

// parseNMEA accepts $xxRMC with status A and $xxGGA with a fix quality,
// from any talker, only with a correct checksum.
func parseNMEA(line string) (fix, bool) {
	line = strings.TrimSpace(line)
	if i := strings.IndexByte(line, '$'); i > 0 {
		line = line[i:] // a TAG block or a prefix before the sentence
	}
	if len(line) < 7 || line[0] != '$' {
		return fix{}, false
	}
	star := strings.LastIndexByte(line, '*')
	if star < 0 || len(line) < star+3 {
		return fix{}, false
	}
	want, err := strconv.ParseUint(line[star+1:star+3], 16, 8)
	if err != nil {
		return fix{}, false
	}
	var sum byte
	for i := 1; i < star; i++ {
		sum ^= line[i]
	}
	if sum != byte(want) {
		return fix{}, false
	}
	fields := strings.Split(line[1:star], ",")
	if len(fields[0]) != 5 {
		return fix{}, false
	}
	switch fields[0][2:] {
	case "RMC":
		// time, status, lat, N/S, lon, E/W, sog, cog, date
		if len(fields) < 10 || fields[2] != "A" {
			return fix{}, false
		}
		f, ok := nmeaLatLon(fields[3], fields[4], fields[5], fields[6])
		if !ok {
			return fix{}, false
		}
		if t, err := time.Parse("020106150405", fields[9]+cut(fields[1], 6)); err == nil {
			f.at = t.UTC()
		}
		return f, true
	case "GGA":
		// time, lat, N/S, lon, E/W, quality
		if len(fields) < 7 || fields[6] == "" || fields[6] == "0" {
			return fix{}, false
		}
		return nmeaLatLon(fields[2], fields[3], fields[4], fields[5])
	}
	return fix{}, false
}

func cut(s string, n int) string {
	if len(s) < n {
		return s
	}
	return s[:n]
}

// nmeaLatLon: ddmm.mmmm / dddmm.mmmm and a hemisphere letter.
func nmeaLatLon(lat, ns, lon, ew string) (fix, bool) {
	la, ok1 := nmeaDegrees(lat, 2)
	lo, ok2 := nmeaDegrees(lon, 3)
	if !ok1 || !ok2 || (ns != "N" && ns != "S") || (ew != "E" && ew != "W") {
		return fix{}, false
	}
	if ns == "S" {
		la = -la
	}
	if ew == "W" {
		lo = -lo
	}
	return fix{lat: la, lon: lo}, true
}

func nmeaDegrees(v string, degDigits int) (float64, bool) {
	if len(v) < degDigits+2 {
		return 0, false
	}
	d, err1 := strconv.Atoi(v[:degDigits])
	m, err2 := strconv.ParseFloat(v[degDigits:], 64)
	if err1 != nil || err2 != nil || m < 0 || m >= 60 {
		return 0, false
	}
	return float64(d) + m/60, true
}

// ---------------------------------------------------------------- HTTP JSON

// httpJSON reads any URL answering JSON (a home-automation hub, a tracker,
// a router's API), the coordinates at dotted paths: "a.b", "list.0.lat".
type httpJSON struct {
	url, latPath, lonPath, timePath string
	headers                         map[string]string
	client                          *http.Client
}

func (h httpJSON) describe() string { return safeURL(h.url) }

func (h httpJSON) read(ctx context.Context) (fix, error) {
	doc, err := getJSON(ctx, h.client, h.url, h.headers)
	if err != nil {
		return fix{}, err
	}
	return h.parse(doc)
}

func (h httpJSON) parse(doc any) (fix, error) {
	var f fix
	var err error
	if f.lat, err = numberAt(doc, h.latPath); err != nil {
		return f, fmt.Errorf("HTTP_LAT_PATH %s: %w", h.latPath, err)
	}
	if f.lon, err = numberAt(doc, h.lonPath); err != nil {
		return f, fmt.Errorf("HTTP_LON_PATH %s: %w", h.lonPath, err)
	}
	if h.timePath != "" {
		v, err := valueAt(doc, h.timePath)
		if err != nil {
			return f, fmt.Errorf("HTTP_TIME_PATH %s: %w", h.timePath, err)
		}
		if f.at, err = parseTime(v); err != nil {
			return f, fmt.Errorf("HTTP_TIME_PATH %s: %w", h.timePath, err)
		}
	}
	return f, nil
}

// valueAt walks a dotted path: object keys, or array indexes as numbers.
func valueAt(doc any, path string) (any, error) {
	cur := doc
	for _, part := range strings.Split(path, ".") {
		switch node := cur.(type) {
		case map[string]any:
			v, ok := node[part]
			if !ok {
				return nil, fmt.Errorf("no %q", part)
			}
			cur = v
		case []any:
			i, err := strconv.Atoi(part)
			if err != nil || i < 0 || i >= len(node) {
				return nil, fmt.Errorf("no item %q", part)
			}
			cur = node[i]
		default:
			return nil, fmt.Errorf("nothing under %q", part)
		}
	}
	if cur == nil {
		return nil, errors.New("null")
	}
	return cur, nil
}

// numberAt: a JSON number, or a string holding one (some APIs quote them).
func numberAt(doc any, path string) (float64, error) {
	v, err := valueAt(doc, path)
	if err != nil {
		return 0, err
	}
	switch n := v.(type) {
	case json.Number:
		return n.Float64()
	case float64:
		return n, nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(n), 64)
		if err != nil {
			return 0, errors.New("not a number")
		}
		return f, nil
	}
	return 0, errors.New("not a number")
}

// parseTime: an RFC 3339 string, or a Unix time in seconds or milliseconds.
func parseTime(v any) (time.Time, error) {
	switch t := v.(type) {
	case string:
		if p, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(t)); err == nil {
			return p, nil
		}
		if f, err := strconv.ParseFloat(strings.TrimSpace(t), 64); err == nil {
			return unixTime(f), nil
		}
		return time.Time{}, errors.New("not an RFC 3339 time or a Unix time")
	case json.Number:
		f, err := t.Float64()
		if err != nil {
			return time.Time{}, err
		}
		return unixTime(f), nil
	case float64:
		return unixTime(t), nil
	}
	return time.Time{}, errors.New("not a time")
}

func unixTime(f float64) time.Time {
	if f > 1e12 { // milliseconds
		return time.UnixMilli(int64(f)).UTC()
	}
	return time.Unix(int64(f), int64((f-float64(int64(f)))*1e9)).UTC()
}

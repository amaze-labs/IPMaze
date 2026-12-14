package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func envMap(m map[string]string) env { return func(k string) string { return m[k] } }

func baseEnv(extra map[string]string) map[string]string {
	m := map[string]string{
		"IPMAZE_URL":      "https://ipmaze.example.com/",
		"IPMAZE_SITE_ID":  "00000000-0000-0000-0000-000000000001",
		"IPMAZE_TOKEN":    "ipmz_test",
		"POSITION_SOURCE": "gpsd",
	}
	for k, v := range extra {
		m[k] = v
	}
	return m
}

func TestConfigNamesEveryMissingVariable(t *testing.T) {
	_, err := loadConfig(envMap(map[string]string{}))
	var ce configError
	if !errors.As(err, &ce) {
		t.Fatalf("want a configError, got %v", err)
	}
	for _, k := range []string{"IPMAZE_URL", "IPMAZE_SITE_ID", "IPMAZE_TOKEN", "POSITION_SOURCE"} {
		if !strings.Contains(ce.key, k) {
			t.Errorf("%s not named in %q", k, ce.key)
		}
	}
}

func TestConfigSources(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		key  string // "" = valid
	}{
		{"defaults", nil, ""},
		{"unknown source", map[string]string{"POSITION_SOURCE": "galileo"}, "POSITION_SOURCE"},
		{"signalk needs its URL", map[string]string{"POSITION_SOURCE": "signalk"}, "SIGNALK_URL"},
		{"signalk ok", map[string]string{"POSITION_SOURCE": "signalk", "SIGNALK_URL": "http://sk.local:3000"}, ""},
		{"signalk no creds in URL", map[string]string{"POSITION_SOURCE": "signalk", "SIGNALK_URL": "http://u:p@sk.local"}, "SIGNALK_URL"},
		{"nmea needs its address", map[string]string{"POSITION_SOURCE": "nmea0183"}, "NMEA_ADDRESS"},
		{"nmea bad address", map[string]string{"POSITION_SOURCE": "nmea0183", "NMEA_ADDRESS": "ttyUSB0"}, "NMEA_ADDRESS"},
		{"nmea udp", map[string]string{"POSITION_SOURCE": "nmea0183", "NMEA_ADDRESS": "udp://:10110"}, ""},
		{"http needs paths", map[string]string{"POSITION_SOURCE": "http", "HTTP_URL": "https://hub.local/x"}, "HTTP_LAT_PATH, HTTP_LON_PATH"},
		{"http bad headers", map[string]string{"POSITION_SOURCE": "http", "HTTP_URL": "https://hub.local/x",
			"HTTP_LAT_PATH": "a", "HTTP_LON_PATH": "b", "HTTP_HEADERS": "{bad"}, "HTTP_HEADERS"},
		{"interval too short", map[string]string{"POSITION_INTERVAL_SECONDS": "5"}, "POSITION_INTERVAL_SECONDS"},
		{"negative move", map[string]string{"POSITION_MIN_MOVE_METERS": "-1"}, "POSITION_MIN_MOVE_METERS"},
		{"not a URL", map[string]string{"IPMAZE_URL": "ipmaze.example.com"}, "IPMAZE_URL"},
		{"gateway headers", map[string]string{"IPMAZE_EXTRA_HEADERS": `{"Authorization":"x"}`}, "IPMAZE_EXTRA_HEADERS"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, err := loadConfig(envMap(baseEnv(tc.env)))
			if tc.key == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				if c.ipmazeURL != "https://ipmaze.example.com" {
					t.Errorf("trailing slash kept: %q", c.ipmazeURL)
				}
				return
			}
			var ce configError
			if !errors.As(err, &ce) || ce.key != tc.key {
				t.Fatalf("want an error on %s, got %v", tc.key, err)
			}
		})
	}
}

func TestHeaderErrorsNeverQuoteValues(t *testing.T) {
	_, err := parseExtraHeaders(`{"X-Secret":"top-secret\nvalue"}`)
	if err == nil || strings.Contains(err.Error(), "top-secret") {
		t.Fatalf("error must name the header, never the value: %v", err)
	}
}

// nmea builds a sentence with its checksum.
func nmea(body string) string {
	var sum byte
	for i := 0; i < len(body); i++ {
		sum ^= body[i]
	}
	return fmt.Sprintf("$%s*%02X", body, sum)
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-6 }

func TestParseNMEA(t *testing.T) {
	rmc := nmea("GPRMC,123519.00,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W")
	f, ok := parseNMEA(rmc)
	if !ok || !near(f.lat, 48.1173) || !near(f.lon, 11.516666666) {
		t.Fatalf("RMC: %+v %v", f, ok)
	}
	if want := time.Date(1994, 3, 23, 12, 35, 19, 0, time.UTC); !f.at.Equal(want) {
		t.Errorf("RMC time %v, want %v", f.at, want)
	}
	// another talker, southern and western hemispheres, a TAG block before it
	f, ok = parseNMEA(`\s:gps*00\` + nmea("GNRMC,000000,A,3345.000,S,07030.000,W,0,0,010125,,"))
	if !ok || !near(f.lat, -33.75) || !near(f.lon, -70.5) {
		t.Fatalf("GNRMC: %+v %v", f, ok)
	}
	gga := nmea("GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,")
	if f, ok = parseNMEA(gga); !ok || !near(f.lat, 48.1173) || !f.at.IsZero() {
		t.Fatalf("GGA: %+v %v", f, ok)
	}
	refused := map[string]string{
		"void RMC":     nmea("GPRMC,123519,V,4807.038,N,01131.000,E,0,0,230394,,"),
		"no fix GGA":   nmea("GPGGA,123519,4807.038,N,01131.000,E,0,00,,,M,,M,,"),
		"bad checksum": strings.Replace(rmc, "4807.038", "4807.039", 1),
		"no checksum":  "$GPRMC,123519,A,4807.038,N,01131.000,E,0,0,230394,,",
		"other type":   nmea("GPVTG,084.4,T,,M,022.4,N,041.5,K"),
		"bad minutes":  nmea("GPRMC,123519,A,4875.000,N,01131.000,E,0,0,230394,,"),
		"bad hemi":     nmea("GPRMC,123519,A,4807.038,X,01131.000,E,0,0,230394,,"),
		"empty":        "",
	}
	for name, s := range refused {
		if _, ok := parseNMEA(s); ok {
			t.Errorf("%s accepted: %s", name, s)
		}
	}
}

func TestNMEAOverTCPAndUDP(t *testing.T) {
	sentence := nmea("GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		io.WriteString(c, "garbage\r\n"+nmea("GPRMC,1,V,,,,,,,,,")+"\r\n"+sentence+"\r\n")
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	s, _ := newNMEA("tcp://" + ln.Addr().String())
	if f, err := s.read(ctx); err != nil || !near(f.lat, 48.1173) {
		t.Fatalf("tcp: %+v %v", f, err)
	}

	// UDP: listen, then send datagrams until the reader picks one up.
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := pc.LocalAddr().String()
	pc.Close()
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
				if c, err := net.Dial("udp", addr); err == nil {
					io.WriteString(c, sentence+"\r\n")
					c.Close()
				}
			}
		}
	}()
	s, _ = newNMEA("udp://" + addr)
	f, err := s.read(ctx)
	close(stop)
	wg.Wait()
	if err != nil || !near(f.lon, 11.516666666) {
		t.Fatalf("udp: %+v %v", f, err)
	}
}

func TestNMEATimeout(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err == nil {
			time.Sleep(2 * time.Second)
			c.Close()
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	s, _ := newNMEA("tcp://" + ln.Addr().String())
	if _, err := s.read(ctx); err == nil {
		t.Fatal("a silent stream must time out")
	}
}

func TestGPSD(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		buf := make([]byte, 128)
		c.Read(buf) // the WATCH command
		io.WriteString(c, `{"class":"VERSION","release":"3.25"}`+"\n"+
			`{"class":"TPV","mode":1}`+"\n"+
			`{"class":"TPV","mode":3,"lat":45.5,"lon":9.25,"time":"2026-01-02T03:04:05.000Z"}`+"\n")
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	f, err := gpsd{address: ln.Addr().String()}.read(ctx)
	if err != nil || f.lat != 45.5 || f.lon != 9.25 || f.at.IsZero() {
		t.Fatalf("gpsd: %+v %v", f, err)
	}
}

func decode(t *testing.T, s string) any {
	t.Helper()
	var v any
	d := json.NewDecoder(strings.NewReader(s))
	d.UseNumber()
	if err := d.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestParseSignalK(t *testing.T) {
	f, err := parseSignalK(decode(t, `{"value":{"longitude":9.1,"latitude":45.2},"$source":"n2k.1","timestamp":"2026-01-02T03:04:05.000Z"}`))
	if err != nil || f.lat != 45.2 || f.lon != 9.1 || f.at.Year() != 2026 {
		t.Fatalf("%+v %v", f, err)
	}
	if _, err := parseSignalK(decode(t, `{"meta":{}}`)); err == nil {
		t.Error("a position without value must be refused")
	}
}

func TestHTTPJSONPaths(t *testing.T) {
	h := httpJSON{latPath: "attributes.latitude", lonPath: "attributes.longitude", timePath: "items.0.ts"}
	f, err := h.parse(decode(t, `{"attributes":{"latitude":"45.25","longitude":9.5},"items":[{"ts":1767323045000}]}`))
	if err != nil || f.lat != 45.25 || f.lon != 9.5 || f.at.Year() != 2026 {
		t.Fatalf("%+v %v", f, err)
	}
	if _, err := h.parse(decode(t, `{"attributes":{"latitude":null,"longitude":1}}`)); err == nil {
		t.Error("null latitude accepted")
	}
	if _, err := (httpJSON{latPath: "a.5", lonPath: "b"}).parse(decode(t, `{"a":[1],"b":2}`)); err == nil {
		t.Error("index out of range accepted")
	}
}

func TestDistance(t *testing.T) {
	// one minute of latitude is one nautical mile, 1852 m (±0.5 %)
	if d := distance(45, 9, 45+1.0/60, 9); math.Abs(d-1852) > 10 {
		t.Errorf("1' of latitude = %.1f m", d)
	}
	if d := distance(45, 9, 45, 9); d != 0 {
		t.Errorf("same point = %f", d)
	}
}

// fakeSource returns the fixes in order.
type fakeSource struct{ fixes []fix }

func (s *fakeSource) describe() string { return "fake" }
func (s *fakeSource) read(context.Context) (fix, error) {
	if len(s.fixes) == 0 {
		return fix{}, errors.New("no fix")
	}
	f := s.fixes[0]
	s.fixes = s.fixes[1:]
	return f, nil
}

// fakeIPMaze holds one site and records the requests.
type fakeIPMaze struct {
	mu       sync.Mutex
	lat, lon float64
	puts     []map[string]any
	gets     int
	lastHdr  http.Header
	failPuts bool
}

func (m *fakeIPMaze) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.lastHdr = r.Header.Clone()
	if r.URL.Path != "/api/sites/site-1" {
		http.NotFound(w, r)
		return
	}
	switch r.Method {
	case http.MethodGet:
		m.gets++
	case http.MethodPut:
		if m.failPuts {
			http.Error(w, `{"detail":"nope"}`, http.StatusForbidden)
			return
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		m.puts = append(m.puts, body)
		m.lat, m.lon = body["latitude"].(float64), body["longitude"].(float64)
	}
	json.NewEncoder(w).Encode(map[string]any{"id": "site-1", "name": "boat", "latitude": m.lat, "longitude": m.lon})
}

func newTestAgent(t *testing.T, m *fakeIPMaze, src *fakeSource) *agent {
	srv := httptest.NewServer(m)
	t.Cleanup(srv.Close)
	c := config{ipmazeURL: srv.URL, siteID: "site-1", token: "ipmz_t",
		extraHeaders: map[string]string{"X-Gw-Id": "gw"},
		minMove:      25, maxAge: 5 * time.Minute, httpTimeout: 2 * time.Second, readTimeout: 2 * time.Second, src: src}
	return &agent{c: c, site: ipmaze{c: c, client: srv.Client()}, now: func() time.Time {
		return time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	}}
}

func TestCycle(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	m := &fakeIPMaze{lat: 45, lon: 9}
	src := &fakeSource{fixes: []fix{
		{lat: 45.0001, lon: 9, at: now},                    // ~11 m: under the threshold
		{lat: 45.01, lon: 9.01, at: now},                   // moved: written
		{lat: 45.0100001, lon: 9.0100001},                  // undated, same place: unchanged
		{lat: 46, lon: 10, at: now.Add(-10 * time.Minute)}, // stale: not written
		{lat: 0, lon: 0, at: now},                          // receiver without a fix
		{lat: 91, lon: 0},                                  // out of range
	}}
	a := newTestAgent(t, m, src)
	ctx := context.Background()

	if what, err := a.cycle(ctx); err != nil || !strings.HasPrefix(what, "unchanged") {
		t.Fatalf("1: %q %v", what, err)
	}
	if what, err := a.cycle(ctx); err != nil || !strings.HasPrefix(what, "written 45.010000,9.010000") {
		t.Fatalf("2: %q %v", what, err)
	}
	if what, err := a.cycle(ctx); err != nil || !strings.HasPrefix(what, "unchanged") {
		t.Fatalf("3: %q %v", what, err)
	}
	for i := 4; i <= 6; i++ {
		if what, err := a.cycle(ctx); err == nil {
			t.Fatalf("%d: must not be written, got %q", i, what)
		}
	}
	if len(m.puts) != 1 || m.gets != 1 {
		t.Fatalf("want 1 GET then 1 PUT, got %d GET %d PUT", m.gets, len(m.puts))
	}
	// only latitude and longitude are sent: nothing else of the site changes
	if len(m.puts[0]) != 2 {
		t.Errorf("PUT body has extra fields: %v", m.puts[0])
	}
	if m.lastHdr.Get("Authorization") != "Bearer ipmz_t" || m.lastHdr.Get("X-Gw-Id") != "gw" {
		t.Errorf("headers: %v", m.lastHdr)
	}
}

func TestCycleRereadsTheSiteAfterAFailedWrite(t *testing.T) {
	m := &fakeIPMaze{lat: 45, lon: 9, failPuts: true}
	a := newTestAgent(t, m, &fakeSource{fixes: []fix{{lat: 46, lon: 9}, {lat: 46, lon: 9}}})
	if _, err := a.cycle(context.Background()); err == nil {
		t.Fatal("a refused write must fail the cycle")
	}
	m.failPuts = false
	if _, err := a.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if m.gets != 2 || len(m.puts) != 1 {
		t.Fatalf("want the site read again after the failure: %d GET %d PUT", m.gets, len(m.puts))
	}
}

func TestSourceErrorsNeverQuoteTheQuery(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close() // nothing listens: the request fails
	_, err := getJSON(context.Background(), &http.Client{Timeout: time.Second},
		"http://"+addr+"/state?api_key=top-secret", nil)
	if err == nil || strings.Contains(err.Error(), "top-secret") {
		t.Fatalf("the error must not quote the query: %v", err)
	}
}

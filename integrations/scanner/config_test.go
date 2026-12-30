package main

import (
	"errors"
	"fmt"
	"net/netip"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

const testSite = "00000000-0000-4000-8000-000000000001"

// base is the smallest environment that loads; over adds to it or, with "",
// takes a variable away.
func base(over map[string]string) env {
	m := map[string]string{
		"IPMAZE_URL":     "https://ipmaze.example.org/",
		"IPMAZE_SITE_ID": testSite,
		"IPMAZE_TOKEN":   "ipmz_test",
		"SCAN_NETWORKS":  "10.20.0.0/24",
	}
	for k, v := range over {
		m[k] = v
	}
	return func(k string) string { return m[k] }
}

func prefixes(s ...string) []netip.Prefix {
	var out []netip.Prefix
	for _, p := range s {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}

func TestLoadConfigNothingSet(t *testing.T) {
	_, err := loadConfig(func(string) string { return "" })
	var ce configError
	if !errors.As(err, &ce) {
		t.Fatalf("got %v, want a configError", err)
	}
	for _, key := range []string{"IPMAZE_URL", "IPMAZE_SITE_ID", "IPMAZE_TOKEN", "SCAN_NETWORKS"} {
		if !strings.Contains(ce.key, key) {
			t.Errorf("key %q does not name %s", ce.key, key)
		}
	}
}

func TestLoadConfigDefaults(t *testing.T) {
	c, err := loadConfig(base(nil))
	if err != nil {
		t.Fatal(err)
	}
	want := config{
		ipmazeURL:   "https://ipmaze.example.org",
		siteID:      testSite,
		token:       "ipmz_test",
		networks:    prefixes("10.20.0.0/24"),
		interval:    time.Hour,
		httpTimeout: 20 * time.Second,
		rate:        50,
		ping:        true,
		tcpPorts:    []uint16{443, 80, 22},
		dns:         true,
	}
	if !reflect.DeepEqual(c, want) {
		t.Errorf("got %+v, want %+v", c, want)
	}
}

func TestLoadConfigValues(t *testing.T) {
	c, err := loadConfig(base(map[string]string{
		"SCAN_NETWORKS":             " 10.20.0.0/24 , 10.20.16.0/20,10.20.32.0/30, ",
		"SCAN_EXCLUDE":              "10.20.0.2, 10.20.0.64/26,",
		"SCAN_INTERVAL_SECONDS":     "60",
		"SCAN_RATE":                 "1000",
		"SCAN_PING":                 "Off",
		"SCAN_RUN_ONCE":             "YES",
		"SCAN_HTTP_TIMEOUT_SECONDS": "5",
		"IPMAZE_EXTRA_HEADERS":      `{"x-name":"value"}`,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if want := prefixes("10.20.0.0/24", "10.20.16.0/20", "10.20.32.0/30"); !reflect.DeepEqual(c.networks, want) {
		t.Errorf("networks %v, want %v", c.networks, want)
	}
	if want := prefixes("10.20.0.2/32", "10.20.0.64/26"); !reflect.DeepEqual(c.exclude, want) {
		t.Errorf("exclude %v, want %v", c.exclude, want)
	}
	if c.interval != time.Minute || c.rate != 1000 || c.ping || !c.runOnce || c.httpTimeout != 5*time.Second {
		t.Errorf("got %+v", c)
	}
	if want := map[string]string{"X-Name": "value"}; !reflect.DeepEqual(c.extraHeaders, want) {
		t.Errorf("extra headers %v, want %v", c.extraHeaders, want)
	}
}

func TestLoadConfigBooleans(t *testing.T) {
	for v, want := range map[string]bool{
		"1": true, "true": true, "Yes": true, "ON": true,
		"0": false, "False": false, "no": false, "OFF": false,
	} {
		c, err := loadConfig(base(map[string]string{"SCAN_PING": v, "SCAN_RUN_ONCE": v, "SCAN_DNS": v}))
		if err != nil {
			t.Errorf("%q: %v", v, err)
		} else if c.ping != want || c.runOnce != want || c.dns != want {
			t.Errorf("%q: ping %v, runOnce %v, dns %v, want %v", v, c.ping, c.runOnce, c.dns, want)
		}
	}
}

func TestLoadConfigRefused(t *testing.T) {
	for _, tc := range []struct{ key, value string }{
		{"SCAN_NETWORKS", "10.20.0.5/24"},
		{"SCAN_NETWORKS", "10.20.0.0/19"},
		{"SCAN_NETWORKS", "10.20.0.0/31"},
		{"SCAN_NETWORKS", "fd00::/64"},
		{"SCAN_NETWORKS", "10.20.0.0/24,10.20.0.0/24"},
		{"SCAN_NETWORKS", "10.20.0.1"},
		{"SCAN_NETWORKS", ","},
		{"SCAN_EXCLUDE", "nas-01"},
		{"SCAN_EXCLUDE", "10.20.0.5/24"},
		{"SCAN_EXCLUDE", "fd00::1"},
		{"SCAN_RATE", "0"},
		{"SCAN_RATE", "1001"},
		{"SCAN_RATE", "fast"},
		{"SCAN_INTERVAL_SECONDS", "59"},
		{"SCAN_HTTP_TIMEOUT_SECONDS", "0"},
		{"SCAN_INTERVAL_SECONDS", "604801"},
		// Large enough to overflow a time.Duration.
		{"SCAN_HTTP_TIMEOUT_SECONDS", "10000000000000"},
		{"SCAN_PING", "maybe"},
		{"SCAN_DNS", "10.20.0.2"},
		{"SCAN_TCP_PORTS", "0"},
		{"SCAN_TCP_PORTS", "65536"},
		{"SCAN_TCP_PORTS", "https"},
		{"SCAN_TCP_PORTS", "443,80,443"},
		{"SCAN_TCP_PORTS", "443,off"},
		{"SCAN_TCP_PORTS", ","},
		{"SCAN_TCP_PORTS", "1,2,3,4,5,6,7,8,9,10,11"},
		{"SCAN_RUN_ONCE", "2"},
		{"IPMAZE_SITE_ID", "site-a"},
		{"IPMAZE_URL", "ipmaze.example.org"},
		{"IPMAZE_EXTRA_HEADERS", `{"Authorization":"x"}`},
	} {
		_, err := loadConfig(base(map[string]string{tc.key: tc.value}))
		var ce configError
		if !errors.As(err, &ce) || ce.key != tc.key {
			t.Errorf("%s=%q: got %v, want a configError on %s", tc.key, tc.value, err, tc.key)
		}
	}
}

// The id goes into the path as IPMaze writes it.
func TestLoadConfigSiteIDLowercased(t *testing.T) {
	c, err := loadConfig(base(map[string]string{"IPMAZE_SITE_ID": "ABCDEF00-0000-4000-8000-00000000000A"}))
	if err != nil {
		t.Fatal(err)
	}
	if want := "abcdef00-0000-4000-8000-00000000000a"; c.siteID != want {
		t.Errorf("got %s, want %s", c.siteID, want)
	}
}

func TestLoadConfigLongestInterval(t *testing.T) {
	c, err := loadConfig(base(map[string]string{"SCAN_INTERVAL_SECONDS": "604800"}))
	if err != nil || c.interval != 7*24*time.Hour {
		t.Fatalf("got %v, %v, want a week", c.interval, err)
	}
	_, err = loadConfig(base(map[string]string{"SCAN_INTERVAL_SECONDS": "604801"}))
	if err == nil || !strings.Contains(err.Error(), "604800") {
		t.Errorf("got %v, want the bound named", err)
	}
}

func TestExtraHeadersErrorsHideValues(t *testing.T) {
	for _, raw := range []string{
		`{"bad name":"s3cret"}`,
		`{"Authorization":"s3cret"}`,
		`{"x-name":"s3cret","X-Name":"s3cret"}`,
		`{"x-name":"s3cret\n"}`,
		`{"x-name":"s3cret","x-other":1}`,
		`{"x-name":"s3cret"`,
		`"s3cret"`,
	} {
		_, err := loadConfig(base(map[string]string{"IPMAZE_EXTRA_HEADERS": raw}))
		if err == nil {
			t.Errorf("%s: loaded", raw)
		} else if strings.Contains(err.Error(), "s3cret") {
			t.Errorf("%s: the error quotes the value: %v", raw, err)
		}
	}
}

// IPMaze takes 100 exclusions for a network.
func TestTooManyExclusions(t *testing.T) {
	list := func(net, n int) string {
		var s []string
		for i := range n {
			s = append(s, fmt.Sprintf("10.20.%d.%d", net, i+1))
		}
		return strings.Join(s, ",")
	}
	for name, tc := range map[string]struct {
		exclude string
		refused bool
	}{
		"100":                  {list(0, 100), false},
		"101":                  {list(0, 101), true},
		"101, one given twice": {list(0, 100) + ",10.20.0.1", false},
		"101 elsewhere":        {list(9, 101), false},
		"split over two":       {list(0, 60) + "," + list(1, 60), false},
		"in the second":        {list(1, 101), true},
	} {
		_, err := loadConfig(base(map[string]string{"SCAN_NETWORKS": "10.20.0.0/24,10.20.1.0/24", "SCAN_EXCLUDE": tc.exclude}))
		var ce configError
		if errors.As(err, &ce) != tc.refused || tc.refused && ce.key != "SCAN_EXCLUDE" || !tc.refused && err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A network with every address excluded would send an empty scan each cycle.
func TestExcludedNetwork(t *testing.T) {
	for exclude, refused := range map[string]bool{
		"10.20.0.0/30":                     true,
		"10.20.0.0/24":                     true,
		"10.20.0.1,10.20.0.2":              true, // the two usable ones
		"10.20.1.0/30":                     true, // the second network
		"10.20.0.1":                        false,
		"10.20.0.0/32,10.20.0.3,10.20.0.2": false,
	} {
		_, err := loadConfig(base(map[string]string{"SCAN_NETWORKS": "10.20.0.0/30,10.20.1.0/30", "SCAN_EXCLUDE": exclude}))
		var ce configError
		if errors.As(err, &ce) != refused || refused && ce.key != "SCAN_EXCLUDE" || !refused && err != nil {
			t.Errorf("%s: %v", exclude, err)
		}
	}
}

func TestTargets(t *testing.T) {
	for _, tc := range []struct {
		network string
		exclude []netip.Prefix
		want    []string
	}{
		{"10.20.0.0/29", prefixes("10.20.0.2/32"),
			[]string{"10.20.0.1", "10.20.0.3", "10.20.0.4", "10.20.0.5", "10.20.0.6"}},
		{"10.20.0.0/30", nil, []string{"10.20.0.1", "10.20.0.2"}},
		{"10.20.0.0/29", prefixes("10.20.0.0/30"),
			[]string{"10.20.0.4", "10.20.0.5", "10.20.0.6"}},
		{"10.20.0.0/29", prefixes("10.20.0.0/24"), nil},
	} {
		var got []string
		for _, a := range (config{exclude: tc.exclude}).targets(netip.MustParsePrefix(tc.network)) {
			got = append(got, a.String())
		}
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s less %v: got %v, want %v", tc.network, tc.exclude, got, tc.want)
		}
	}
}

func TestLoadConfigTCPPorts(t *testing.T) {
	for v, want := range map[string][]uint16{
		"": {443, 80, 22}, "  ": {443, 80, 22}, "off": nil, " OFF ": nil,
		"8443": {8443}, " 22, 65535,1, ": {22, 65535, 1},
		"1,2,3,4,5,6,7,8,9,10": {1, 2, 3, 4, 5, 6, 7, 8, 9, 10},
	} {
		c, err := loadConfig(base(map[string]string{"SCAN_TCP_PORTS": v}))
		if err != nil || !slices.Equal(c.tcpPorts, want) {
			t.Errorf("%q: got %v %v, want %v", v, c.tcpPorts, err, want)
		}
	}
}

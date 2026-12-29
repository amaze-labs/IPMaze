package main

import (
	"bytes"
	"context"
	"log/slog"
	"net/netip"
	"reflect"
	"strings"
	"testing"
	"time"
)

// buffered is a logger like main's, with no time, and its lines.
func buffered() (*slog.Logger, func() []string) { return bufferedFrom(slog.LevelInfo) }

func bufferedFrom(level slog.Level) (*slog.Logger, func() []string) {
	var b bytes.Buffer
	log := slog.New(slog.NewTextHandler(&b, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			if a.Key == slog.TimeKey {
				return slog.Attr{}
			}
			return a
		},
	}))
	// The lines written since the last call.
	return log, func() []string {
		s := strings.TrimSuffix(b.String(), "\n")
		b.Reset()
		if s == "" {
			return nil
		}
		return strings.Split(s, "\n")
	}
}

// sample is the result the spec's lines come from.
func sample() result {
	yes := true
	r := result{method: "arp", answered: 41, matched: 38, findings: []finding{
		{kind: "not recorded", level: slog.LevelWarn, ip: ip(57), macs: []mac{hw(0x57)}, pool: "outside", ping: &yes},
		{kind: "address changed", level: slog.LevelWarn, ip: ip(18), macs: []mac{hw(0x18)}, device: "nas-01", recorded: ips(15)},
		{kind: "MAC missing", level: slog.LevelInfo, ip: ip(20), macs: []mac{hw(0x20)}, owner: "nas-02"},
	}}
	for n := range 5 {
		r.findings = append(r.findings, finding{kind: "did not answer", level: slog.LevelInfo, ip: ip(60 + n), device: "nas-03"})
	}
	return r
}

const summary = `level=INFO msg="scan done" network=10.20.0.0/24 method=arp answered=41 match=38 differences=3 silent=5`

func TestReportLines(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	r.write(context.Background(), scanned, sample())
	got := lines()
	want := []string{
		summary,
		`level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 pool=outside ping=yes`,
		`level=WARN msg="address changed" network=10.20.0.0/24 ip=10.20.0.18 mac=00:00:5E:00:53:18 device=nas-01 recorded=10.20.0.15`,
		`level=INFO msg="MAC missing" network=10.20.0.0/24 ip=10.20.0.20 mac=00:00:5E:00:53:20 owner=nas-02`,
		`level=INFO msg="did not answer" network=10.20.0.0/24 ip=10.20.0.60 device=nas-03`,
	}
	if len(got) != 9 || !reflect.DeepEqual(got[:5], want) {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
}

func TestReportRouted(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	check := func(res result, want ...string) {
		t.Helper()
		r.write(context.Background(), scanned, res)
		if got := lines(); !reflect.DeepEqual(got, want) {
			t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
		}
	}
	check(result{method: "ping", answered: 12, matched: 8, leases: 3, findings: []finding{
		{kind: "not recorded", level: slog.LevelWarn, ip: ip(57), pool: "outside"},
		{kind: "did not answer", level: slog.LevelInfo, ip: ip(60), device: "nas-03"},
	}},
		`level=INFO msg="scan done" network=10.20.0.0/24 method=ping answered=12 match=8 leases=3 differences=1 silent=1`,
		`level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 pool=outside`,
		`level=INFO msg="did not answer" network=10.20.0.0/24 ip=10.20.0.60 device=nas-03`)
	// Not a difference with what is recorded; once, like any finding.
	nothing := result{method: "ping", findings: []finding{{kind: "nothing answered", level: slog.LevelWarn}}}
	done := `level=INFO msg="scan done" network=10.20.0.0/24 method=ping answered=0 match=0 leases=0 differences=0 silent=0`
	check(nothing, done, `level=WARN msg="nothing answered" network=10.20.0.0/24`)
	check(nothing, done)
	// One difference, and the same one with another number of addresses.
	all := func(n int) result {
		return result{method: "ping", answered: n, findings: []finding{{kind: "every address answered", level: slog.LevelWarn, count: n}}}
	}
	done = `level=INFO msg="scan done" network=10.20.0.0/24 method=ping answered=254 match=0 leases=0 differences=1 silent=0`
	check(all(254), done, `level=WARN msg="every address answered" network=10.20.0.0/24 addresses=254`)
	check(all(250), strings.Replace(done, "254", "250", 1))
}

func TestReportAttributeOrder(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	no := false
	r.write(context.Background(), scanned, result{findings: []finding{{
		kind: "everything", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(1), hw(2)}, device: "nas-01",
		owner: "nas-02", recorded: ips(3, 4), count: 12, pool: "inside", hint: "virtual machine or container", vendor: "Example Networks, Inc.", name: "nas-01.lan", port: 443, ping: &no,
	}}})
	want := `level=WARN msg=everything network=10.20.0.0/24 ip=10.20.0.9 mac=00:00:5E:00:53:01,00:00:5E:00:53:02 device=nas-01` +
		` owner=nas-02 recorded=10.20.0.3,10.20.0.4 addresses=12 pool=inside hint="virtual machine or container" vendor="Example Networks, Inc." name=nas-01.lan port=443 ping=no`
	if got := lines(); len(got) != 2 || got[1] != want {
		t.Errorf("got %q", got)
	}
}

func TestReportWritesAFindingOnce(t *testing.T) {
	log, lines := buffered()
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	r := &reporter{log: log, now: func() time.Time { return clock }, forget: forgetAfter(time.Hour)}
	one := result{findings: []finding{{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}}}}
	// written is how many lines the report has, the summary included.
	written := func(after time.Duration, res result) int {
		clock = clock.Add(after)
		r.write(context.Background(), scanned, res)
		return len(lines())
	}
	check := func(what string, got, want int) {
		t.Helper()
		if got != want {
			t.Errorf("%s: %d lines, want %d", what, got, want)
		}
	}
	check("first", written(0, one), 2)
	check("again", written(time.Hour, one), 1)
	// Another answer to ping is the same finding.
	yes := true
	same := result{findings: []finding{one.findings[0]}}
	same.findings[0].ping = &yes
	check("with ping", written(time.Hour, same), 1)
	other := result{findings: []finding{one.findings[0]}}
	other.findings[0].macs = []mac{hw(8)}
	check("another MAC", written(time.Hour, other), 2)

	check("found all along", written(20*time.Hour, one), 1)
	check("found all along, past a day", written(20*time.Hour, one), 1)
	check("gone", written(time.Hour, result{}), 1)
	check("back after 23 h", written(22*time.Hour, one), 1)
	check("gone again", written(time.Hour, result{}), 1)
	check("back after 25 h", written(24*time.Hour, one), 2)

	written(25*time.Hour, result{})
	if len(r.last) != 0 {
		t.Errorf("still kept: %v", r.last)
	}
}

// The same address with something else to say about it is news; what only
// decorates the line isn't.
func TestReportWritesAChangedFindingAgain(t *testing.T) {
	base := finding{kind: "address changed", level: slog.LevelInfo, ip: ip(18), macs: []mac{hw(0x18)},
		device: "nas-01", owner: "nas-02", recorded: ips(15)}
	yes := true
	for _, tc := range []struct {
		name   string
		change func(f *finding)
		again  bool
	}{
		{"nothing", func(*finding) {}, false},
		{"ping", func(f *finding) { f.ping = &yes }, false},
		{"port", func(f *finding) { f.port = 443 }, false},
		{"hint", func(f *finding) { f.hint = "virtual machine or container" }, false},
		{"level", func(f *finding) { f.level = slog.LevelWarn }, true},
		{"device", func(f *finding) { f.device = "nas-03" }, true},
		{"owner", func(f *finding) { f.owner = "nas-03" }, true},
		{"recorded", func(f *finding) { f.recorded = ips(15, 16) }, true},
	} {
		log, lines := buffered()
		r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
		r.write(context.Background(), scanned, result{findings: []finding{base}})
		lines()
		changed := base
		tc.change(&changed)
		for i, again := range []bool{tc.again, false} {
			r.write(context.Background(), scanned, result{findings: []finding{changed}})
			if got := lines(); (len(got) == 2) != again {
				t.Errorf("%s, time %d: got %q", tc.name, i+1, got)
			}
		}
	}
}

// With SCAN_LOG_LEVEL=WARN a finding is first found without being shown: it has
// to be written when it becomes a warning.
func TestReportHiddenFindingBecomesAWarning(t *testing.T) {
	log, lines := bufferedFrom(slog.LevelWarn)
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	b := newBook()
	b.owners[ip(2)] = owner{kind: "appliance", name: "sw-core"}
	scan := func() []string {
		r.write(context.Background(), scanned, compareRouted(b.inventory, everyone(), set(ips(2, 57))))
		return lines()
	}
	start, end := b.dhcpStart, b.dhcpEnd
	b.dhcpStart, b.dhcpEnd = netip.Addr{}, netip.Addr{}
	if got := scan(); len(got) != 0 {
		t.Errorf("no pool recorded: %q", got)
	}
	b.dhcpStart, b.dhcpEnd = start, end
	want := []string{`level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 pool=outside`}
	if got := scan(); !reflect.DeepEqual(got, want) {
		t.Errorf("pool recorded: %q", got)
	}
	if got := scan(); len(got) != 0 {
		t.Errorf("written twice: %q", got)
	}
}

// A silent address given to another device is another finding.
func TestReportSilentAddressOfAnotherDevice(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	for _, name := range []string{"nas-01", "nas-02"} {
		b := newBook()
		b.at(b.host(name), ip(10), recorded{})
		for i, want := range []int{2, 1} {
			r.write(context.Background(), scanned, compare(b.inventory, everyone(), nil))
			if got := lines(); len(got) != want || want == 2 && !strings.Contains(got[1], "device="+name) {
				t.Errorf("%s, time %d: %q", name, i+1, got)
			}
		}
	}
}

// The lowest address a proxying router answers on changes with who is there.
func TestReportProxyRouterOnce(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	proxy := func(lowest int) result {
		return result{findings: []finding{{kind: "one MAC on many addresses", level: slog.LevelWarn,
			ip: ip(lowest), macs: []mac{hw(1)}, count: 40}}}
	}
	r.write(context.Background(), scanned, proxy(20))
	lines()
	r.write(context.Background(), scanned, proxy(21))
	if got := lines(); len(got) != 1 {
		t.Errorf("written again: %q", got)
	}
}

// Cycles far apart must not find everything forgotten in between.
func TestReportLongInterval(t *testing.T) {
	for _, interval := range []time.Duration{24 * time.Hour, 7 * 24 * time.Hour} {
		log, lines := buffered()
		clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		r := &reporter{log: log, now: func() time.Time { return clock }, forget: forgetAfter(interval)}
		one := result{findings: []finding{{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}}}}
		r.write(context.Background(), scanned, one)
		lines()
		// The next cycle, itself a little late.
		clock = clock.Add(interval + time.Minute)
		r.write(context.Background(), scanned, one)
		if got := lines(); len(got) != 1 {
			t.Errorf("every %s: written again: %q", interval, got)
		}
	}
}

func TestReportKeepsNetworksApart(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	one := result{findings: []finding{{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}}}}
	r.write(context.Background(), scanned, one)
	lines()
	r.write(context.Background(), netip.MustParsePrefix("10.20.1.0/24"), one)
	if got := lines(); len(got) != 2 {
		t.Errorf("got %q", got)
	}
}

func TestReportKeepsANameOnOneLine(t *testing.T) {
	log, lines := buffered()
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
	r.write(context.Background(), scanned, result{findings: []finding{{kind: "did not answer", ip: ip(9), device: "nas-01\nlevel=ERROR msg=forged"}}})
	got := lines()
	if len(got) != 2 || !strings.Contains(got[1], `device="nas-01\nlevel=ERROR msg=forged"`) {
		t.Errorf("got %q", got)
	}
}

// What was found is the whole picture of each scan, so it is written every
// time, but only when asked for.
func TestReportFound(t *testing.T) {
	yes := true
	res := result{method: "arp", answered: 1, matched: 1, found: []finding{
		{kind: "found", level: slog.LevelDebug, ip: ip(10), macs: []mac{hw(10)}, device: "nas-01", ping: &yes},
	}}
	done := `level=INFO msg="scan done" network=10.20.0.0/24 method=arp answered=1 match=1 differences=0 silent=0`
	line := `level=DEBUG msg=found network=10.20.0.0/24 ip=10.20.0.10 mac=00:00:5E:00:53:0A device=nas-01 ping=yes`
	for level, want := range map[slog.Level][]string{slog.LevelDebug: {done, line}, slog.LevelInfo: {done}} {
		log, lines := bufferedFrom(level)
		r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)}
		for range 2 {
			r.write(context.Background(), scanned, res)
			if got := lines(); !reflect.DeepEqual(got, want) {
				t.Errorf("%s: got %q", level, got)
			}
		}
	}
}

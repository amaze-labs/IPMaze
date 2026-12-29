package main

import (
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeDNS answers from a map and says what it was asked.
type fakeDNS struct {
	names map[string][]string
	hold  time.Duration // before each answer

	mu    sync.Mutex
	asked []string
	busy  int
	most  int // at the same time
}

func (f *fakeDNS) resolve(ctx context.Context, addr string) ([]string, error) {
	f.mu.Lock()
	f.asked = append(f.asked, addr)
	f.busy++
	f.most = max(f.most, f.busy)
	f.mu.Unlock()
	defer func() { f.mu.Lock(); f.busy--; f.mu.Unlock() }()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(f.hold):
	}
	if n, ok := f.names[addr]; ok {
		return n, nil
	}
	return nil, errors.New("no such host")
}

func (f *fakeDNS) namer() *namer {
	return &namer{resolve: f.resolve, each: time.Second, all: 5 * time.Second}
}

func TestNames(t *testing.T) {
	long := strings.Repeat("é", 300)
	f := &fakeDNS{names: map[string][]string{
		"10.20.0.1": {"nas-01.lan."},
		"10.20.0.2": {"web.lan.", "mail.lan.", "."},
		"10.20.0.3": {long},
		"10.20.0.4": {"."},
		"10.20.0.5": {},
	}}
	got := f.namer().names(context.Background(), ips(1, 2, 3, 4, 5, 6))
	want := map[netip.Addr]string{ip(1): "nas-01.lan", ip(2): "mail.lan", ip(3): strings.Repeat("é", 253)}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	if len(f.asked) != 6 {
		t.Errorf("asked %v", f.asked)
	}
}

// The resolver gives the good names together with an error when another record
// of the address is malformed.
func TestNamesBesideAMalformedOne(t *testing.T) {
	resolve := func(context.Context, string) ([]string, error) {
		return []string{"nas-01.lan."}, errors.New("DNS response contained records which contain invalid names")
	}
	n := &namer{resolve: resolve, each: time.Second, all: time.Second}
	if got := n.names(context.Background(), ips(1)); got[ip(1)] != "nas-01.lan" {
		t.Errorf("got %q, want the valid name", got)
	}
}

func TestNamesTenAtATime(t *testing.T) {
	f := &fakeDNS{hold: 20 * time.Millisecond}
	var addrs []netip.Addr
	for i := range 35 {
		addrs = append(addrs, ip(100+i))
	}
	f.namer().names(context.Background(), addrs)
	if len(f.asked) != 35 || f.most != 10 {
		t.Errorf("asked %d, %d at the same time, want 35 and 10", len(f.asked), f.most)
	}
}

func TestNamesTimeouts(t *testing.T) {
	// One that is slow doesn't take the others' names away.
	slow := func(ctx context.Context, addr string) ([]string, error) {
		if addr == "10.20.0.1" {
			<-ctx.Done()
			return nil, ctx.Err()
		}
		return []string{"nas-02.lan."}, nil
	}
	start := time.Now()
	n := &namer{resolve: slow, each: 50 * time.Millisecond, all: 10 * time.Second}
	got := n.names(context.Background(), ips(1, 2))
	if want := (map[netip.Addr]string{ip(2): "nas-02.lan"}); !reflect.DeepEqual(got, want) {
		t.Errorf("each: got %v, want %v", got, want)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("each: took %s", d)
	}

	// All together: the rest isn't asked at all.
	f := &fakeDNS{hold: time.Minute}
	n = &namer{resolve: f.resolve, each: time.Minute, all: 50 * time.Millisecond}
	start = time.Now()
	if got := n.names(context.Background(), everyone()); len(got) != 0 {
		t.Errorf("all: got %v", got)
	}
	if d := time.Since(start); d > 2*time.Second || len(f.asked) != 10 {
		t.Errorf("all: took %s, asked %d, want the first 10", d, len(f.asked))
	}
}

// ---------------------------------------------------------------- vendors

// The first two prefixes are invented: the registry gives them to nobody.
const ouiLines = "DC-BA-98   (hex)\t\tExample Networks, Inc.\n" +
	"DCBA98     (base 16)\t\tExample Networks, Inc.\n" +
	"\t\t\t\t1 Example Street\n\n" +
	"CC-BB-AA   (hex)\t\tSample Devices\r\n" +
	"70-B3-D5   (hex)\t\tIEEE Registration Authority\n" +
	"ZZ-BB-AA   (hex)\t\tNot a prefix\n" +
	"CC-BB      (hex)\t\tToo short\n" +
	"CC-BB-AB   (hex)\t\t\n" +
	"(hex)\n"

func TestReadVendors(t *testing.T) {
	got, err := readVendors(strings.NewReader(ouiLines))
	want := vendors{{0xDC, 0xBA, 0x98}: "Example Networks, Inc.", {0xCC, 0xBB, 0xAA}: "Sample Devices"}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("got %v %v, want %v", got, err, want)
	}
}

func TestLoadVendors(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "oui.txt")
	if err := os.WriteFile(file, []byte(ouiLines), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := loadVendors(file); len(got) != 2 {
		t.Errorf("got %v", got)
	}
	// Somebody may run the binary alone.
	for _, path := range []string{filepath.Join(dir, "nothing"), dir} {
		if got := loadVendors(path); len(got) != 0 {
			t.Errorf("%s: got %v", path, got)
		}
	}
}

func TestVendorOf(t *testing.T) {
	v := vendors{{0xDC, 0xBA, 0x98}: "Example Networks, Inc.", {0xCC, 0xBB, 0xAA}: "Sample Devices",
		{0xDE, 0xBA, 0x98}: "Nobody's"}
	a, b := mac{0xDC, 0xBA, 0x98, 1, 2, 3}, mac{0xCC, 0xBB, 0xAA, 1, 2, 3}
	local := mac{0xDE, 0xBA, 0x98, 1, 2, 3} // software gave it, whatever the list says
	for _, c := range []struct {
		macs []mac
		want string
	}{
		{nil, ""}, {[]mac{a}, "Example Networks, Inc."}, {[]mac{hw(1)}, ""}, {[]mac{local}, ""},
		{[]mac{a, b}, "Example Networks, Inc. | Sample Devices"},
		{[]mac{hw(1), a, local}, "unknown | Example Networks, Inc. | unknown"},
		{[]mac{hw(1), local}, ""},
	} {
		if got := v.of(c.macs); got != c.want {
			t.Errorf("%v: got %q, want %q", c.macs, got, c.want)
		}
		if got := vendors(nil).of(c.macs); got != "" {
			t.Errorf("no list, %v: got %q", c.macs, got)
		}
	}
}

// ---------------------------------------------------------------- in the report

var maker = vendors{{0x00, 0x00, 0x5E}: "Example Networks, Inc."}

// Who an unknown device may be, and only of one that answered.
func TestReportSaysWhoItMayBe(t *testing.T) {
	yes := true
	unknown := finding{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}, pool: "outside", ping: &yes}
	withDevice := unknown
	withDevice.device = "nas-01"
	routed := finding{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), pool: "outside", port: 443}
	conflict := finding{kind: "IP conflict", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9), {0x02, 0x42, 0, 0, 0, 1}}}
	halfKnown := conflict
	halfKnown.device = "nas-01"
	silent := finding{kind: "did not answer", level: slog.LevelWarn, ip: ip(9)}
	proxy := finding{kind: "one MAC on many addresses", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}, count: 12}
	hint := finding{kind: "MAC missing", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}, owner: "nas-02", hint: "h", port: 1, ping: &yes}

	const at, m = " network=10.20.0.0/24 ip=10.20.0.9", " mac=00:00:5E:00:53:09"
	const vendor, name = ` vendor="Example Networks, Inc."`, ` name=printer.lan`
	const both = ` vendor="Example Networks, Inc. | unknown"`
	for _, c := range []struct {
		f    finding
		want string
		asks bool
	}{
		{unknown, `msg="not recorded"` + at + m + ` pool=outside` + vendor + name + ` ping=yes`, true},
		{withDevice, `msg="not recorded"` + at + m + ` device=nas-01 pool=outside ping=yes`, false},
		{routed, `msg="not recorded"` + at + ` pool=outside` + name + ` port=443`, true},
		{conflict, `msg="IP conflict"` + at + m + `,02:42:00:00:00:01` + both + name, true},
		{halfKnown, `msg="IP conflict"` + at + m + `,02:42:00:00:00:01 device=nas-01` + both, false},
		{silent, `msg="did not answer"` + at, false},
		// The lowest of its addresses is nobody in particular.
		{proxy, `msg="one MAC on many addresses"` + at + m + ` addresses=12` + vendor, false},
		{hint, `msg="MAC missing"` + at + m + ` owner=nas-02 hint=h` + vendor + name + ` port=1 ping=yes`, true},
	} {
		log, lines := buffered()
		dns := &fakeDNS{names: map[string][]string{"10.20.0.9": {"printer.lan."}}}
		r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour), dns: dns.namer(), vendors: maker}
		r.write(context.Background(), scanned, result{findings: []finding{c.f}})
		if got := lines(); len(got) != 2 || got[1] != "level=WARN "+c.want {
			t.Errorf("got  %q\nwant %q", got[1:], "level=WARN "+c.want)
		}
		if (len(dns.asked) == 1) != c.asks {
			t.Errorf("%s: asked %v", c.want, dns.asked)
		}
	}
}

// The DNS is asked only for what is about to be written.
func TestReportAsksOnlyForWhatItWrites(t *testing.T) {
	res := result{
		findings: []finding{
			{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}},
			{kind: "not recorded, local MAC", level: slog.LevelInfo, ip: ip(8), macs: []mac{{2}}},
		},
		found: []finding{
			{kind: "found", level: slog.LevelDebug, ip: ip(7), device: "nas-01"},
			{kind: "found", level: slog.LevelDebug, ip: ip(8)},
			{kind: "found", level: slog.LevelDebug, ip: ip(9)},
			{kind: "found", level: slog.LevelDebug, ip: ip(150), pool: "inside"},
		},
	}
	for _, c := range []struct {
		level       slog.Level
		first, then []string
	}{
		{slog.LevelWarn, []string{"10.20.0.9"}, nil},
		{slog.LevelInfo, []string{"10.20.0.8", "10.20.0.9"}, nil},
		// Once each, although two lines are about .8 and .9.
		{slog.LevelDebug, []string{"10.20.0.150", "10.20.0.8", "10.20.0.9"}, []string{"10.20.0.150", "10.20.0.8", "10.20.0.9"}},
	} {
		log, lines := bufferedFrom(c.level)
		dns := &fakeDNS{names: map[string][]string{"10.20.0.8": {"phone.lan."}}}
		r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour), dns: dns.namer()}
		for i, want := range [][]string{c.first, c.then} {
			dns.asked = nil
			r.write(context.Background(), scanned, res)
			slices.Sort(dns.asked)
			if !slices.Equal(dns.asked, want) {
				t.Errorf("%s, scan %d: asked %v, want %v", c.level, i+1, dns.asked, want)
			}
			named := 0
			for _, l := range lines() {
				if strings.Contains(l, "ip=10.20.0.8 ") && strings.Contains(l, "name=phone.lan") {
					named++
				}
			}
			if want := map[slog.Level][]int{slog.LevelWarn: {0, 0}, slog.LevelInfo: {1, 0}, slog.LevelDebug: {2, 1}}[c.level][i]; named != want {
				t.Errorf("%s, scan %d: %d lines with the name, want %d", c.level, i+1, named, want)
			}
		}
	}
}

// With a slow DNS there isn't time for all: a finding is written once, what was
// found at every scan. The order of the lines stays.
func TestReportAsksForTheFindingsFirst(t *testing.T) {
	log, lines := bufferedFrom(slog.LevelDebug)
	resolve := func(ctx context.Context, addr string) ([]string, error) {
		if addr == "10.20.0.99" {
			return []string{"printer.lan."}, nil
		}
		<-ctx.Done()
		return nil, ctx.Err()
	}
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour),
		dns: &namer{resolve: resolve, each: time.Minute, all: 100 * time.Millisecond}}
	res := result{findings: []finding{{kind: "not recorded", level: slog.LevelWarn, ip: ip(99), pool: "outside"}}}
	for i := range 20 {
		res.sighted(finding{ip: ip(110 + i), pool: "inside"})
	}
	r.write(context.Background(), scanned, res)
	got := lines()
	if len(got) != 22 || !strings.Contains(got[1], "msg=found") || !strings.Contains(got[1], "ip=10.20.0.110 ") {
		t.Fatalf("got\n%s", strings.Join(got, "\n"))
	}
	if want := `level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.99 pool=outside name=printer.lan`; got[21] != want {
		t.Errorf("got  %q\nwant %q", got[21], want)
	}
}

// Another name or maker is no news.
func TestReportNameIsNoIdentity(t *testing.T) {
	log, lines := buffered()
	dns := &fakeDNS{names: map[string][]string{}}
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour), dns: dns.namer()}
	res := result{findings: []finding{{kind: "not recorded", level: slog.LevelWarn, ip: ip(9), macs: []mac{hw(9)}}}}
	r.write(context.Background(), scanned, res)
	lines()
	dns.names["10.20.0.9"] = []string{"printer.lan."}
	r.vendors = maker
	r.write(context.Background(), scanned, res)
	if got := lines(); len(got) != 1 {
		t.Errorf("written again: %q", got)
	}
}

// A name comes from whoever is on the network.
func TestReportKeepsADNSNameOnOneLine(t *testing.T) {
	log, lines := buffered()
	dns := &fakeDNS{names: map[string][]string{"10.20.0.9": {"x\nlevel=ERROR msg=forged"}}}
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour), dns: dns.namer()}
	r.write(context.Background(), scanned, result{findings: []finding{{kind: "not recorded", ip: ip(9)}}})
	if got := lines(); len(got) != 2 || !strings.HasSuffix(got[1], `name="x\nlevel=ERROR msg=forged"`) {
		t.Errorf("got %q", got)
	}
}

// Stopped while it asks: the scan was finished, so its report is written.
func TestReportWithoutNamesWhenStopped(t *testing.T) {
	log, lines := buffered()
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(short, cancel)
	r := &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour), dns: (&fakeDNS{hold: time.Minute}).namer()}
	start := time.Now()
	r.write(ctx, scanned, result{findings: []finding{{kind: "not recorded", level: slog.LevelWarn, ip: ip(9)}}})
	if got := lines(); len(got) != 2 || strings.Contains(got[1], "name=") || time.Since(start) > 500*time.Millisecond {
		t.Errorf("after %s: %q", time.Since(start), got)
	}
}

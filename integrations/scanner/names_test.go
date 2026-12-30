package main

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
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

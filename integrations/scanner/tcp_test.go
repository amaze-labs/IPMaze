package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"reflect"
	"slices"
	"sync"
	"syscall"
	"testing"
	"time"
)

// fakeTCP is a connector over a map: the port each address accepts on.
type fakeTCP struct {
	open map[netip.Addr]uint16
	fail func(to netip.AddrPort) error // of this machine; nil = never
	hold time.Duration                 // how long a silent address takes

	mu    sync.Mutex
	asked []netip.AddrPort
	at    []time.Time
	busy  int
	most  int // at the same time
}

func (f *fakeTCP) connect(ctx context.Context, to netip.AddrPort) (bool, error) {
	f.mu.Lock()
	f.asked = append(f.asked, to)
	f.at = append(f.at, time.Now())
	f.busy++
	f.most = max(f.most, f.busy)
	f.mu.Unlock()
	defer func() { f.mu.Lock(); f.busy--; f.mu.Unlock() }()
	if f.fail != nil {
		if err := f.fail(to); err != nil {
			return false, err
		}
	}
	if port, ok := f.open[to.Addr()]; ok && port == to.Port() {
		return true, nil
	}
	select {
	case <-ctx.Done():
	case <-time.After(f.hold):
	}
	return false, nil
}

func to(a netip.Addr, port uint16) netip.AddrPort { return netip.AddrPortFrom(a, port) }

// One pass per port, in the order given, each only on what is still silent.
func TestConnectAll(t *testing.T) {
	f := &fakeTCP{open: map[netip.Addr]uint16{ip(1): 443, ip(2): 22, ip(3): 80}}
	got, err := connectAll(context.Background(), f.connect, ips(1, 2, 3, 4), []uint16{443, 22, 80}, fast)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, f.open) {
		t.Errorf("got %v, want %v", got, f.open)
	}
	want := []netip.AddrPort{
		to(ip(1), 443), to(ip(2), 443), to(ip(3), 443), to(ip(4), 443),
		to(ip(2), 22), to(ip(3), 22), to(ip(4), 22),
		to(ip(3), 80), to(ip(4), 80),
	}
	// The connections of a pass run at the same time.
	slices.SortStableFunc(f.asked[:4], netip.AddrPort.Compare)
	slices.SortStableFunc(f.asked[4:7], netip.AddrPort.Compare)
	slices.SortStableFunc(f.asked[7:], netip.AddrPort.Compare)
	if !slices.Equal(f.asked, want) {
		t.Errorf("asked %v, want %v", f.asked, want)
	}
}

func TestConnectAllNothingToAsk(t *testing.T) {
	f := &fakeTCP{}
	for _, c := range []struct {
		targets []netip.Addr
		ports   []uint16
	}{{nil, []uint16{443}}, {ips(1), nil}} {
		if got, err := connectAll(context.Background(), f.connect, c.targets, c.ports, fast); err != nil || len(got) != 0 {
			t.Errorf("got %v %v", got, err)
		}
	}
	if len(f.asked) != 0 {
		t.Errorf("asked %v", f.asked)
	}
}

// The rate is of the starts: the silent ones, which take a second each, don't
// slow it down.
func TestConnectAllRate(t *testing.T) {
	var targets []netip.Addr
	for i := range 20 {
		targets = append(targets, ip(100+i))
	}
	f := &fakeTCP{hold: 150 * time.Millisecond}
	start := time.Now()
	if _, err := connectAll(context.Background(), f.connect, targets, []uint16{443}, 100); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d < 180*time.Millisecond || d > 2*time.Second {
		t.Errorf("20 connections at 100 a second took %s", d)
	}
	if f.most < 2 {
		t.Error("one connection at a time")
	}
}

// However long they take, no more are open than the rate starts in the second
// each one has.
func TestConnectAllBoundsWhatIsInFlight(t *testing.T) {
	f := &fakeTCP{hold: 1200 * time.Millisecond}
	if _, err := connectAll(context.Background(), f.connect, ips(1, 2, 3, 4), []uint16{443}, 2); err != nil {
		t.Fatal(err)
	}
	if f.most != 2 {
		t.Errorf("%d at the same time, want 2", f.most)
	}
}

func TestConnectAllCancelled(t *testing.T) {
	for name, hold := range map[string]time.Duration{"between two starts": 0, "in flight": time.Minute} {
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(1100*time.Millisecond, cancel)
		start := time.Now()
		f := &fakeTCP{hold: hold}
		_, err := connectAll(ctx, f.connect, ips(1, 2, 3), []uint16{443, 80}, 1)
		if !errors.Is(err, context.Canceled) {
			t.Errorf("%s: got %v, want context.Canceled", name, err)
		}
		if d := time.Since(start); d > 1600*time.Millisecond {
			t.Errorf("%s: took %s", name, d)
		}
		if f.busy != 0 || len(f.asked) != 1 {
			t.Errorf("%s: %d still open, asked %v", name, f.busy, f.asked)
		}
	}
}

func TestConnectAllLocalFailures(t *testing.T) {
	// Some couldn't start: the others are still worth it.
	f := &fakeTCP{open: map[netip.Addr]uint16{ip(1): 80, ip(2): 443}}
	f.fail = func(a netip.AddrPort) error {
		if a == to(ip(1), 443) {
			return syscall.EMFILE
		}
		return nil
	}
	got, err := connectAll(context.Background(), f.connect, ips(1, 2, 3), []uint16{443, 80}, fast)
	if err != nil || !reflect.DeepEqual(got, f.open) {
		t.Errorf("one failed: got %v %v, want %v", got, err, f.open)
	}

	// A whole pass: that is no silence, and the other ports wouldn't do better.
	// What was found before stays.
	f = &fakeTCP{open: map[netip.Addr]uint16{ip(1): 443}}
	f.fail = func(a netip.AddrPort) error {
		if a.Port() == 80 {
			return syscall.ENETUNREACH
		}
		return nil
	}
	got, err = connectAll(context.Background(), f.connect, ips(1, 2, 3), []uint16{443, 80, 22}, fast)
	if !errors.Is(err, syscall.ENETUNREACH) || !reflect.DeepEqual(got, f.open) {
		t.Errorf("a pass failed: got %v %v, want %v and ENETUNREACH", got, err, f.open)
	}
	if len(f.asked) != 5 {
		t.Errorf("asked %v, want no third pass", f.asked)
	}
}

// ---------------------------------------------------------------- one connection

var loopback = netip.MustParseAddr("127.0.0.1")

func listen(t *testing.T) (net.Listener, netip.AddrPort) {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	return l, to(loopback, uint16(l.Addr().(*net.TCPAddr).Port))
}

// It is closed at once, with a reset (nothing lingers), and nothing was sent.
func TestConnectTCPOpen(t *testing.T) {
	l, at := listen(t)
	open, err := connectTCP(context.Background(), at)
	if !open || err != nil {
		t.Fatalf("got %v %v, want it open", open, err)
	}
	c, err := l.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	got, err := io.ReadAll(c)
	if len(got) != 0 || !errors.Is(err, syscall.ECONNRESET) {
		t.Errorf("the other side read %q, %v, want only a reset", got, err)
	}
}

func TestConnectTCPRefused(t *testing.T) {
	l, at := listen(t)
	l.Close()
	if open, err := connectTCP(context.Background(), at); open || err != nil {
		t.Errorf("got %v %v, want silence", open, err)
	}
}

func TestLocalFailure(t *testing.T) {
	routed, unrouted := func() bool { return true }, func() bool { return false }
	failed := func(err error) error {
		return &net.OpError{Op: "dial", Net: "tcp4", Err: os.NewSyscallError("connect", err)}
	}
	for _, c := range []struct {
		err    error
		routed func() bool
		want   bool
	}{
		{failed(syscall.ECONNREFUSED), routed, false},
		{failed(syscall.ECONNRESET), routed, false},
		{&net.OpError{Op: "dial", Err: os.ErrDeadlineExceeded}, routed, false},
		// A router says so of an address nobody has; this machine, when it has
		// no route.
		{failed(syscall.EHOSTUNREACH), routed, false},
		{failed(syscall.ENETUNREACH), routed, false},
		// Other ways of a router, or of a firewall, to say no by ICMP.
		{failed(syscall.ENOPROTOOPT), routed, false},
		{failed(syscall.EHOSTDOWN), routed, false},
		{failed(syscall.ENONET), routed, false},
		{failed(syscall.EHOSTUNREACH), unrouted, true},
		{failed(syscall.ENETUNREACH), unrouted, true},
		{failed(syscall.EACCES), routed, true},
		{failed(syscall.EPERM), routed, true},
		{failed(syscall.EADDRNOTAVAIL), routed, true},
		{failed(syscall.EMFILE), routed, true},
	} {
		if got := localFailure(c.err, c.routed); got != c.want {
			t.Errorf("%v: got %v, want %v", c.err, got, c.want)
		}
	}
}

func TestHasRoute(t *testing.T) {
	if !hasRoute(to(loopback, 443)) {
		t.Error("no route to the loopback")
	}
}

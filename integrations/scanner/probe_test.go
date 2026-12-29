package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/netip"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

var (
	selfIP  = netip.MustParseAddr("10.20.0.5")
	selfMAC = mac{0x00, 0x00, 0x5E, 0x00, 0x53, 0x05}
)

func ips(last ...int) []netip.Addr {
	var out []netip.Addr
	for _, b := range last {
		out = append(out, ip(b))
	}
	return out
}

// ---------------------------------------------------------------- packets

func TestEncodeARPRequest(t *testing.T) {
	want := []byte{
		0, 1, 8, 0, 6, 4, 0, 1, // Ethernet, IPv4, their lengths, a request
		0x00, 0x00, 0x5E, 0x00, 0x53, 0x05, 10, 20, 0, 5,
		0, 0, 0, 0, 0, 0, 10, 20, 0, 9,
	}
	if got := encodeARPRequest(selfIP, selfMAC, ip(9)); !bytes.Equal(got, want) {
		t.Errorf("got  % x\nwant % x", got, want)
	}
}

func arpReplyBytes() []byte {
	return []byte{
		0, 1, 8, 0, 6, 4, 0, 2,
		0x00, 0x00, 0x5E, 0x00, 0x53, 0x09, 10, 20, 0, 9,
		0x00, 0x00, 0x5E, 0x00, 0x53, 0x05, 10, 20, 0, 5,
	}
}

func TestDecodeARPReply(t *testing.T) {
	// Ethernet pads a short frame to 46 bytes.
	got, ok := decodeARPReply(append(arpReplyBytes(), make([]byte, 18)...))
	if want := (arpReply{ip: ip(9), mac: hw(9)}); !ok || got != want {
		t.Errorf("got %v %v, want %v", got, ok, want)
	}
	for name, change := range map[string]func([]byte) []byte{
		"a request":             func(b []byte) []byte { b[7] = 1; return b },
		"a short frame":         func(b []byte) []byte { return b[:27] },
		"nothing":               func(b []byte) []byte { return nil },
		"another hardware type": func(b []byte) []byte { b[1] = 6; return b },
		"another protocol type": func(b []byte) []byte { b[2], b[3] = 0x86, 0xDD; return b },
		"other lengths":         func(b []byte) []byte { b[4] = 8; return b },
		"a zero MAC":            func(b []byte) []byte { copy(b[8:14], make([]byte, 6)); return b },
		"a multicast MAC":       func(b []byte) []byte { b[8] = 0x01; return b },
	} {
		if got, ok := decodeARPReply(change(arpReplyBytes())); ok {
			t.Errorf("%s was read as %v", name, got)
		}
	}
}

func TestEncodeEcho(t *testing.T) {
	for _, x := range [][2]uint16{{0x1234, 7}, {0xFFFF, 0xFFFF}, {0, 0}} {
		b := encodeEcho(x[0], x[1])
		if b[0] != 8 || b[1] != 0 {
			t.Errorf("type %d code %d, want 8 0", b[0], b[1])
		}
		if id, seq := binary.BigEndian.Uint16(b[4:]), binary.BigEndian.Uint16(b[6:]); id != x[0] || seq != x[1] {
			t.Errorf("id %d seq %d, want %v", id, seq, x)
		}
		var sum uint32
		for i := 0; i < len(b); i += 2 {
			sum += uint32(binary.BigEndian.Uint16(b[i:]))
		}
		for sum > 0xFFFF {
			sum = sum>>16 + sum&0xFFFF
		}
		if sum != 0xFFFF {
			t.Errorf("%v: sums to %#x, want 0xffff", x, sum)
		}
	}
}

func TestIsEchoReply(t *testing.T) {
	reply := func() []byte { b := encodeEcho(0x1234, 7); b[0] = 0; return b }
	if !isEchoReply(reply(), 0x1234) {
		t.Error("our reply was refused")
	}
	for name, b := range map[string][]byte{
		"a request":          encodeEcho(0x1234, 7),
		"another program's":  func() []byte { b := encodeEcho(0x1235, 7); b[0] = 0; return b }(),
		"an unreachable":     func() []byte { b := reply(); b[0] = 3; return b }(),
		"a truncated packet": reply()[:7],
	} {
		if isEchoReply(b, 0x1234) {
			t.Errorf("%s was accepted", name)
		}
	}
}

// ---------------------------------------------------------------- sweep

type fakeLink struct {
	answer func(target netip.Addr, asked int) []arpReply // asked: how many times, this one included
	send   func(target netip.Addr) error                 // nil = every send works
	asked  []netip.Addr
	at     []time.Time
	ch     chan arpReply
	broken error
}

func newFakeLink(answer func(netip.Addr, int) []arpReply) *fakeLink {
	return &fakeLink{answer: answer, ch: make(chan arpReply, 1000)}
}

func (f *fakeLink) self() (netip.Addr, mac)  { return selfIP, selfMAC }
func (f *fakeLink) replies() <-chan arpReply { return f.ch }
func (f *fakeLink) err() error               { return f.broken }
func (f *fakeLink) close() error             { return nil }
func (f *fakeLink) requestARP(t netip.Addr) error {
	f.asked = append(f.asked, t)
	f.at = append(f.at, time.Now())
	if f.send != nil {
		if err := f.send(t); err != nil {
			return err
		}
	}
	n := 0
	for _, a := range f.asked {
		if a == t {
			n++
		}
	}
	for _, r := range f.answer(t, n) {
		f.ch <- r
	}
	return nil
}

func itself(t netip.Addr, _ int) []arpReply {
	return []arpReply{{ip: t, mac: hw(int(t.As4()[3]))}}
}

func nobody(netip.Addr, int) []arpReply { return nil }

const (
	fast  = 1000
	short = 20 * time.Millisecond
)

func TestSweepAsksTheSilentOnesAgain(t *testing.T) {
	l := newFakeLink(func(a netip.Addr, asked int) []arpReply {
		if a == ip(2) && asked == 1 || a == ip(3) {
			return nil
		}
		return itself(a, asked)
	})
	got, err := sweep(context.Background(), l, ips(1, 2, 3, 4), fast, short)
	if err != nil {
		t.Fatal(err)
	}
	want := map[netip.Addr][]mac{ip(1): {hw(1)}, ip(2): {hw(2)}, ip(4): {hw(4)}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if want := ips(1, 2, 3, 4, 2, 3); !slices.Equal(l.asked, want) {
		t.Errorf("asked %v, want %v", l.asked, want)
	}
}

func TestSweepKeepsEveryMAC(t *testing.T) {
	l := newFakeLink(func(a netip.Addr, _ int) []arpReply {
		return []arpReply{{a, hw(0x21)}, {a, hw(0x22)}, {a, hw(0x21)}, {ip(77), hw(0x77)}}
	})
	got, err := sweep(context.Background(), l, ips(9), fast, short)
	if err != nil {
		t.Fatal(err)
	}
	if want := (map[netip.Addr][]mac{ip(9): {hw(0x21), hw(0x22)}}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestSweepWaitsForLateReplies(t *testing.T) {
	l := newFakeLink(nobody)
	l.answer = func(a netip.Addr, asked int) []arpReply {
		if asked == 2 {
			time.AfterFunc(short/2, func() { l.ch <- arpReply{a, hw(9)} })
		}
		return nil
	}
	got, err := sweep(context.Background(), l, ips(9), fast, 10*short)
	if err != nil || len(got) != 1 {
		t.Errorf("got %v %v, want the late reply", got, err)
	}
}

func TestSweepSelf(t *testing.T) {
	for _, c := range []struct {
		targets []netip.Addr
		want    map[netip.Addr][]mac
	}{
		{ips(4, 5), map[netip.Addr][]mac{ip(4): {hw(4)}, selfIP: {selfMAC}}},
		{ips(4), map[netip.Addr][]mac{ip(4): {hw(4)}}},
	} {
		l := newFakeLink(itself)
		got, err := sweep(context.Background(), l, c.targets, fast, short)
		if err != nil || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%v: got %v %v, want %v", c.targets, got, err, c.want)
		}
		if slices.Contains(l.asked, selfIP) {
			t.Errorf("%v: the machine asked for its own address", c.targets)
		}
	}
}

func TestSweepCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(short, cancel)
	start := time.Now()
	// One packet a second: it is cancelled between two of them.
	got, err := sweep(ctx, newFakeLink(itself), ips(1, 2, 3), 1, time.Minute)
	if !errors.Is(err, context.Canceled) || got != nil {
		t.Errorf("got %v %v, want only context.Canceled", got, err)
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Errorf("took %s", d)
	}
}

func TestSweepCancelledWhileWaiting(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*short)
	defer cancel()
	start := time.Now()
	if _, err := sweep(ctx, newFakeLink(itself), ips(1), fast, time.Minute); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("got %v, want the context's error", err)
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Errorf("took %s", d)
	}
}

func TestSweepRate(t *testing.T) {
	var targets []netip.Addr
	for i := range 20 {
		targets = append(targets, ip(100+i))
	}
	l := newFakeLink(itself)
	start := time.Now()
	if _, err := sweep(context.Background(), l, targets, 100, 0); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d < 180*time.Millisecond {
		t.Errorf("20 packets at 100 a second took %s", d)
	}
	for i := 1; i < len(l.at); i++ {
		if gap := l.at[i].Sub(l.at[i-1]); gap < 9*time.Millisecond {
			t.Errorf("packet %d came %s after the one before", i, gap)
		}
	}
}

func TestSweepFailedSends(t *testing.T) {
	l := newFakeLink(itself)
	l.send = func(a netip.Addr) error {
		if a == ip(1) {
			return syscall.ENOBUFS
		}
		return nil
	}
	got, err := sweep(context.Background(), l, ips(1, 2), fast, short)
	if err != nil || len(got) != 1 {
		t.Errorf("one failed send: got %v %v, want the other's answer", got, err)
	}

	l = newFakeLink(itself)
	l.send = func(netip.Addr) error { return syscall.ENETDOWN }
	got, err = sweep(context.Background(), l, ips(1, 2), fast, short)
	if !errors.Is(err, syscall.ENETDOWN) || got != nil {
		t.Errorf("every send failed: got %v %v, want only ENETDOWN", got, err)
	}
}

func TestSweepBrokenLink(t *testing.T) {
	l := newFakeLink(nobody)
	l.broken = syscall.ENETDOWN
	close(l.ch)
	got, err := sweep(context.Background(), l, ips(1, 2), fast, 0)
	if !errors.Is(err, syscall.ENETDOWN) || got != nil {
		t.Errorf("got %v %v, want only ENETDOWN", got, err)
	}
	// Closed under it: still not a network where nobody answers.
	l.broken = nil
	if got, err := sweep(context.Background(), l, ips(1, 2), fast, 0); err == nil {
		t.Errorf("a closed link gave %v and no error", got)
	}
}

// The socket breaks at the very end of the wait: whichever is seen first, it is
// an error.
func TestWaitSeesABrokenSocketAtTheEnd(t *testing.T) {
	in := make(chan int)
	close(in)
	p := probe[int]{ctx: context.Background(), in: in, broken: func() error { return syscall.ENETDOWN }}
	for range 5000 {
		if err := p.wait(0); !errors.Is(err, syscall.ENETDOWN) {
			t.Fatalf("got %v, want ENETDOWN", err)
		}
	}
}

// ---------------------------------------------------------------- pingAll

type fakePinger struct {
	silent netip.Addr
	fail   error
	seqs   []uint16
	ch     chan netip.Addr
	broken error
}

func (f *fakePinger) answers() <-chan netip.Addr { return f.ch }
func (f *fakePinger) err() error                 { return f.broken }
func (f *fakePinger) close() error               { return nil }
func (f *fakePinger) echo(t netip.Addr, seq uint16) error {
	f.seqs = append(f.seqs, seq)
	if t != f.silent && f.fail == nil {
		f.ch <- t
		f.ch <- ip(77) // somebody we didn't ask
	}
	return f.fail
}

func TestPingAll(t *testing.T) {
	p := &fakePinger{silent: ip(2), ch: make(chan netip.Addr, 100)}
	got, err := pingAll(context.Background(), p, ips(1, 2, 3), fast, short)
	if err != nil {
		t.Fatal(err)
	}
	if want := (map[netip.Addr]bool{ip(1): true, ip(3): true}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if want := []uint16{0, 1, 2}; !slices.Equal(p.seqs, want) {
		t.Errorf("sequence numbers %v, want one pass, %v", p.seqs, want)
	}
}

func TestPingAllErrors(t *testing.T) {
	p := &fakePinger{fail: syscall.EPERM, ch: make(chan netip.Addr)}
	if got, err := pingAll(context.Background(), p, ips(1, 2), fast, short); !errors.Is(err, syscall.EPERM) || got != nil {
		t.Errorf("every send failed: got %v %v", got, err)
	}
	p = &fakePinger{silent: ip(1), broken: syscall.ENETDOWN, ch: make(chan netip.Addr)}
	close(p.ch)
	if got, err := pingAll(context.Background(), p, ips(1), fast, 0); !errors.Is(err, syscall.ENETDOWN) || got != nil {
		t.Errorf("broken socket: got %v %v", got, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p = &fakePinger{silent: ip(1), ch: make(chan netip.Addr)}
	if got, err := pingAll(ctx, p, ips(1), fast, 0); !errors.Is(err, context.Canceled) || got != nil {
		t.Errorf("cancelled: got %v %v", got, err)
	}
}

// ---------------------------------------------------------------- receiver

// within fails the test when f, which should end at once, doesn't.
func within(t *testing.T, what string, f func()) {
	t.Helper()
	done := make(chan struct{})
	go func() { f(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatalf("%s: still running", what)
	}
}

func TestReceiverStop(t *testing.T) {
	closed := make(chan struct{})
	ended := make(chan struct{})
	in := make(chan int, 10)
	r := receive(func() (int, bool, error) {
		select {
		case n := <-in:
			return n, n%2 == 1, nil
		case <-closed:
			close(ended)
			return 0, false, errors.New("use of closed file")
		}
	})
	in <- 2 // not for us
	in <- 3
	if got := <-r.out; got != 3 {
		t.Errorf("got %d, want 3", got)
	}
	calls := 0
	shut := func() error { calls++; close(closed); return syscall.EIO }
	within(t, "stop while reading", func() {
		if err := r.stop(shut); err != syscall.EIO {
			t.Errorf("stop gave %v, want the error of closing", err)
		}
	})
	select {
	case <-ended:
	default:
		t.Error("stop returned before the reading ended")
	}
	if _, open := <-r.out; open || r.err() != nil {
		t.Errorf("after stop: open %v, err %v; the close is not an error", open, r.err())
	}
	if r.stop(shut); calls != 1 {
		t.Errorf("closed %d times", calls)
	}
}

func TestReceiverStopWithNobodyReading(t *testing.T) {
	r := receive(func() (int, bool, error) { return 1, true, nil })
	within(t, "stop with a reply nobody took", func() { r.stop(func() error { return nil }) })
}

func TestReceiverReadError(t *testing.T) {
	r := receive(func() (int, bool, error) { return 0, false, syscall.ENETDOWN })
	within(t, "a read error", func() {
		for range r.out {
		}
	})
	if r.err() != syscall.ENETDOWN {
		t.Errorf("got %v, want ENETDOWN", r.err())
	}
	within(t, "stop after a read error", func() { r.stop(func() error { return nil }) })
}

// ---------------------------------------------------------------- interface

func TestPickInterface(t *testing.T) {
	nic := func(index int, name string, flags net.Flags, m mac) net.Interface {
		return net.Interface{Index: index, Name: name, Flags: flags, HardwareAddr: m[:]}
	}
	bare := net.Interface{Index: 1, Name: "bare", Flags: net.FlagUp}
	addrs := map[string][]string{
		"bare": {"10.20.0.40/24"}, "down": {"10.20.0.41/24"}, "other": {"10.30.0.5/24", "fd00::5/64"},
		"eth0": {"fd00::5/64", "10.30.0.6/24", "10.20.0.5/24"}, "eth1": {"10.20.0.6/24"},
	}
	read := func(i net.Interface) ([]net.Addr, error) {
		if i.Name == "gone" {
			return nil, syscall.ENODEV
		}
		var out []net.Addr
		for _, s := range addrs[i.Name] {
			a, n, err := net.ParseCIDR(s)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, &net.IPNet{IP: a, Mask: n.Mask})
		}
		return out, nil
	}
	useless := []net.Interface{bare, nic(2, "down", 0, hw(2)), nic(3, "other", net.FlagUp, hw(3))}

	all := append([]net.Interface{nic(9, "eth1", net.FlagUp, hw(9)), nic(8, "eth0", net.FlagUp, selfMAC),
		nic(4, "gone", net.FlagUp, hw(4))}, useless...)
	got, err := pickInterface(scanned, all, read)
	if want := (station{index: 8, ip: selfIP, mac: selfMAC}); err != nil || got != want {
		t.Errorf("got %+v %v, want %+v", got, err, want)
	}

	_, err = pickInterface(scanned, useless, read)
	if want := "no interface of this machine has an address in 10.20.0.0/24"; err == nil || err.Error() != want {
		t.Errorf("got %v, want %q", err, want)
	}
	// One that couldn't be read may be the one.
	_, err = pickInterface(scanned, append(useless, nic(4, "gone", net.FlagUp, hw(4))), read)
	if !errors.Is(err, syscall.ENODEV) {
		t.Errorf("got %v, want it to say what couldn't be read", err)
	}
}

func TestSocketError(t *testing.T) {
	err := socketError("ARP", syscall.EPERM)
	if !errors.Is(err, syscall.EPERM) || !strings.Contains(err.Error(), "NET_RAW") {
		t.Errorf("got %v, want it to name NET_RAW", err)
	}
	if err := socketError("ARP", syscall.EMFILE); !errors.Is(err, syscall.EMFILE) || strings.Contains(err.Error(), "NET_RAW") {
		t.Errorf("got %v, NET_RAW has nothing to do with it", err)
	}
}

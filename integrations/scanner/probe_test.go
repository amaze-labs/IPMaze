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

var scanned = netip.MustParsePrefix("10.20.0.0/24")

func ip(n int) netip.Addr { return netip.AddrFrom4([4]byte{10, 20, 0, byte(n)}) }
func hw(n int) mac        { return mac{0, 0, 0x5e, 0, 0x53, byte(n)} }

// everyone is every usable address of the network.
func everyone() []netip.Addr { return config{}.targets(scanned) }

func TestMAC(t *testing.T) {
	if got := hw(1).String(); got != "00:00:5E:00:53:01" || hw(1).local() {
		t.Errorf("got %s", got)
	}
	if !(mac{0x02, 0, 0x5e, 0, 0x53, 1}).local() {
		t.Error("02:… is locally administered")
	}
}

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

func TestDecodeEchoReply(t *testing.T) {
	reply := func() []byte { b := encodeEcho(0x1234, 7); b[0] = 0; return b }
	if seq, ok := decodeEchoReply(reply(), 0x1234); !ok || seq != 7 {
		t.Errorf("our reply: got %d %v, want 7", seq, ok)
	}
	for name, b := range map[string][]byte{
		"a request":          encodeEcho(0x1234, 7),
		"another program's":  func() []byte { b := encodeEcho(0x1235, 7); b[0] = 0; return b }(),
		"an unreachable":     func() []byte { b := reply(); b[0] = 3; return b }(),
		"a truncated packet": reply()[:7],
	} {
		if _, ok := decodeEchoReply(b, 0x1234); ok {
			t.Errorf("%s was accepted", name)
		}
	}
}

// ---------------------------------------------------------------- sweep

type fakeLink struct {
	answer func(target netip.Addr, asked int) []arpReply // asked: how many times, this one included
	send   func(target netip.Addr) error                 // nil = every send works
	mine   map[netip.Addr]mac                            // this machine's addresses
	asked  []netip.Addr
	at     []time.Time
	ch     chan arpReply
	broken error
	closes int
	gone   error // what usable says, after the sends worked
}

func newFakeLink(answer func(netip.Addr, int) []arpReply) *fakeLink {
	return &fakeLink{answer: answer, mine: map[netip.Addr]mac{selfIP: selfMAC}, ch: make(chan arpReply, 1000)}
}

func (f *fakeLink) own() map[netip.Addr]mac  { return f.mine }
func (f *fakeLink) replies() <-chan arpReply { return f.ch }
func (f *fakeLink) err() error               { return f.broken }
func (f *fakeLink) close() error             { f.closes++; return nil }
func (f *fakeLink) usable() error            { return f.gone }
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
	fast  = 1000             // packets a second
	quick = time.Millisecond // the same, as a gap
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

// A machine doesn't answer its own ARP, whichever of its addresses is asked.
func TestSweepOwnAddresses(t *testing.T) {
	for _, c := range []struct {
		targets []netip.Addr
		want    map[netip.Addr][]mac
	}{
		{ips(4, 5), map[netip.Addr][]mac{ip(4): {hw(4)}, selfIP: {selfMAC}}},
		{ips(4, 5, 6), map[netip.Addr][]mac{ip(4): {hw(4)}, selfIP: {selfMAC}, ip(6): {hw(0x66)}}},
		{ips(4), map[netip.Addr][]mac{ip(4): {hw(4)}}},
	} {
		l := newFakeLink(itself)
		l.mine[ip(6)] = hw(0x66)
		got, err := sweep(context.Background(), l, c.targets, fast, short)
		if err != nil || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%v: got %v %v, want %v", c.targets, got, err, c.want)
		}
		if want := ips(4); !slices.Equal(l.asked, want) {
			t.Errorf("%v: asked %v, want %v", c.targets, l.asked, want)
		}
	}
}

// One device forging replies must not fill the memory.
func TestSweepBoundsTheMACs(t *testing.T) {
	l := newFakeLink(func(a netip.Addr, _ int) []arpReply {
		var out []arpReply
		for i := range 100 {
			out = append(out, arpReply{a, hw(i)})
		}
		return out
	})
	got, err := sweep(context.Background(), l, ips(9), fast, short)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(got[ip(9)]); n != 16 || got[ip(9)][0] != hw(0) {
		t.Errorf("kept %d MACs, want the first 16: %v", n, got[ip(9)])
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
	// 1 can never be sent to, 2 only the second time, 3 is silent.
	l := newFakeLink(func(a netip.Addr, asked int) []arpReply {
		if a == ip(3) {
			return nil
		}
		return itself(a, asked)
	})
	l.send = func(a netip.Addr) error {
		if a == ip(1) || a == ip(2) && len(l.asked) <= 4 {
			return syscall.ENOBUFS
		}
		return nil
	}
	got, err := sweep(context.Background(), l, ips(1, 2, 3, 4), fast, short)
	if want := (map[netip.Addr][]mac{ip(2): {hw(2)}, ip(4): {hw(4)}}); err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("some failed sends: got %v %v, want %v", got, err, want)
	}

	l = newFakeLink(itself)
	l.send = func(netip.Addr) error { return syscall.ENETDOWN }
	got, err = sweep(context.Background(), l, ips(1, 2), fast, short)
	if !errors.Is(err, syscall.ENETDOWN) || got != nil {
		t.Errorf("every send failed: got %v %v, want only ENETDOWN", got, err)
	}
}

// The link went away between the two passes: what is left of the first one is
// not the whole network.
func TestSweepSecondPassFails(t *testing.T) {
	l := newFakeLink(func(a netip.Addr, _ int) []arpReply {
		if a == ip(1) {
			return itself(a, 1)
		}
		return nil
	})
	l.send = func(netip.Addr) error {
		if len(l.asked) > 3 {
			return syscall.ENETDOWN
		}
		return nil
	}
	got, err := sweep(context.Background(), l, ips(1, 2, 3), fast, short)
	if !errors.Is(err, syscall.ENETDOWN) || got != nil {
		t.Errorf("got %v %v, want only ENETDOWN", got, err)
	}
	if want := ips(1, 2, 3, 2, 3); !slices.Equal(l.asked, want) {
		t.Errorf("asked %v, want %v", l.asked, want)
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
	answer func(target netip.Addr, seq uint16, asked int) []pingReply // nil = all but silent; asked: how many times
	fail   error
	asked  []netip.Addr
	at     []time.Time
	ch     chan pingReply
	broken error
}

func (f *fakePinger) answers() <-chan pingReply { return f.ch }
func (f *fakePinger) err() error                { return f.broken }
func (f *fakePinger) close() error              { return nil }
func (f *fakePinger) echo(t netip.Addr, seq uint16) error {
	f.asked = append(f.asked, t)
	f.at = append(f.at, time.Now())
	if f.fail != nil {
		return f.fail
	}
	if f.answer != nil {
		n := 0
		for _, a := range f.asked {
			if a == t {
				n++
			}
		}
		for _, r := range f.answer(t, seq, n) {
			f.ch <- r
		}
	} else if t != f.silent {
		f.ch <- pingReply{t, seq}
	}
	return nil
}

// The rate is a ceiling, at one a second and at odd values too.
func TestTimeOf(t *testing.T) {
	for _, c := range []struct {
		packets, rate int
		want          time.Duration
	}{
		{1, 50, 20 * time.Millisecond}, {2, 50, 40 * time.Millisecond},
		{1, 1, time.Second}, {2, 1, 2 * time.Second},
		{2, 5, 400 * time.Millisecond}, {2, 1000, 2 * time.Millisecond},
	} {
		if got := timeOf(c.packets, c.rate); got != c.want {
			t.Errorf("%d packets at %d a second: %s, want %s", c.packets, c.rate, got, c.want)
		}
	}
}

func TestPingAll(t *testing.T) {
	p := &fakePinger{silent: ip(2), ch: make(chan pingReply, 100)}
	got, err := pingAll(context.Background(), p, ips(1, 2, 3), 1, quick, short)
	if err != nil {
		t.Fatal(err)
	}
	if want := (map[netip.Addr]bool{ip(1): true, ip(3): true}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if want := ips(1, 2, 3); !slices.Equal(p.asked, want) {
		t.Errorf("asked %v, want one pass, %v", p.asked, want)
	}
}

// Behind a router the first packet is often lost while the router resolves.
func TestPingAllAsksTheSilentOnesAgain(t *testing.T) {
	p := &fakePinger{ch: make(chan pingReply, 100)}
	p.answer = func(a netip.Addr, seq uint16, asked int) []pingReply {
		if a == ip(2) && asked == 1 || a == ip(3) {
			return nil
		}
		return []pingReply{{a, seq}}
	}
	got, err := pingAll(context.Background(), p, ips(1, 2, 3, 4), 2, quick, short)
	if err != nil {
		t.Fatal(err)
	}
	if want := (map[netip.Addr]bool{ip(1): true, ip(2): true, ip(4): true}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if want := ips(1, 2, 3, 4, 2, 3); !slices.Equal(p.asked, want) {
		t.Errorf("asked %v, want %v", p.asked, want)
	}
}

// Another machine answering in its place, even one that is asked too, is not
// the address answering.
func TestPingAllOnlyTheAddressAsked(t *testing.T) {
	p := &fakePinger{ch: make(chan pingReply, 100)}
	p.answer = func(_ netip.Addr, seq uint16, _ int) []pingReply {
		return []pingReply{{ip(1), seq}, {ip(77), seq}, {ip(2), 900}}
	}
	got, err := pingAll(context.Background(), p, ips(3, 2, 1), 1, quick, short)
	if err != nil {
		t.Fatal(err)
	}
	if want := (map[netip.Addr]bool{ip(1): true}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// .1 is asked last, and its replies to the others' echoes don't count.
	got, err = pingAll(context.Background(), p, ips(3, 2), 1, quick, short)
	if err != nil || len(got) != 0 {
		t.Errorf("got %v %v, want nobody", got, err)
	}
}

func TestPingAllErrors(t *testing.T) {
	p := &fakePinger{fail: syscall.EPERM, ch: make(chan pingReply)}
	if got, err := pingAll(context.Background(), p, ips(1, 2), 1, quick, short); !errors.Is(err, syscall.EPERM) || got != nil {
		t.Errorf("every send failed: got %v %v", got, err)
	}
	p = &fakePinger{silent: ip(1), broken: syscall.ENETDOWN, ch: make(chan pingReply)}
	close(p.ch)
	if got, err := pingAll(context.Background(), p, ips(1), 1, quick, 0); !errors.Is(err, syscall.ENETDOWN) || got != nil {
		t.Errorf("broken socket: got %v %v", got, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p = &fakePinger{silent: ip(1), ch: make(chan pingReply)}
	if got, err := pingAll(ctx, p, ips(1), 1, quick, 0); !errors.Is(err, context.Canceled) || got != nil {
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
	const up, linked = net.FlagUp, net.FlagUp | net.FlagRunning
	nic := func(index int, name string, flags net.Flags, m mac) net.Interface {
		return net.Interface{Index: index, Name: name, Flags: flags, HardwareAddr: m[:]}
	}
	lo := net.Interface{Index: 1, Name: "lo", Flags: linked | net.FlagLoopback}
	addrs := map[string][]string{
		"lo": {"127.0.0.1/8", "10.20.0.40/32"}, "down": {"10.20.0.41/24"},
		"other": {"10.30.0.5/24", "fd00::5/64"}, "pulled": {"10.20.0.42/24"},
		"eth0": {"fd00::5/64", "10.30.0.6/24", "10.20.0.5/24", "10.20.0.7/32"}, "eth1": {"10.20.0.6/24"},
		"spare": {"10.20.0.5/24"},
	}
	read := func(i net.Interface) ([]net.Addr, error) {
		if i.Name == "unread" {
			return nil, syscall.EIO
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
	down, other := nic(2, "down", net.FlagRunning, hw(2)), nic(3, "other", linked, hw(3))
	pulled, unread := nic(4, "pulled", up, hw(4)), nic(5, "unread", linked, hw(5))
	eth0, eth1 := nic(8, "eth0", linked, selfMAC), nic(9, "eth1", linked, hw(9))
	spare := nic(10, "spare", up, hw(10))

	got, err := pickInterface(scanned, []net.Interface{spare, eth1, eth0, pulled, other, down, lo}, read)
	want := station{index: 8, ip: selfIP, mac: selfMAC, own: map[netip.Addr]mac{
		selfIP: selfMAC, ip(7): selfMAC, ip(6): hw(9), ip(42): hw(4),
		ip(40): selfMAC, // the loopback has no MAC: the segment sees eth0's
	}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v %v, want %+v", got, err, want)
	}

	for _, c := range []struct {
		all    []net.Interface
		want   string
		routed bool // scanned by ping instead
		local  bool // an address there was found
	}{
		{[]net.Interface{other}, "no interface of this machine has an address in 10.20.0.0/24", true, false},
		// The machine is on the network: no weaker scan in place of an error.
		{[]net.Interface{other, down}, "interface down is down", false, true},
		{[]net.Interface{lo, other}, "interface lo has no MAC address, which ARP needs", false, true},
		{[]net.Interface{lo, down, other, pulled}, "interface pulled has no link", false, true},
		// Its addresses would be reported as silent.
		{[]net.Interface{eth0, unread}, "interface unread: input/output error", false, true},
		{[]net.Interface{unread, eth0}, "interface unread: input/output error", false, true},
		{[]net.Interface{other, unread}, "interface unread: input/output error", false, false},
	} {
		_, err := pickInterface(scanned, c.all, read)
		if err == nil || err.Error() != c.want || errors.Is(err, errNoInterface) != c.routed || hasAddress(err) != c.local {
			t.Errorf("got %v (has an address: %v), want %q, behind a router: %v, has an address: %v",
				err, hasAddress(err), c.want, c.routed, c.local)
		}
	}
}

func TestSocketError(t *testing.T) {
	// The ARP socket is for an interface with an address there.
	if !hasAddress(socketError("ARP", syscall.EPERM)) || hasAddress(socketError("ping", syscall.EPERM)) {
		t.Error("only a failed ARP socket says this machine has an address in the network")
	}
	err := socketError("ARP", syscall.EPERM)
	if !errors.Is(err, syscall.EPERM) || !strings.Contains(err.Error(), "NET_RAW") {
		t.Errorf("got %v, want it to name NET_RAW", err)
	}
	if err := socketError("ARP", syscall.EMFILE); !errors.Is(err, syscall.EMFILE) || strings.Contains(err.Error(), "NET_RAW") {
		t.Errorf("got %v, NET_RAW has nothing to do with it", err)
	}
}

// ---------------------------------------------------------------- still there

// With no carrier a send still succeeds, so the interface is looked at again.
func TestStillThere(t *testing.T) {
	then := station{index: 2, ip: selfIP, mac: selfMAC}
	moved, other := then, then
	moved.index, other.ip = 3, ip(6)
	for name, c := range map[string]struct {
		now  station
		err  error
		lost bool
	}{
		"the same":          {then, nil, false},
		"no link":           {station{}, addressError{errors.New("interface eth0 has no link")}, true},
		"no address":        {station{}, errNoInterface, true},
		"another interface": {moved, nil, true},
		"another address":   {other, nil, true},
	} {
		err := stillThere(then, c.now, c.err)
		if (err != nil) != c.lost || c.lost && !hasAddress(err) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// An address may be on two interfaces, a spare one with no cable among them.
func TestLinkOf(t *testing.T) {
	spare, eth0 := net.Interface{Index: 1, Name: "spare", Flags: net.FlagUp}, net.Interface{Index: 2, Name: "eth0", Flags: net.FlagUp | net.FlagRunning}
	down, other := net.Interface{Index: 3, Name: "down", Flags: net.FlagRunning}, net.Interface{Index: 4, Name: "other", Flags: net.FlagUp | net.FlagRunning}
	read := func(i net.Interface) ([]net.Addr, error) {
		if i.Name == "other" {
			return []net.Addr{&net.IPNet{IP: net.IPv4(10, 30, 0, 5), Mask: net.CIDRMask(24, 32)}}, nil
		}
		return []net.Addr{&net.IPNet{IP: selfIP.AsSlice(), Mask: net.CIDRMask(24, 32)}}, nil
	}
	for _, c := range []struct {
		all  []net.Interface
		want string
	}{
		{[]net.Interface{eth0}, ""},
		{[]net.Interface{spare, eth0}, ""},
		{[]net.Interface{eth0, spare}, ""},
		{[]net.Interface{down, spare, other}, "interface down has no link"},
		{[]net.Interface{other}, "no interface has the address 10.20.0.5"},
	} {
		got := ""
		if err := linkOf(selfIP, c.all, read); err != nil {
			got = err.Error()
		}
		if got != c.want {
			t.Errorf("got %q, want %q", got, c.want)
		}
	}
}

// The loopback stands for any interface with a link: nothing is sent.
func TestWayTo(t *testing.T) {
	got, err := wayTo(netip.MustParsePrefix("127.0.0.0/30"))
	if want := netip.MustParseAddr("127.0.0.1"); err != nil || got != want {
		t.Errorf("got %v %v, want %v", got, err, want)
	}
}

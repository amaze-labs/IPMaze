package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

var (
	first  = netip.MustParsePrefix("10.20.0.0/28")
	second = netip.MustParsePrefix("10.20.1.0/28")
)

type rig struct {
	agent   *agent
	lines   func() []string
	ipmaze  *fakeIPMaze
	link    *fakeLink
	pinger  *fakePinger
	links   []netip.Prefix
	pingers int

	openedLinks   []*fakeLink
	openedPingers []*countedPinger // the routed ones too
	routed        int              // how many of them
	tcp           *fakeTCP         // nobody accepts, and SCAN_TCP_PORTS is off
}

// countedPinger is one opening of the rig's pinger.
type countedPinger struct {
	*fakePinger
	closes int
}

func (p *countedPinger) close() error { p.closes++; return nil }

// closedOnce: every socket that was opened was closed, once.
func (r *rig) closedOnce(t *testing.T, name string) {
	t.Helper()
	for i, l := range r.openedLinks {
		if l.closes != 1 {
			t.Errorf("%s: link %d closed %d times", name, i, l.closes)
		}
	}
	for i, p := range r.openedPingers {
		if p.closes != 1 {
			t.Errorf("%s: pinger %d closed %d times", name, i, p.closes)
		}
	}
}

// newRig is an agent over fakes: on the first network .2, .9 and .10 answer,
// and this machine is .5.
func newRig(t *testing.T) *rig {
	t.Helper()
	log, lines := buffered()
	ipmaze, api := serveIPMaze(t)
	r := &rig{lines: lines, ipmaze: ipmaze, pinger: &fakePinger{silent: ip(9), ch: make(chan pingReply, 100)}, tcp: &fakeTCP{}}
	there := map[netip.Addr]mac{ip(2): hw(0x02), ip(10): hw(0x10), ip(9): hw(0x09)}
	r.agent = &agent{
		c:       config{networks: []netip.Prefix{first, second}, interval: time.Hour, rate: fast, ping: true},
		api:     api,
		rep:     &reporter{log: log},
		wait:    short,
		connect: r.tcp.connect,
		way:     func(netip.Prefix) (netip.Addr, error) { return netip.MustParseAddr("10.20.9.2"), nil },
		openLink: func(n netip.Prefix) (link, error) {
			r.links = append(r.links, n)
			r.link = newFakeLink(func(a netip.Addr, _ int) []arpReply {
				if m, ok := there[a]; ok {
					return []arpReply{{a, m}}
				}
				return nil
			})
			r.openedLinks = append(r.openedLinks, r.link)
			return r.link, nil
		},
		openPinger: func(netip.Prefix) (pinger, error) {
			r.pingers++
			p := &countedPinger{fakePinger: r.pinger}
			r.openedPingers = append(r.openedPingers, p)
			return p, nil
		},
		openRoutedPinger: func() (pinger, error) {
			r.routed++
			p := &countedPinger{fakePinger: r.pinger}
			r.openedPingers = append(r.openedPingers, p)
			return p, nil
		},
	}
	return r
}

// debug turns the DEBUG lines on: only then is the segment pinged too.
func (r *rig) debug() { r.agent.rep.log, r.lines = bufferedFrom(slog.LevelDebug) }

// behindRouter takes the first network away from this machine. Only .2 and .9
// answer the ping there.
func (r *rig) behindRouter() {
	open := r.agent.openLink
	r.agent.openLink = func(n netip.Prefix) (link, error) {
		if n == first {
			return nil, fmt.Errorf("%w in %s", errNoInterface, n)
		}
		return open(n)
	}
	r.pinger.answer = func(a netip.Addr, seq uint16, _ int) []pingReply {
		if a == ip(2) || a == ip(9) {
			return []pingReply{{a, seq}}
		}
		return nil
	}
}

// line is the first that has every part.
func line(lines []string, parts ...string) string {
	for _, l := range lines {
		if !slices.ContainsFunc(parts, func(p string) bool { return !strings.Contains(l, p) }) {
			return l
		}
	}
	return ""
}

func TestCycle(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{first}
	r.debug()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := r.lines()
	if line(got, `msg="scan done"`, "network=10.20.0.0/28 method=arp answered=4") == "" {
		t.Errorf("no summary in\n%s", strings.Join(got, "\n"))
	}
	if l := line(got, "msg=found", "ip=10.20.0.9 "); !strings.HasSuffix(l, "ping=no") {
		t.Errorf("the silent to ping: %q", l)
	}
	// This machine's own address is not pinged.
	if l := line(got, "ip=10.20.0.5 "); l == "" || strings.Contains(l, "ping=") {
		t.Errorf("this machine: %q", l)
	}
	if len(r.pinger.asked) != 3 {
		t.Errorf("%d echoes, want 3", len(r.pinger.asked))
	}
}

// Each network has its own method.
func TestCycleBehindARouter(t *testing.T) {
	r := newRig(t)
	r.behindRouter()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.closedOnce(t, "routed")
	if r.routed != 1 || r.pingers != 0 || !slices.Equal(r.links, []netip.Prefix{second}) {
		t.Errorf("%d routed pingers, %d local, links on %v", r.routed, r.pingers, r.links)
	}
	want := []string{
		`level=INFO msg="scan done" network=10.20.0.0/28 method=ping answered=2`,
		`level=INFO msg="scan done" network=10.20.1.0/28 method=arp answered=0`,
	}
	if got := r.lines(); !slices.Equal(got, want) {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	// Every address, then again the 12 silent ones.
	if len(r.pinger.asked) != 14+12 {
		t.Errorf("%d echoes, want 26", len(r.pinger.asked))
	}
}

// What ignores the ping may accept a connection, and then it is there like the
// others.
func TestCycleTCP(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{first}
	r.debug()
	r.agent.c.tcpPorts = []uint16{443, 22}
	r.behindRouter()
	r.tcp.open = map[netip.Addr]uint16{ip(3): 443, ip(10): 443, ip(11): 22}
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := []string{
		`level=INFO msg="scan done" network=10.20.0.0/28 method=ping answered=5`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.2`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.3 port=443`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.9`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.10 port=443`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.11 port=22`,
	}
	if got := r.lines(); !slices.Equal(got, want) {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	// The 12 silent to the ping, then the 10 that were to 443 too.
	if len(r.tcp.asked) != 12+10 {
		t.Errorf("%d connections, want 22: %v", len(r.tcp.asked), r.tcp.asked)
	}
	for _, x := range r.tcp.asked {
		if a := x.Addr(); a == ip(2) || a == ip(9) || !first.Contains(a) {
			t.Errorf("connected to %s", x)
		}
	}
}

// Without the connections the scan is partial: nothing is sent of it.
func TestCycleTCPFails(t *testing.T) {
	r := newRig(t)
	r.agent.c.tcpPorts = []uint16{443, 80}
	r.behindRouter()
	r.tcp.fail = func(netip.AddrPort) error { return syscall.EMFILE }
	// The error is what makes SCAN_RUN_ONCE exit with 1.
	err := r.agent.cycle(context.Background())
	if err == nil || !errors.Is(err, syscall.EMFILE) || !strings.Contains(err.Error(), first.String()) {
		t.Errorf("got %v", err)
	}
	if got := r.ipmaze.bodies(); len(got) != 1 || !strings.Contains(got[0], second.String()) {
		t.Errorf("sent %v", got)
	}
	got := r.lines()
	if len(got) != 2 || line(got, "level=ERROR", `msg="scan failed"`, "network=10.20.0.0/28",
		"too many open files", "SCAN_TCP_PORTS=off") == "" || line(got, `msg="scan done"`, "network=10.20.1.0/28") == "" {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	if len(r.tcp.asked) != 12 {
		t.Errorf("%d connections, want one pass", len(r.tcp.asked))
	}
}

// waySecond is a way that changes while the network is scanned.
func waySecond(to netip.Addr, err error) func(netip.Prefix) (netip.Addr, error) {
	calls := 0
	return func(netip.Prefix) (netip.Addr, error) {
		if calls++; calls > 1 {
			return to, err
		}
		return netip.MustParseAddr("10.20.9.2"), nil
	}
}

func TestCycleBehindARouterFails(t *testing.T) {
	for name, c := range map[string]struct {
		fail   func(*rig)
		want   string
		opened int
	}{
		"SCAN_PING=false": {
			func(r *rig) { r.agent.c.ping = false },
			"10.20.0.0/28 is behind a router and SCAN_PING is false", 0,
		},
		// The ping is all there is: without it there is no report.
		"the socket": {
			func(r *rig) {
				r.agent.openRoutedPinger = func() (pinger, error) { return nil, errors.New("not allowed") }
			}, "not allowed", 0,
		},
		"no route": {func(r *rig) { r.pinger.fail = syscall.ENETUNREACH }, "network is unreachable", 1},
		// What the first pass found is not the whole network.
		"the second pass": {func(r *rig) {
			r.pinger.answer = func(a netip.Addr, seq uint16, asked int) []pingReply {
				if asked == 1 && a == ip(14) {
					r.pinger.fail = syscall.ENETDOWN // from the next one on
				}
				return []pingReply{{a, seq}}[:map[bool]int{true: 1, false: 0}[a == ip(2)]]
			}
		}, "network is down", 1},
		// With no carrier the pings still leave: only the interface tells.
		"the link lost": {func(r *rig) {
			r.agent.way = waySecond(netip.Addr{}, errors.New("interface eth0 has no link"))
		}, "lost during the scan: interface eth0 has no link", 1},
		"another way": {func(r *rig) {
			r.agent.way = waySecond(netip.MustParseAddr("192.0.2.7"), nil)
		}, "lost during the scan", 1},
		"no way at all": {func(r *rig) {
			r.agent.way = func(netip.Prefix) (netip.Addr, error) { return netip.Addr{}, errors.New("no route") }
		}, "no route", 0},
	} {
		r := newRig(t)
		r.agent.c.networks = []netip.Prefix{first}
		r.behindRouter()
		c.fail(r)
		if err := r.agent.cycle(context.Background()); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", name, err)
		}
		r.closedOnce(t, name)
		if len(r.openedPingers) != c.opened {
			t.Errorf("%s: %d pingers opened", name, len(r.openedPingers))
		}
		if got := r.lines(); len(got) != 1 || line(got, "level=ERROR", "network=10.20.0.0/28", c.want) == "" {
			t.Errorf("%s: got %q", name, got)
		}
		if got := r.ipmaze.bodies(); len(got) != 0 {
			t.Errorf("%s: sent %v", name, got)
		}
	}
}

// On a local segment the kernel may add an ARP request to each echo.
func TestCyclePingRate(t *testing.T) {
	gaps := func(r *rig) (out []time.Duration) {
		r.agent.c.networks = []netip.Prefix{first}
		r.agent.c.rate = 50
		if err := r.agent.cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
		for i := 1; i < len(r.pinger.at); i++ {
			out = append(out, r.pinger.at[i].Sub(r.pinger.at[i-1]))
		}
		return out
	}
	r := newRig(t)
	r.debug()
	if got := gaps(r); len(got) != 2 || slices.Min(got) < 39*time.Millisecond {
		t.Errorf("local, 50 a second: %v, want 40 ms at least", got)
	}
	r = newRig(t)
	r.behindRouter()
	// Any one of them this short is enough: a slow machine only makes them longer.
	if got := gaps(r); len(got) != 25 || slices.Min(got) < 19*time.Millisecond || slices.Min(got) >= 39*time.Millisecond {
		t.Errorf("behind a router, 50 a second: %v, want 20 ms", got)
	}
}

// systemd-networkd, say, takes the address away with the link: a pulled cable
// must not turn into a scan by ping.
func TestCycleAddressLost(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{first}
	there := r.agent.openLink
	cycle := func() ([]string, error) {
		err := r.agent.cycle(context.Background())
		return r.lines(), err
	}
	if _, err := cycle(); err != nil {
		t.Fatal(err)
	}
	r.behindRouter()
	for range 2 {
		got, err := cycle()
		if err == nil || len(got) != 1 ||
			line(got, "level=ERROR", `error="this machine no longer has an address in 10.20.0.0/28"`) == "" {
			t.Errorf("lost: %v, %q", err, got)
		}
	}
	if r.routed != 0 {
		t.Error("scanned by ping instead")
	}
	r.agent.openLink = there
	if got, err := cycle(); err != nil || line(got, "scan done", "method=arp") == "" {
		t.Errorf("back: %v, %q", err, got)
	}

	// One that was never here goes on by ping, cycle after cycle.
	r = newRig(t)
	r.behindRouter()
	for range 2 {
		if got, err := cycle(); err != nil || line(got, "network=10.20.0.0/28", "method=ping") == "" {
			t.Errorf("behind a router: %v, %q", err, got)
		}
	}
}

// The cable goes during the first sweep: the machine was on the network.
func TestCycleAddressLostInTheFirstSweep(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{first}
	open := r.agent.openLink
	r.agent.openLink = func(n netip.Prefix) (link, error) {
		l, err := open(n)
		r.link.send = func(netip.Addr) error { return syscall.ENETDOWN }
		return l, err
	}
	if err := r.agent.cycle(context.Background()); !errors.Is(err, syscall.ENETDOWN) {
		t.Fatalf("got %v, want ENETDOWN", err)
	}
	r.behindRouter()
	if err := r.agent.cycle(context.Background()); err == nil || r.routed != 0 {
		t.Errorf("got %v, %d pings behind a router", err, r.routed)
	}
}

// The first cycle finds the interface but can't use it, then the address goes
// too: the machine was on the network all the same.
func TestCycleAddressLostAfterAnError(t *testing.T) {
	nic := net.Interface{Index: 2, Name: "eth0", Flags: net.FlagUp, HardwareAddr: selfMAC[:]}
	pick := func(i net.Interface, ip string, err error) error {
		_, got := pickInterface(first, []net.Interface{i}, func(net.Interface) ([]net.Addr, error) {
			return []net.Addr{&net.IPNet{IP: net.ParseIP(ip), Mask: net.CIDRMask(28, 32)}}, err
		})
		return got
	}
	down, noMAC := nic, nic
	down.Flags, noMAC.HardwareAddr = 0, nil
	noMAC.Flags |= net.FlagRunning
	for _, tc := range []struct {
		name  string
		err   error
		local bool
	}{
		{"no link", pick(nic, "10.20.0.5", nil), true},
		{"down", pick(down, "10.20.0.5", nil), true},
		{"no MAC", pick(noMAC, "10.20.0.5", nil), true},
		{"no ARP socket", socketError("ARP", syscall.EPERM), true},
		// These say nothing about where the machine is.
		{"the interface can't be read", pick(nic, "", syscall.EIO), false},
		{"no list of interfaces", syscall.ENOBUFS, false},
	} {
		r := newRig(t)
		r.agent.c.networks = []netip.Prefix{first}
		r.agent.openLink = func(netip.Prefix) (link, error) { return nil, tc.err }
		if err := r.agent.cycle(context.Background()); err == nil || r.routed != 0 {
			t.Errorf("%s: %v, %d pings behind a router", tc.name, err, r.routed)
		}
		r.lines()
		r.behindRouter()
		err := r.agent.cycle(context.Background())
		got := r.lines()
		if tc.local && (err == nil || r.routed != 0 || line(got, "level=ERROR", "no longer has an address in 10.20.0.0/28") == "") {
			t.Errorf("%s, then no address: %v, %q", tc.name, err, got)
		}
		if !tc.local && (err != nil || r.routed != 1) {
			t.Errorf("%s, then behind a router: %v, %q", tc.name, err, got)
		}
	}
}

func TestCyclePingYes(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{first}
	r.pinger.silent = netip.Addr{}
	r.debug()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := r.lines(); line(got, "ip=10.20.0.9 ", "ping=yes") == "" {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
}

func TestCycleWithoutPing(t *testing.T) {
	r := newRig(t)
	r.agent.c.ping = false
	r.debug()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := r.lines()
	if r.pingers != 0 || line(got, "ping=") != "" {
		t.Errorf("%d pingers opened:\n%s", r.pingers, strings.Join(got, "\n"))
	}
	if !slices.Equal(r.links, r.agent.c.networks) {
		t.Errorf("scanned %v", r.links)
	}
}

// The ping of the segment is only for the DEBUG lines: without them it would
// disturb every device at every cycle, for nothing. Behind a router it is the scan.
func TestCyclePingsTheSegmentOnlyForDebug(t *testing.T) {
	r := newRig(t)
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.pingers != 0 || len(r.pinger.asked) != 0 {
		t.Errorf("%d pingers opened, %d echoes", r.pingers, len(r.pinger.asked))
	}
	without := r.ipmaze.bodies()

	r = newRig(t)
	r.debug()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.pingers != 2 || len(r.pinger.asked) != 3 {
		t.Errorf("DEBUG: %d pingers opened, %d echoes", r.pingers, len(r.pinger.asked))
	}
	if got := r.ipmaze.bodies(); !slices.Equal(got, without) {
		t.Errorf("DEBUG sends %v, not %v", got, without)
	}
}

func TestCyclePingFails(t *testing.T) {
	for name, fail := range map[string]func(*rig){
		"to open": func(r *rig) {
			r.agent.openPinger = func(netip.Prefix) (pinger, error) { return nil, errors.New("not allowed") }
		},
		"to send": func(r *rig) { r.pinger.fail = errors.New("not allowed") },
	} {
		r := newRig(t)
		r.agent.c.networks = []netip.Prefix{first}
		fail(r)
		r.debug()
		if err := r.agent.cycle(context.Background()); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		r.closedOnce(t, name)
		if len(r.openedLinks) != 1 || name == "to send" && len(r.openedPingers) != 1 {
			t.Errorf("%s: %d links, %d pingers", name, len(r.openedLinks), len(r.openedPingers))
		}
		got := r.lines()
		if line(got, "level=WARN", "ping", "network=10.20.0.0/28", "not allowed") == "" ||
			line(got, "msg=found", "ip=10.20.0.9 ") == "" || line(got, "ping=") != "" || len(r.ipmaze.got()) != 1 {
			t.Errorf("%s:\n%s", name, strings.Join(got, "\n"))
		}
	}
}

func TestCycleOneNetworkFails(t *testing.T) {
	for name, fail := range map[string]func(*rig){
		"no socket": func(r *rig) {
			open := r.agent.openLink
			r.agent.openLink = func(n netip.Prefix) (link, error) {
				if n == first {
					return nil, socketError("ARP", errors.New("not allowed"))
				}
				return open(n)
			}
		},
		"a broken socket": func(r *rig) {
			open := r.agent.openLink
			r.agent.openLink = func(n netip.Prefix) (link, error) {
				l, err := open(n)
				if n == first {
					r.link.send = func(netip.Addr) error { return errors.New("not allowed") }
				}
				return l, err
			}
		},
	} {
		r := newRig(t)
		r.debug()
		fail(r)
		err := r.agent.cycle(context.Background())
		if err == nil || !strings.Contains(err.Error(), first.String()) || strings.Contains(err.Error(), second.String()) {
			t.Errorf("%s: %v", name, err)
		}
		r.closedOnce(t, name)
		// The broken socket was opened too.
		want := map[string]int{"no socket": 1, "a broken socket": 2}[name]
		if len(r.openedLinks) != want || len(r.openedPingers) != 1 {
			t.Errorf("%s: %d links, %d pingers", name, len(r.openedLinks), len(r.openedPingers))
		}
		if r.routed != 0 {
			t.Errorf("%s: scanned by ping instead", name)
		}
		got := r.lines()
		if line(got, "level=ERROR", "network=10.20.0.0/28", "not allowed") == "" ||
			line(got, `msg="scan done"`, "network=10.20.1.0/28") == "" ||
			line(got, `msg="scan done"`, "network=10.20.0.0/28") != "" {
			t.Errorf("%s:\n%s", name, strings.Join(got, "\n"))
		}
	}
}

func TestCycleCancelled(t *testing.T) {
	for name, stop := range map[string]func(*rig, context.CancelFunc){
		"before": func(_ *rig, cancel context.CancelFunc) { cancel() },
		"during the sweep": func(r *rig, cancel context.CancelFunc) {
			open := r.agent.openLink
			r.agent.openLink = func(n netip.Prefix) (link, error) {
				l, err := open(n)
				r.link.send = func(netip.Addr) error { cancel(); return nil }
				return l, err
			}
		},
		"during the ping": func(r *rig, cancel context.CancelFunc) {
			r.debug()
			r.agent.openPinger = func(netip.Prefix) (pinger, error) {
				cancel()
				return r.pinger, nil
			}
		},
		"during a routed ping": func(r *rig, cancel context.CancelFunc) {
			r.behindRouter()
			r.pinger.answer = func(netip.Addr, uint16, int) []pingReply { cancel(); return nil }
		},
		"during the TCP": func(r *rig, cancel context.CancelFunc) {
			r.behindRouter()
			r.agent.c.tcpPorts = []uint16{443, 80}
			r.tcp.fail = func(netip.AddrPort) error { cancel(); return nil }
		},
		"during the names": func(r *rig, cancel context.CancelFunc) {
			r.agent.rep.dns = &namer{resolve: func(context.Context, string) ([]string, error) { cancel(); return nil, nil },
				each: time.Second, all: time.Second}
		},
		"during the report": func(r *rig, cancel context.CancelFunc) {
			r.ipmaze.reply = func(string) (int, string) { cancel(); time.Sleep(short); return 204, "" }
		},
	} {
		r := newRig(t)
		ctx, cancel := context.WithCancel(context.Background())
		stop(r, cancel)
		if err := r.agent.cycle(ctx); !errors.Is(err, context.Canceled) {
			t.Errorf("%s: %v", name, err)
		}
		cancel()
		if got := r.ipmaze.bodies(); name != "during the report" && len(got) != 0 {
			t.Errorf("%s: sent %v", name, got)
		}
		if got := r.lines(); len(got) != 0 {
			t.Errorf("%s: logged %q", name, got)
		}
		r.closedOnce(t, name)
		if name == "during a routed ping" && len(r.openedPingers) != 1 {
			t.Errorf("%s: %d pingers opened", name, len(r.openedPingers))
		}
		if len(r.links)+r.routed > 1 {
			t.Errorf("%s: went on to %v", name, r.links)
		}
	}
}

func TestParseLogLevel(t *testing.T) {
	for s, want := range map[string]slog.Level{
		"": slog.LevelInfo, "debug": slog.LevelDebug, " WARN ": slog.LevelWarn,
		"warning": slog.LevelWarn, "Error": slog.LevelError, "loud": slog.LevelInfo,
	} {
		if got := parseLogLevel(s); got != want {
			t.Errorf("%q: %v, want %v", s, got, want)
		}
	}
}

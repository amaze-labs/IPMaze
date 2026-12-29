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

// twoNetworks is the small site, its networks cut to a /28, and a second one.
func twoNetworks() answers {
	a := small()
	a["/api/networks"] = []obj{
		network("net-a", first.String(), "site", testSite),
		network("net-b", second.String(), "site", testSite),
	}
	a["/api/networks/net-a/addresses"] = []obj{
		{"ip": "10.20.0.2", "kind": "appliance", "appliance_id": "a1", "hostname": "sw-core"},
		{"ip": "10.20.0.10", "kind": "host", "host_id": "h1", "hostname": "nas-01"},
	}
	a["/api/networks/net-b/addresses"] = []obj{}
	return a
}

type rig struct {
	agent   *agent
	lines   func() []string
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

// newRig is an agent over fakes: on the first network the appliance, the host
// and a stranger at .9 answer.
func newRig(t *testing.T, a answers) *rig {
	t.Helper()
	log, lines := buffered()
	r := &rig{lines: lines, pinger: &fakePinger{silent: ip(9), ch: make(chan pingReply, 100)}, tcp: &fakeTCP{}}
	there := map[netip.Addr]mac{ip(2): hw(0x02), ip(10): hw(0x10), ip(9): hw(0x09)}
	r.agent = &agent{
		c:       config{networks: []netip.Prefix{first, second}, rate: fast, ping: true},
		api:     serve(t, a),
		rep:     &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)},
		wait:    short,
		connect: r.tcp.connect,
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

// behindRouter takes the first network away from this machine. The appliance
// at .2 and a stranger at .9 answer there, nas-01 doesn't.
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
	r := newRig(t, twoNetworks())
	r.agent.c.networks = []netip.Prefix{first}
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := r.lines()
	// The appliance, the host, this machine (nobody recorded it) and .9.
	if line(got, `msg="scan done"`, "network=10.20.0.0/28 method=arp answered=4 match=2 differences=2") == "" {
		t.Errorf("no summary in\n%s", strings.Join(got, "\n"))
	}
	if l := line(got, `msg="not recorded"`, "ip=10.20.0.9 "); !strings.HasSuffix(l, "ping=no") {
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
	r := newRig(t, twoNetworks())
	r.behindRouter()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.closedOnce(t, "routed")
	if r.routed != 1 || r.pingers != 1 || !slices.Equal(r.links, []netip.Prefix{second}) {
		t.Errorf("%d routed pingers, %d local, links on %v", r.routed, r.pingers, r.links)
	}
	// The pool .100 to .199 is not in the /28.
	want := []string{
		`level=INFO msg="scan done" network=10.20.0.0/28 method=ping answered=2 match=1 leases=0 differences=1 silent=1`,
		`level=WARN msg="not recorded" network=10.20.0.0/28 ip=10.20.0.9 pool=outside`,
		`level=INFO msg="did not answer" network=10.20.0.0/28 ip=10.20.0.10 device=nas-01`,
		`level=INFO msg="scan done" network=10.20.1.0/28 method=arp answered=0 match=0 differences=0 silent=0`,
	}
	if got := r.lines(); !slices.Equal(got, want) {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	// Every address, then again the 12 silent ones. The second network's sweep
	// found nobody to ping.
	if len(r.pinger.asked) != 14+12 {
		t.Errorf("%d echoes, want 26", len(r.pinger.asked))
	}
}

// What ignores the ping may accept a connection, and then it is there like the
// others.
func TestCycleTCP(t *testing.T) {
	a := twoNetworks()
	a["/api/networks/net-a/addresses"] = append(a["/api/networks/net-a/addresses"].([]obj),
		obj{"ip": "10.20.0.3", "kind": "reservation", "label": "printer"},
		obj{"ip": "10.20.0.4", "kind": "vip", "vip_id": "v1", "hostname": "vip-web"})
	r := newRig(t, a)
	log, lines := bufferedFrom(slog.LevelDebug)
	r.agent.rep.log = log
	r.agent.c.tcpPorts = []uint16{443, 22}
	r.behindRouter()
	r.tcp.open = map[netip.Addr]uint16{ip(3): 443, ip(10): 443, ip(11): 22}
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := []string{
		`level=INFO msg="scan done" network=10.20.0.0/28 method=ping answered=5 match=2 leases=0 differences=3 silent=1`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.2 device=sw-core`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.3 owner=printer port=443`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.9`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.10 device=nas-01 port=443`,
		`level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.11 port=22`,
		`level=WARN msg="reserved but in use" network=10.20.0.0/28 ip=10.20.0.3 owner=printer port=443`,
		`level=INFO msg="did not answer" network=10.20.0.0/28 ip=10.20.0.4 device=vip-web`,
		`level=WARN msg="not recorded" network=10.20.0.0/28 ip=10.20.0.9 pool=outside`,
		`level=WARN msg="not recorded" network=10.20.0.0/28 ip=10.20.0.11 pool=outside port=22`,
	}
	// The second network is this machine's own: ARP finds everybody there.
	if got := lines(); len(got) != len(want)+1 || !slices.Equal(got[:len(want)], want) {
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

// The ping's report is still worth writing.
func TestCycleTCPFails(t *testing.T) {
	r := newRig(t, twoNetworks())
	r.agent.c.networks = []netip.Prefix{first}
	r.agent.c.tcpPorts = []uint16{443, 80}
	r.behindRouter()
	r.tcp.fail = func(netip.AddrPort) error { return syscall.EMFILE }
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := []string{
		`level=WARN msg="tcp failed" network=10.20.0.0/28 error="no connection could be started: too many open files"`,
		`level=INFO msg="scan done" network=10.20.0.0/28 method=ping answered=2 match=1 leases=0 differences=1 silent=1`,
	}
	if got := r.lines(); len(got) != 4 || !slices.Equal(got[:2], want) {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	if len(r.tcp.asked) != 12 {
		t.Errorf("%d connections, want one pass", len(r.tcp.asked))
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
	} {
		r := newRig(t, twoNetworks())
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
	r := newRig(t, twoNetworks())
	if got := gaps(r); len(got) != 2 || slices.Min(got) < 39*time.Millisecond {
		t.Errorf("local, 50 a second: %v, want 40 ms at least", got)
	}
	r = newRig(t, twoNetworks())
	r.behindRouter()
	// Any one of them this short is enough: a slow machine only makes them longer.
	if got := gaps(r); len(got) != 25 || slices.Min(got) < 19*time.Millisecond || slices.Min(got) >= 39*time.Millisecond {
		t.Errorf("behind a router, 50 a second: %v, want 20 ms", got)
	}
}

// systemd-networkd, say, takes the address away with the link: a pulled cable
// must not turn into a scan by ping.
func TestCycleAddressLost(t *testing.T) {
	r := newRig(t, twoNetworks())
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
	r = newRig(t, twoNetworks())
	r.behindRouter()
	for range 2 {
		if got, err := cycle(); err != nil || line(got, "network=10.20.0.0/28", "method=ping") == "" {
			t.Errorf("behind a router: %v, %q", err, got)
		}
	}
}

// The cable goes during the first sweep: the machine was on the network.
func TestCycleAddressLostInTheFirstSweep(t *testing.T) {
	r := newRig(t, twoNetworks())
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
		r := newRig(t, twoNetworks())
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
	r := newRig(t, twoNetworks())
	r.agent.c.networks = []netip.Prefix{first}
	r.pinger.silent = netip.Addr{}
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := r.lines(); line(got, "ip=10.20.0.9 ", "ping=yes") == "" {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
}

func TestCycleWithoutPing(t *testing.T) {
	r := newRig(t, twoNetworks())
	r.agent.c.ping = false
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

func TestCyclePingFails(t *testing.T) {
	for name, fail := range map[string]func(*rig){
		"to open": func(r *rig) {
			r.agent.openPinger = func(netip.Prefix) (pinger, error) { return nil, errors.New("not allowed") }
		},
		"to send": func(r *rig) { r.pinger.fail = errors.New("not allowed") },
	} {
		r := newRig(t, twoNetworks())
		r.agent.c.networks = []netip.Prefix{first}
		fail(r)
		if err := r.agent.cycle(context.Background()); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		r.closedOnce(t, name)
		if len(r.openedLinks) != 1 || name == "to send" && len(r.openedPingers) != 1 {
			t.Errorf("%s: %d links, %d pingers", name, len(r.openedLinks), len(r.openedPingers))
		}
		got := r.lines()
		if line(got, "level=WARN", "ping", "network=10.20.0.0/28", "not allowed") == "" ||
			line(got, `msg="not recorded"`, "ip=10.20.0.9 ") == "" || line(got, "ping=") != "" {
			t.Errorf("%s:\n%s", name, strings.Join(got, "\n"))
		}
	}
}

func TestCycleIPMazeFails(t *testing.T) {
	a := twoNetworks()
	delete(a, "/api/hosts/overview")
	r := newRig(t, a)
	if err := r.agent.cycle(context.Background()); err == nil {
		t.Fatal("no error")
	}
	if len(r.links) != 0 || r.pingers != 0 {
		t.Errorf("probed: %v, %d pingers", r.links, r.pingers)
	}
	if got := r.lines(); len(got) != 1 || line(got, "level=WARN", `msg="cycle skipped"`, "404") == "" {
		t.Errorf("got %q", got)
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
		r := newRig(t, twoNetworks())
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

func TestCycleNetworkNotRecorded(t *testing.T) {
	a := twoNetworks()
	a["/api/networks"] = []obj{network("net-b", second.String(), "site", testSite)}
	r := newRig(t, a)
	err := r.agent.cycle(context.Background())
	if err == nil || !strings.Contains(err.Error(), first.String()) {
		t.Errorf("got %v", err)
	}
	if !slices.Equal(r.links, []netip.Prefix{second}) {
		t.Errorf("scanned %v", r.links)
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
	} {
		r := newRig(t, twoNetworks())
		ctx, cancel := context.WithCancel(context.Background())
		stop(r, cancel)
		if err := r.agent.cycle(ctx); !errors.Is(err, context.Canceled) {
			t.Errorf("%s: %v", name, err)
		}
		cancel()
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

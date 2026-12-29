package main

import (
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"slices"
	"strings"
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
	openedPingers []*countedPinger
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
	r := &rig{lines: lines, pinger: &fakePinger{silent: ip(9), ch: make(chan netip.Addr, 100)}}
	there := map[netip.Addr]mac{ip(2): hw(0x02), ip(10): hw(0x10), ip(9): hw(0x09)}
	r.agent = &agent{
		c:    config{networks: []netip.Prefix{first, second}, rate: fast, ping: true},
		api:  serve(t, a),
		rep:  &reporter{log: log, now: time.Now, forget: forgetAfter(time.Hour)},
		wait: short,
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
	}
	return r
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
	if line(got, `msg="scan done"`, "network=10.20.0.0/28", "answered=4 match=2 differences=2") == "" {
		t.Errorf("no summary in\n%s", strings.Join(got, "\n"))
	}
	if l := line(got, `msg="not recorded"`, "ip=10.20.0.9 "); !strings.HasSuffix(l, "ping=no") {
		t.Errorf("the silent to ping: %q", l)
	}
	// This machine's own address is not pinged.
	if l := line(got, "ip=10.20.0.5 "); l == "" || strings.Contains(l, "ping=") {
		t.Errorf("this machine: %q", l)
	}
	if len(r.pinger.seqs) != 3 {
		t.Errorf("%d echoes, want 3", len(r.pinger.seqs))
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
		"no interface": func(r *rig) {
			open := r.agent.openLink
			r.agent.openLink = func(n netip.Prefix) (link, error) {
				if n == first {
					return nil, errors.New("no interface of this machine")
				}
				return open(n)
			}
		},
		"a broken socket": func(r *rig) {
			open := r.agent.openLink
			r.agent.openLink = func(n netip.Prefix) (link, error) {
				l, err := open(n)
				if n == first {
					r.link.send = func(netip.Addr) error { return errors.New("no interface of this machine") }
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
		want := map[string]int{"no interface": 1, "a broken socket": 2}[name]
		if len(r.openedLinks) != want || len(r.openedPingers) != 1 {
			t.Errorf("%s: %d links, %d pingers", name, len(r.openedLinks), len(r.openedPingers))
		}
		got := r.lines()
		if line(got, "level=ERROR", "network=10.20.0.0/28", "no interface of this machine") == "" ||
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
		if len(r.links) > 1 {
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

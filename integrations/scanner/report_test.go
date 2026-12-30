package main

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"slices"
	"strings"
	"syscall"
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

var maker = vendors{{0x00, 0x00, 0x5E}: "Example Devices, Inc."}

// named gives the rig a DNS that knows .9, and the makers of the cards.
func (r *rig) named() *fakeDNS {
	dns := &fakeDNS{names: map[string][]string{"10.20.0.9": {"printer-02.lan."}}}
	r.agent.rep.dns, r.agent.rep.vendors = dns.namer(), maker
	return dns
}

func TestInterval(t *testing.T) {
	for _, c := range []struct {
		interval time.Duration
		runOnce  bool
		want     string
	}{
		{time.Hour, false, `"method":"arp","interval_seconds":3600,"answers"`},
		{time.Minute, false, `"method":"arp","interval_seconds":60,"answers"`},
		// Started by cron, say: the scanner doesn't know when the next one is.
		{time.Hour, true, `"method":"arp","answers"`},
	} {
		r := newRig(t)
		r.agent.c.networks = []netip.Prefix{first}
		r.agent.c.interval, r.agent.c.runOnce = c.interval, c.runOnce
		if err := r.agent.cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
		if got := r.ipmaze.bodies(); len(got) != 1 || !strings.Contains(got[0], c.want) {
			t.Errorf("every %s, once %v: %v", c.interval, c.runOnce, got)
		}
	}
}

func TestReportBody(t *testing.T) {
	// .12 and .14 are in the first network, the last exclusion isn't.
	exclude := prefixes("10.20.0.12/32", "10.20.0.14/31", "10.20.1.200/32", "10.20.0.12/32")
	mac := func(n string) string {
		return `"macs":[{"mac":"00:00:5E:00:53:` + n + `","vendor":"Example Devices, Inc."}]`
	}

	r := newRig(t)
	r.agent.c.networks, r.agent.c.exclude = []netip.Prefix{first}, exclude
	dns := r.named()
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := `{"subnet":"10.20.0.0/28","method":"arp","interval_seconds":3600,` +
		`"excluded":["10.20.0.12/32","10.20.0.14/31"],"answers":[` +
		`{"ip":"10.20.0.2",` + mac("02") + `},` +
		`{"ip":"10.20.0.5",` + mac("05") + `},` +
		`{"ip":"10.20.0.9",` + mac("09") + `,"name":"printer-02.lan"},` +
		`{"ip":"10.20.0.10",` + mac("10") + `}]}`
	if got := r.ipmaze.bodies(); len(got) != 1 || got[0] != want {
		t.Errorf("got  %v\nwant %s", got, want)
	}
	// A name is asked for every address that answered.
	slices.Sort(dns.asked)
	if want := []string{"10.20.0.10", "10.20.0.2", "10.20.0.5", "10.20.0.9"}; !slices.Equal(dns.asked, want) {
		t.Errorf("asked %v", dns.asked)
	}

	r = newRig(t)
	r.agent.c.networks, r.agent.c.tcpPorts = []netip.Prefix{first}, []uint16{443}
	r.behindRouter()
	r.named()
	r.tcp.open = map[netip.Addr]uint16{ip(11): 443}
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	want = `{"subnet":"10.20.0.0/28","method":"ping","interval_seconds":3600,"answers":[` +
		`{"ip":"10.20.0.2"},{"ip":"10.20.0.9","name":"printer-02.lan"},{"ip":"10.20.0.11","port":443}]}`
	if got := r.ipmaze.bodies(); len(got) != 1 || got[0] != want {
		t.Errorf("got  %v\nwant %s", got, want)
	}
}

// A card with no known maker has none, and nor has a MAC made up by software.
func TestNoVendor(t *testing.T) {
	r := &reporter{vendors: maker}
	got := r.answers(context.Background(), map[netip.Addr]sighting{
		ip(9): {macs: []mac{{0xDC, 0xBA, 0x98, 0, 0, 1}, {0x02, 0x00, 0x5E, 0, 0, 1}}},
	})
	want := []scanMAC{{MAC: "02:00:5E:00:00:01"}, {MAC: "DC:BA:98:00:00:01"}}
	if len(got) != 1 || !slices.Equal(got[0].MACs, want) {
		t.Errorf("got %+v", got)
	}
}

func TestMoreThanEightMACs(t *testing.T) {
	var macs []mac
	for n := 16; n > 0; n-- {
		macs = append(macs, hw(n))
	}
	got := (&reporter{}).answers(context.Background(), map[netip.Addr]sighting{ip(9): {macs: macs}})
	var sent []string
	for _, m := range got[0].MACs {
		sent = append(sent, m.MAC[len(m.MAC)-2:])
	}
	if want := []string{"01", "02", "03", "04", "05", "06", "07", "08"}; !slices.Equal(sent, want) {
		t.Errorf("sent %v", sent)
	}
}

// What couldn't be scanned isn't reported: IPMaze keeps the scan before.
func TestAFailedScanIsNotReported(t *testing.T) {
	r := newRig(t)
	open := r.agent.openLink
	r.agent.openLink = func(n netip.Prefix) (link, error) {
		l, err := open(n)
		if n == first {
			r.link.send = func(netip.Addr) error { return syscall.ENETDOWN }
		}
		return l, err
	}
	if err := r.agent.cycle(context.Background()); err == nil {
		t.Error("no error")
	}
	if got := r.ipmaze.bodies(); len(got) != 1 || !strings.Contains(got[0], second.String()) {
		t.Errorf("got %v", got)
	}
}

// A cable pulled during the sweep: the sends go on succeeding, and only this
// machine would be in the scan.
func TestALostLinkIsNotReported(t *testing.T) {
	r := newRig(t)
	r.debug()
	open := r.agent.openLink
	r.agent.openLink = func(n netip.Prefix) (link, error) {
		l, err := open(n)
		if n == first {
			r.link.gone = addressError{errors.New("interface eth0 has no link")}
		}
		return l, err
	}
	err := r.agent.cycle(context.Background())
	if err == nil || !hasAddress(err) || !strings.Contains(err.Error(), "lost during the scan: interface eth0 has no link") {
		t.Errorf("got %v", err)
	}
	r.closedOnce(t, "lost")
	if got := r.ipmaze.bodies(); len(got) != 1 || !strings.Contains(got[0], second.String()) {
		t.Errorf("sent %v", got)
	}
	if r.pingers != 1 || r.routed != 0 { // only the second network was pinged
		t.Errorf("%d pingers, %d behind a router", r.pingers, r.routed)
	}
}

func TestAnEmptyScanIsReported(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{second}
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := `{"subnet":"10.20.1.0/28","method":"arp","interval_seconds":3600,"answers":[]}`
	if got := r.ipmaze.bodies(); len(got) != 1 || got[0] != want {
		t.Errorf("got %v", got)
	}
}

func TestLogLines(t *testing.T) {
	done := `level=INFO msg="scan done" network=10.20.0.0/28 method=arp answered=4`
	const at, m = `level=DEBUG msg=found network=10.20.0.0/28 ip=10.20.0.`, ` mac=00:00:5E:00:53:`
	const vendor = ` vendor="Example Devices, Inc."`
	found := []string{
		at + "2" + m + "02" + vendor + " ping=yes",
		at + "5" + m + "05" + vendor,
		at + "9" + m + "09" + vendor + " name=printer-02.lan ping=no",
		at + "10" + m + "10" + vendor + " ping=yes",
	}
	for level, want := range map[slog.Level][]string{
		slog.LevelInfo: {done}, slog.LevelDebug: append([]string{done}, found...), slog.LevelWarn: nil,
	} {
		r := newRig(t)
		r.agent.c.networks = []netip.Prefix{first}
		r.named()
		log, lines := bufferedFrom(level)
		r.agent.rep.log = log
		// The same at every scan.
		for range 2 {
			if err := r.agent.cycle(context.Background()); err != nil {
				t.Fatal(err)
			}
			if got := lines(); !slices.Equal(got, want) {
				t.Errorf("%s: got\n%s", level, strings.Join(got, "\n"))
			}
		}
	}
}

// A name comes from whoever is on the network.
func TestLogKeepsADNSNameOnOneLine(t *testing.T) {
	r := newRig(t)
	r.agent.c.networks = []netip.Prefix{first}
	r.named().names["10.20.0.9"] = []string{"x\nlevel=ERROR msg=forged"}
	log, lines := bufferedFrom(slog.LevelDebug)
	r.agent.rep.log = log
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := lines(); len(got) != 5 || line(got, `name="x\nlevel=ERROR msg=forged"`) == "" {
		t.Errorf("got %q", got)
	}
}

package main

import (
	"bytes"
	"cmp"
	"log/slog"
	"maps"
	"net/netip"
	"slices"
	"strings"
)

// sighting is what answered at one address.
type sighting struct {
	macs []mac // distinct, in the order they came
	ping *bool // nil = not asked
}

// finding is one difference between the network and IPMaze.
type finding struct {
	kind     string // the spec's words: "address changed", "did not answer", …
	level    slog.Level
	ip       netip.Addr
	macs     []mac // sorted: the same answers in another order are the same finding
	ping     *bool
	device   string       // who the MAC or the silent address is recorded on
	owner    string       // who the address is recorded on, when somebody else
	recorded []netip.Addr // where an "address changed" device should be, sorted
	pool     string       // inside, outside, unknown; "" = doesn't apply
	hint     string
	vendor   string // these two are only put on a line about to be written
	name     string
	port     uint16 // found by TCP, on this port; 0 = by ARP or ping
	count    int    // addresses, for the two findings about many
}

// The findings the report treats differently. The first three are no difference
// with what is recorded.
const (
	didNotAnswer    = "did not answer"
	nothingAnswered = "nothing answered"
	foundThere      = "found"
	ipConflict      = "IP conflict"
)

// How a network is scanned: by ARP, which only works on it, or by ping, with TCP
// for what ignores it.
const (
	methodARP  = "arp"
	methodPing = "ping"
)

type result struct {
	method            string
	answered, matched int
	leases            int       // by ping only: unrecorded addresses inside the DHCP pool
	findings          []finding // by address
	found             []finding // everything that answered, by address
}

// byTCP says on which port each address found by TCP accepted.
func (r *result) byTCP(ports map[netip.Addr]uint16) {
	for _, list := range [][]finding{r.findings, r.found} {
		for i, f := range list {
			list[i].port = ports[f.ip]
		}
	}
}

// sighted adds an address that answered to what was found.
func (r *result) sighted(f finding) {
	f.kind, f.level = foundThere, slog.LevelDebug
	r.found = append(r.found, f)
}

// proxyAddresses is how many unrecorded addresses one MAC answers on before it
// is taken for a router doing proxy ARP.
const proxyAddresses = 10

// compare says how what answered differs from what is recorded. The rows are
// those of the spec's table: the first that applies wins.
func compare(inv inventory, targets []netip.Addr, seen map[netip.Addr]sighting) result {
	c := comparison{inv: inv, macs: map[netip.Addr][]mac{}, holders: map[mac][]*device{}}
	for _, d := range inv.devices {
		for m := range d.macs {
			c.holders[m] = append(c.holders[m], d)
		}
	}
	for _, a := range targets {
		c.macs[a] = slices.SortedFunc(slices.Values(seen[a].macs), compareMACs)
	}

	r := result{method: methodARP, findings: c.dropProxies()}
	moved := map[netip.Addr]bool{} // already in an "address changed"
	for _, a := range targets {
		if len(c.macs[a]) == 0 {
			continue
		}
		r.answered++
		f := c.judge(a)
		here := finding{ip: a, macs: c.macs[a], ping: seen[a].ping}
		if f != nil {
			here.device, here.owner = f.device, f.owner
		} else if o, taken := inv.owners[a]; taken {
			here.device = o.name
		} else {
			here.device = names(c.holdersOfAll(c.macs[a]))
		}
		r.sighted(here)
		if f == nil {
			r.matched++
			continue
		}
		f.ip, f.macs, f.ping = a, c.macs[a], seen[a].ping
		r.findings = append(r.findings, *f)
		for _, old := range f.recorded {
			moved[old] = true
		}
	}
	for _, a := range targets {
		if len(c.macs[a]) > 0 || moved[a] {
			continue
		}
		r.findings = append(r.findings, silent(inv, a)...)
	}
	slices.SortFunc(r.findings, func(a, b finding) int {
		return cmp.Or(a.ip.Compare(b.ip), strings.Compare(a.kind, b.kind), slices.CompareFunc(a.macs, b.macs, compareMACs))
	})
	return r
}

// Something is taken to answer in everybody's place when this much of the
// addresses asked answers (all of a small network, but a reply or two may be
// lost on a larger one) and at least so many of them are nobody's.
const (
	answeringPercent   = 95
	answeringAddresses = 10
)

// compareRouted is compare for a network behind a router, where no MAC is seen:
// it only says which addresses answer, a ping or a TCP connection. Its rows are
// those of the spec's second table.
func compareRouted(inv inventory, targets []netip.Addr, answered map[netip.Addr]bool) result {
	r := result{method: methodPing}
	var unrecorded, quiet []finding
	for _, a := range targets {
		if !answered[a] {
			quiet = append(quiet, silent(inv, a)...)
			continue
		}
		r.answered++
		o, taken := inv.owners[a]
		pool := inv.pool(a)
		here := finding{ip: a}
		switch {
		case o.kind == "reservation":
			r.findings = append(r.findings, finding{kind: "reserved but in use", level: slog.LevelWarn, ip: a, owner: o.name})
			here.owner = o.name
		case taken:
			r.matched++
			here.device = o.name
		case pool == "inside":
			// Maybe a recorded DHCP device: with no MAC nothing tells.
			r.leases++
			here.pool = pool
		default:
			level := slog.LevelWarn
			if pool == "unknown" {
				level = slog.LevelInfo // it may be a lease as well
			}
			unrecorded = append(unrecorded, finding{kind: "not recorded", level: level, ip: a, pool: pool})
		}
		r.sighted(here)
	}
	switch {
	case len(targets) == 0:
	case r.answered == 0, r.answered == 1 && answered[inv.gateway] && len(quiet) > 0:
		// A firewall or a missing route, more likely than everybody away. A
		// router answers for itself even when it drops what it forwards.
		quiet = []finding{{kind: nothingAnswered, level: slog.LevelWarn}}
	case r.answered*100 >= len(targets)*answeringPercent && len(unrecorded)+r.leases >= answeringAddresses:
		// A firewall or a VPN answering for all, more likely than a full
		// network: the scan says nothing about any single address.
		r.findings = []finding{{kind: "every address answered", level: slog.LevelWarn, count: r.answered}}
		return r
	}
	r.findings = slices.Concat(r.findings, unrecorded, quiet)
	slices.SortFunc(r.findings, func(a, b finding) int { return a.ip.Compare(b.ip) })
	return r
}

// silent is the finding of an address that was asked and didn't answer, none
// where no device is recorded.
func silent(inv inventory, a netip.Addr) []finding {
	switch o := inv.owners[a]; o.kind {
	case "host", "appliance", "vip":
		return []finding{{kind: didNotAnswer, level: slog.LevelInfo, ip: a, device: o.name}}
	}
	return nil
}

type comparison struct {
	inv     inventory
	macs    map[netip.Addr][]mac // by probed address, empty = silent
	holders map[mac][]*device    // the devices a MAC is recorded on
}

// dropProxies is row 1. A router answering for others says nothing about who
// is at an address, so its MAC only stays where the router itself may be: on
// its own device's addresses, on a VIP, and on the gateway, where a router with
// no MAC recorded, or an old one, is still found.
func (c comparison) dropProxies() []finding {
	unrecorded := map[mac][]netip.Addr{}
	for a, macs := range c.macs {
		if _, ok := c.inv.owners[a]; ok {
			continue
		}
		for _, m := range macs {
			unrecorded[m] = append(unrecorded[m], a)
		}
	}
	maps.DeleteFunc(unrecorded, func(_ mac, addrs []netip.Addr) bool { return len(addrs) < proxyAddresses })

	var out []finding
	for m, addrs := range unrecorded {
		out = append(out, finding{
			kind: "one MAC on many addresses", level: slog.LevelWarn,
			ip: slices.MinFunc(addrs, netip.Addr.Compare), macs: []mac{m},
			device: names(c.holders[m]), count: len(addrs),
		})
	}
	for a, macs := range c.macs {
		o := c.inv.owners[a]
		if o.kind == "vip" || a == c.inv.gateway {
			continue
		}
		d := c.inv.devices[o.deviceID]
		c.macs[a] = slices.DeleteFunc(macs, func(m mac) bool {
			_, proxy := unrecorded[m]
			return proxy && (d == nil || !d.macs[m])
		})
	}
	return out
}

// judge is rows 2 to 15 for an address that answered; nil is a match.
func (c comparison) judge(a netip.Addr) *finding {
	macs := c.macs[a]
	o, taken := c.inv.owners[a]
	if o.kind == "vip" || o.kind == "hidden" {
		return nil
	}
	who := c.holdersOfAll(macs)
	if len(who) == 0 && len(macs) > 1 {
		return newFinding(ipConflict, slog.LevelWarn, c.holdersOfAny(macs), o)
	}
	switch {
	case o.kind == "reservation":
		return newFinding("reserved but in use", slog.LevelWarn, who, o)
	case o.kind == "gateway":
		return nil
	case taken:
		return c.judgeRecorded(a, o, who)
	case len(who) > 0:
		return c.judgeDevice(who)
	}
	return c.judgeUnknown(a, macs[0])
}

// judgeRecorded: the address is a device's (rows 5 to 8).
func (c comparison) judgeRecorded(a netip.Addr, o owner, who []*device) *finding {
	d := c.inv.devices[o.deviceID]
	if slices.Contains(who, d) {
		return nil
	}
	// Not among its addresses: a public address record, with no place for a MAC.
	here, own := d.addrs[a]
	switch {
	case len(who) > 0 || here.mac != nil:
		return newFinding("different device", slog.LevelWarn, who, o)
	case here.macUnknowable || !own:
		return nil
	}
	return newFinding("MAC missing", slog.LevelInfo, nil, o)
}

// judgeDevice: nobody's address, the MAC of recorded devices (rows 10 to 13).
func (c comparison) judgeDevice(who []*device) *finding {
	if slices.ContainsFunc(who, func(d *device) bool { return d.dhcp }) {
		return nil
	}
	addrs := c.addresses(who[0])
	if len(who) > 1 || len(addrs) == 0 {
		return newFinding("address not recorded", slog.LevelInfo, who, owner{})
	}
	if c.answers(who[0], addrs) {
		return newFinding("additional address", slog.LevelInfo, who, owner{})
	}
	f := newFinding("address changed", slog.LevelWarn, who, owner{})
	f.recorded = addrs
	return f
}

// addresses are all those recorded as the device's on this network, sorted: its
// own, and the public address records, which only the owners have.
func (c comparison) addresses(d *device) []netip.Addr {
	out := slices.Collect(maps.Keys(d.addrs))
	for a, o := range c.inv.owners {
		if o.deviceID == d.id {
			out = append(out, a)
		}
	}
	slices.SortFunc(out, netip.Addr.Compare)
	return slices.Compact(out)
}

// answers: the device is at one of its recorded addresses, or at one that
// wasn't probed, where nothing says it isn't.
func (c comparison) answers(d *device, addrs []netip.Addr) bool {
	for _, a := range addrs {
		macs, probed := c.macs[a]
		if !probed || slices.ContainsFunc(macs, func(m mac) bool { return d.macs[m] }) {
			return true
		}
	}
	return false
}

// judgeUnknown: nobody's address, nobody's MAC (rows 14 and 15).
func (c comparison) judgeUnknown(a netip.Addr, m mac) *finding {
	f := newFinding("not recorded", slog.LevelWarn, nil, owner{})
	if m.local() {
		f = newFinding("not recorded, local MAC", slog.LevelInfo, nil, owner{})
		// What QEMU and Docker give; any other may be a phone's random one.
		if bytes.HasPrefix(m[:], []byte{0x52, 0x54, 0x00}) || bytes.HasPrefix(m[:], []byte{0x02, 0x42}) {
			f.hint = "virtual machine or container"
		}
	}
	f.pool = c.inv.pool(a)
	return f
}

// holdersOfAll are the devices every one of these MACs is recorded on: several
// MACs of one device are that device.
func (c comparison) holdersOfAll(macs []mac) []*device {
	var out []*device
	for _, d := range c.holders[macs[0]] {
		if !slices.ContainsFunc(macs, func(m mac) bool { return !d.macs[m] }) {
			out = append(out, d)
		}
	}
	return out
}

func (c comparison) holdersOfAny(macs []mac) []*device {
	var out []*device
	for _, m := range macs {
		for _, d := range c.holders[m] {
			if !slices.Contains(out, d) {
				out = append(out, d)
			}
		}
	}
	return out
}

// newFinding names who the MACs are recorded on, and the address's owner
// unless that is the one device already named.
func newFinding(kind string, level slog.Level, who []*device, o owner) *finding {
	f := &finding{kind: kind, level: level, device: names(who)}
	if len(who) != 1 || who[0].id != o.deviceID {
		f.owner = o.name
	}
	return f
}

// names is sorted, and says a name twice when two devices have it.
func names(who []*device) string {
	var out []string
	for _, d := range who {
		out = append(out, d.name)
	}
	slices.Sort(out)
	return strings.Join(out, ", ")
}

func compareMACs(a, b mac) int { return bytes.Compare(a[:], b[:]) }

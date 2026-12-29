package main

import (
	"fmt"
	"net/netip"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// ip and hw are 10.20.0.<n> and 00:00:5E:00:53:<n in hex>.
func ip(n int) netip.Addr { return netip.AddrFrom4([4]byte{10, 20, 0, byte(n)}) }
func hw(n int) mac        { return mac{0, 0, 0x5e, 0, 0x53, byte(n)} }

// book is an inventory being written, with the pool .100 to .199.
type book struct{ inventory }

func newBook() book {
	return book{inventory{
		network: scanned, dhcpStart: ip(100), dhcpEnd: ip(199),
		owners: map[netip.Addr]owner{}, devices: map[string]*device{},
	}}
}

// host records a host with these MACs and no address; its id is not its name.
func (b book) host(name string, macs ...mac) *device {
	d := newDevice("id-"+name, name)
	for _, m := range macs {
		d.macs[m] = true
	}
	b.devices[d.id] = d
	return d
}

// at gives a device an address with a MAC of its own there, or nil.
func (b book) at(d *device, a netip.Addr, r recorded) {
	d.addrs[a] = r
	b.owners[a] = owner{kind: "host", name: d.name, deviceID: d.id}
}

// public gives a device an address that is none of its interfaces'.
func (b book) public(d *device, a netip.Addr) {
	b.owners[a] = owner{kind: "host", name: d.name, deviceID: d.id}
}

func with(m mac) recorded { return recorded{mac: &m} }

func saw(macs ...mac) sighting { return sighting{macs: macs} }

// everyone is every usable address of the network.
func everyone() []netip.Addr { return config{}.targets(scanned) }

// text is a finding with everything in it but the ping.
func text(f finding) string {
	s := fmt.Sprintf("%s %s ip=%s", f.level, f.kind, f.ip)
	if len(f.macs) > 0 {
		s += fmt.Sprintf(" mac=%v", f.macs)
	}
	for _, x := range []struct{ name, value string }{
		{"device", f.device}, {"owner", f.owner}, {"pool", f.pool}, {"hint", f.hint},
	} {
		if x.value != "" {
			s += fmt.Sprintf(" %s=%q", x.name, x.value)
		}
	}
	if f.recorded != nil {
		s += fmt.Sprintf(" recorded=%v", f.recorded)
	}
	if f.count != 0 {
		s += fmt.Sprintf(" count=%d", f.count)
	}
	return s
}

// expect checks the whole result: how many answered, how many match, and every
// finding in its order.
func expect(t *testing.T, got result, answered, matched int, want ...string) {
	t.Helper()
	if got.answered != answered || got.matched != matched {
		t.Errorf("answered=%d matched=%d, want %d and %d", got.answered, got.matched, answered, matched)
	}
	var lines []string
	for _, f := range got.findings {
		lines = append(lines, text(f))
	}
	if !slices.Equal(lines, want) {
		t.Errorf("findings:\n  %s\nwant:\n  %s", strings.Join(lines, "\n  "), strings.Join(want, "\n  "))
	}
}

func TestRows(t *testing.T) {
	type answers = map[netip.Addr]sighting
	for _, tc := range []struct {
		name    string
		record  func(b book)
		seen    answers
		matched int
		want    []string
	}{
		{
			"2 a VIP, whatever the MAC",
			func(b book) { b.owners[ip(5)] = owner{kind: "vip", name: "vip-web"} },
			answers{ip(5): saw(hw(1), hw(2))}, 1, nil,
		},
		{
			"2 an owner hidden from the token",
			func(b book) { b.owners[ip(5)] = owner{kind: "hidden"} },
			answers{ip(5): saw(hw(1))}, 1, nil,
		},
		{
			"3 two MACs on a device's address",
			func(b book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))); b.host("pc-01", hw(9)) },
			answers{ip(10): saw(hw(10), hw(9))}, 0,
			[]string{`WARN IP conflict ip=10.20.0.10 mac=[00:00:5E:00:53:09 00:00:5E:00:53:0A] device="nas-01, pc-01" owner="nas-01"`},
		},
		{
			"3 one of the two MACs unknown",
			func(b book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))) },
			answers{ip(10): saw(hw(10), hw(9))}, 0,
			[]string{`WARN IP conflict ip=10.20.0.10 mac=[00:00:5E:00:53:09 00:00:5E:00:53:0A] device="nas-01"`},
		},
		{
			"3 two unknown MACs on nobody's address",
			func(b book) {},
			answers{ip(57): saw(hw(1), hw(2))}, 0,
			[]string{`WARN IP conflict ip=10.20.0.57 mac=[00:00:5E:00:53:01 00:00:5E:00:53:02]`},
		},
		{
			"3 two MACs on a reserved address",
			func(b book) { b.owners[ip(20)] = owner{kind: "reservation"} },
			answers{ip(20): saw(hw(1), hw(2))}, 0,
			[]string{`WARN IP conflict ip=10.20.0.20 mac=[00:00:5E:00:53:01 00:00:5E:00:53:02]`},
		},
		{
			"4 a reserved address, even by a device on DHCP",
			func(b book) {
				b.owners[ip(20)] = owner{kind: "reservation"}
				b.host("pc-01", hw(9)).dhcp = true
			},
			answers{ip(20): saw(hw(9))}, 0,
			[]string{`WARN reserved but in use ip=10.20.0.20 mac=[00:00:5E:00:53:09] device="pc-01"`},
		},
		{
			"5 one of the device's MACs, not the address's own",
			func(b book) { b.at(b.host("nas-01", hw(10), hw(11)), ip(10), with(hw(10))) },
			answers{ip(10): saw(hw(11))}, 1, nil,
		},
		{
			"6 another recorded device",
			func(b book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))); b.host("pc-01", hw(9)) },
			answers{ip(10): saw(hw(9))}, 0,
			[]string{`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:09] device="pc-01" owner="nas-01"`},
		},
		{
			"6 another recorded device, where no MAC is recorded",
			func(b book) { b.at(b.host("nas-01"), ip(10), recorded{}); b.host("pc-01", hw(9)) },
			answers{ip(10): saw(hw(9))}, 0,
			[]string{`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:09] device="pc-01" owner="nas-01"`},
		},
		{
			"6 a MAC of several devices names them all",
			func(b book) {
				b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
				b.host("pc-02", hw(9))
				b.host("pc-01", hw(9))
			},
			answers{ip(10): saw(hw(9))}, 0,
			[]string{`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:09] device="pc-01, pc-02" owner="nas-01"`},
		},
		{
			"6 two hosts with one name are two devices",
			func(b book) {
				b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
				b.devices["other"] = &device{id: "other", name: "nas-01", macs: map[mac]bool{hw(9): true}}
			},
			answers{ip(10): saw(hw(9))}, 0,
			[]string{`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:09] device="nas-01" owner="nas-01"`},
		},
		{
			"7 an unknown MAC where one is recorded",
			func(b book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))) },
			answers{ip(10): saw(hw(9))}, 0,
			[]string{`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:09] owner="nas-01"`},
		},
		{
			"8 an unknown MAC where none is recorded",
			// The other interface has one: that says nothing about this address.
			func(b book) { b.at(b.host("nas-01", hw(11)), ip(10), recorded{}) },
			answers{ip(10): saw(hw(9))}, 0,
			[]string{`INFO MAC missing ip=10.20.0.10 mac=[00:00:5E:00:53:09] owner="nas-01"`},
		},
		{
			"8 nowhere to record the MAC",
			func(b book) { b.at(b.host("gw-01", hw(1)), ip(1), recorded{macUnknowable: true}) },
			answers{ip(1): saw(hw(9))}, 1, nil,
		},
		{
			// A public address record: the interface has a MAC, the address no
			// place for one.
			"8 a device's address that is none of its interfaces'",
			func(b book) {
				d := b.host("nas-01", hw(10))
				b.at(d, ip(10), with(hw(10)))
				b.public(d, ip(30))
			},
			answers{ip(10): saw(hw(10)), ip(30): saw(hw(9))}, 2, nil,
		},
		{
			"6 another device on such an address",
			func(b book) {
				b.public(b.host("nas-01", hw(10)), ip(30))
				b.host("pc-01", hw(9))
			},
			answers{ip(30): saw(hw(9))}, 0,
			[]string{`WARN different device ip=10.20.0.30 mac=[00:00:5E:00:53:09] device="pc-01" owner="nas-01"`},
		},
		{
			"9 the gateway, on nobody",
			func(b book) { b.owners[ip(1)] = owner{kind: "gateway"} },
			answers{ip(1): saw(hw(1))}, 1, nil,
		},
		{
			"10 a device on DHCP, wherever it is",
			func(b book) {
				d := b.host("pc-01", hw(9))
				d.dhcp = true
				b.at(d, ip(10), with(hw(9)))
			},
			answers{ip(10): saw(hw(9)), ip(57): saw(hw(9)), ip(150): saw(hw(9))}, 3, nil,
		},
		{
			"11 the recorded address answers too",
			func(b book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))) },
			answers{ip(10): saw(hw(10)), ip(57): saw(hw(10))}, 1,
			[]string{`INFO additional address ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01"`},
		},
		{
			"11 the recorded address answers with another MAC of the device",
			func(b book) { b.at(b.host("nas-01", hw(10), hw(11)), ip(10), with(hw(10))) },
			answers{ip(10): saw(hw(11)), ip(57): saw(hw(10))}, 1,
			[]string{`INFO additional address ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01"`},
		},
		{
			"11 a public address record of the device answers",
			func(b book) {
				d := b.host("nas-01", hw(10))
				b.at(d, ip(10), with(hw(10)))
				b.public(d, ip(30))
			},
			answers{ip(30): saw(hw(10)), ip(57): saw(hw(10))}, 1,
			[]string{
				`INFO did not answer ip=10.20.0.10 device="nas-01"`,
				`INFO additional address ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01"`,
			},
		},
		{
			"11 its only address is such a record",
			func(b book) { b.public(b.host("nas-01", hw(10)), ip(30)) },
			answers{ip(30): saw(hw(10)), ip(57): saw(hw(10))}, 1,
			[]string{`INFO additional address ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01"`},
		},
		{
			"12 its only address is such a record, silent",
			func(b book) { b.public(b.host("nas-01", hw(10)), ip(30)) },
			answers{ip(57): saw(hw(10))}, 0,
			[]string{`WARN address changed ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01" recorded=[10.20.0.30]`},
		},
		{
			"12 the recorded addresses are silent",
			func(b book) {
				d := b.host("nas-01", hw(10))
				b.at(d, ip(15), with(hw(10)))
				b.at(d, ip(10), with(hw(10)))
			},
			answers{ip(57): saw(hw(10))}, 0,
			[]string{`WARN address changed ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01" recorded=[10.20.0.10 10.20.0.15]`},
		},
		{
			"12 the recorded address answers with somebody else's MAC",
			func(b book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))) },
			answers{ip(10): saw(hw(9)), ip(57): saw(hw(10))}, 0,
			[]string{
				`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:09] owner="nas-01"`,
				`WARN address changed ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01" recorded=[10.20.0.10]`,
			},
		},
		{
			"13 a device with no address here",
			func(b book) { b.host("pc-01", hw(9)) },
			answers{ip(57): saw(hw(9))}, 0,
			[]string{`INFO address not recorded ip=10.20.0.57 mac=[00:00:5E:00:53:09] device="pc-01"`},
		},
		{
			"14 an unknown local MAC",
			func(b book) {},
			answers{
				ip(57): saw(mac{0xda, 0, 0x5e, 0, 0x53, 1}),
				ip(58): saw(mac{0x52, 0x54, 0, 0, 0x53, 1}),
				ip(59): saw(mac{0x02, 0x42, 0x5e, 0, 0x53, 1}),
				ip(60): saw(mac{0x02, 0, 0x5e, 0, 0x53, 1}),
			}, 0,
			[]string{
				`INFO not recorded, local MAC ip=10.20.0.57 mac=[DA:00:5E:00:53:01] pool="outside"`,
				`INFO not recorded, local MAC ip=10.20.0.58 mac=[52:54:00:00:53:01] pool="outside" hint="virtual machine or container"`,
				`INFO not recorded, local MAC ip=10.20.0.59 mac=[02:42:5E:00:53:01] pool="outside" hint="virtual machine or container"`,
				`INFO not recorded, local MAC ip=10.20.0.60 mac=[02:00:5E:00:53:01] pool="outside"`,
			},
		},
		{
			"15 an unknown MAC",
			func(b book) {},
			answers{ip(57): saw(hw(0x57))}, 0,
			[]string{`WARN not recorded ip=10.20.0.57 mac=[00:00:5E:00:53:57] pool="outside"`},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newBook()
			tc.record(b)
			expect(t, compare(b.inventory, everyone(), tc.seen), len(tc.seen), tc.matched, tc.want...)
		})
	}
}

// on is one MAC answering on n addresses nobody has recorded, from .50.
func on(m mac, n int) map[netip.Addr]sighting {
	seen := map[netip.Addr]sighting{}
	for i := range n {
		seen[ip(50+i)] = saw(m)
	}
	return seen
}

func TestRow1ManyAddresses(t *testing.T) {
	const proxied = `WARN one MAC on many addresses ip=10.20.0.50 mac=[00:00:5E:00:53:01]`

	t.Run("nine are nine findings", func(t *testing.T) {
		got := compare(newBook().inventory, everyone(), on(hw(1), 9))
		if got.answered != 9 || got.matched != 0 || len(got.findings) != 9 {
			t.Fatalf("got %+v", got)
		}
		for _, f := range got.findings {
			if f.kind != "not recorded" {
				t.Errorf("got %s", text(f))
			}
		}
	})

	t.Run("ten are one", func(t *testing.T) {
		expect(t, compare(newBook().inventory, everyone(), on(hw(1), 10)), 0, 0, proxied+" count=10")
	})

	t.Run("a recorded router", func(t *testing.T) {
		b := newBook()
		b.at(b.host("gw-01", hw(1)), ip(1), with(hw(1)))
		seen := on(hw(1), 10)
		seen[ip(1)] = saw(hw(1))
		expect(t, compare(b.inventory, everyone(), seen), 1, 1, proxied+` device="gw-01" count=10`)
	})

	t.Run("recorded addresses don't count", func(t *testing.T) {
		b := newBook()
		b.owners[ip(50)] = owner{kind: "reservation"}
		got := compare(b.inventory, everyone(), on(hw(1), 10))
		if len(got.findings) != 10 || got.findings[0].kind != "reserved but in use" {
			t.Errorf("got %+v", got)
		}
	})

	t.Run("neither do the ones that weren't probed", func(t *testing.T) {
		targets := slices.DeleteFunc(everyone(), func(a netip.Addr) bool { return a == ip(50) })
		if got := compare(newBook().inventory, targets, on(hw(1), 10)); len(got.findings) != 9 || got.answered != 9 {
			t.Errorf("got %+v", got)
		}
	})

	t.Run("next to the MAC of the address's device", func(t *testing.T) {
		b := newBook()
		b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
		seen := on(hw(1), 10)
		seen[ip(10)] = saw(hw(1), hw(10))
		expect(t, compare(b.inventory, everyone(), seen), 1, 1, proxied+" count=10")
	})

	// A silent host behind the router is still silent.
	t.Run("alone on a recorded address and a reserved one", func(t *testing.T) {
		b := newBook()
		b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
		b.owners[ip(20)] = owner{kind: "reservation"}
		b.gateway = ip(1)
		seen := on(hw(1), 10)
		seen[ip(10)], seen[ip(20)] = saw(hw(1)), saw(hw(1))
		expect(t, compare(b.inventory, everyone(), seen), 0, 0,
			`INFO did not answer ip=10.20.0.10 device="nas-01"`, proxied+" count=10")
	})

	// The router itself is at the gateway, whatever is recorded of its MAC.
	for _, tc := range []struct {
		name     string
		record   func(b book)
		matched  int
		findings []string
	}{
		{"the gateway on nobody", func(b book) { b.owners[ip(1)] = owner{kind: "gateway"} }, 1, nil},
		{"a router with no MAC", func(b book) { b.at(b.host("gw-01"), ip(1), recorded{}) }, 0,
			[]string{`INFO MAC missing ip=10.20.0.1 mac=[00:00:5E:00:53:01] owner="gw-01"`}},
		{"a router with an old MAC", func(b book) { b.at(b.host("gw-01", hw(9)), ip(1), with(hw(9))) }, 0,
			[]string{`WARN different device ip=10.20.0.1 mac=[00:00:5E:00:53:01] owner="gw-01"`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newBook()
			b.gateway = ip(1)
			tc.record(b)
			seen := on(hw(1), 10)
			seen[ip(1)] = saw(hw(1))
			expect(t, compare(b.inventory, everyone(), seen), 1, tc.matched, append(tc.findings, proxied+" count=10")...)
		})
	}

	t.Run("next to the gateway's own MAC", func(t *testing.T) {
		b := newBook()
		b.gateway = ip(1)
		b.at(b.host("gw-01", hw(9)), ip(1), with(hw(9)))
		seen := on(hw(1), 10)
		seen[ip(1)] = saw(hw(9), hw(1))
		expect(t, compare(b.inventory, everyone(), seen), 1, 0,
			`WARN IP conflict ip=10.20.0.1 mac=[00:00:5E:00:53:01 00:00:5E:00:53:09] device="gw-01"`,
			proxied+" count=10")
	})

	t.Run("a VIP it holds", func(t *testing.T) {
		b := newBook()
		b.at(b.host("gw-01", hw(1)), ip(2), with(hw(1)))
		b.owners[ip(5)] = owner{kind: "vip", name: "vip-web"}
		seen := on(hw(1), 10)
		seen[ip(2)], seen[ip(5)] = saw(hw(1)), saw(hw(1))
		expect(t, compare(b.inventory, everyone(), seen), 2, 2, proxied+` device="gw-01" count=10`)
	})

	// The router answers for the address the host left: that is not the host.
	t.Run("on the old address of a device", func(t *testing.T) {
		b := newBook()
		b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
		seen := on(hw(1), 10)
		seen[ip(10)], seen[ip(90)] = saw(hw(1)), saw(hw(10), hw(1))
		expect(t, compare(b.inventory, everyone(), seen), 1, 0, proxied+" count=11",
			`WARN address changed ip=10.20.0.90 mac=[00:00:5E:00:53:0A] device="nas-01" recorded=[10.20.0.10]`)
	})

	// The lowest address has a finding of its own as well.
	t.Run("two at once", func(t *testing.T) {
		seen := map[netip.Addr]sighting{}
		for i := range 10 {
			seen[ip(50+i)] = saw(hw(2), hw(1))
		}
		seen[ip(50)] = saw(hw(3), hw(2), hw(1))
		expect(t, compare(newBook().inventory, everyone(), seen), 1, 0,
			`WARN not recorded ip=10.20.0.50 mac=[00:00:5E:00:53:03] pool="outside"`,
			proxied+" count=10",
			`WARN one MAC on many addresses ip=10.20.0.50 mac=[00:00:5E:00:53:02] count=10`)
	})
}

func TestSeveralMACsOfOneDevice(t *testing.T) {
	t.Run("two interfaces on this network", func(t *testing.T) {
		b := newBook()
		d := b.host("nas-01", hw(10), hw(11))
		b.at(d, ip(10), with(hw(10)))
		b.at(d, ip(11), with(hw(11)))
		both := saw(hw(11), hw(10))
		expect(t, compare(b.inventory, everyone(), map[netip.Addr]sighting{ip(10): both, ip(11): both}), 2, 2)
	})
	t.Run("a bond's member", func(t *testing.T) {
		b := newBook()
		// The address is on the bond's device, which has no MAC recorded.
		b.at(b.host("nas-01", hw(10), hw(11)), ip(10), recorded{})
		expect(t, compare(b.inventory, everyone(), map[netip.Addr]sighting{ip(10): saw(hw(11))}), 1, 1)
	})
	t.Run("on another device's address", func(t *testing.T) {
		b := newBook()
		b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
		b.host("pc-01", hw(8), hw(9))
		expect(t, compare(b.inventory, everyone(), map[netip.Addr]sighting{ip(10): saw(hw(9), hw(8))}), 1, 0,
			`WARN different device ip=10.20.0.10 mac=[00:00:5E:00:53:08 00:00:5E:00:53:09] device="pc-01" owner="nas-01"`)
	})
}

func TestMACOnSeveralDevices(t *testing.T) {
	seen := map[netip.Addr]sighting{ip(57): saw(hw(9))}
	twins := func() (book, *device, *device) {
		b := newBook()
		return b, b.host("vm-02", hw(9)), b.host("vm-01", hw(9))
	}
	t.Run("one has the address", func(t *testing.T) {
		b, d, _ := twins()
		b.at(d, ip(57), with(hw(9)))
		expect(t, compare(b.inventory, everyone(), seen), 1, 1)
	})
	t.Run("one is on DHCP here", func(t *testing.T) {
		b, d, _ := twins()
		d.dhcp = true
		expect(t, compare(b.inventory, everyone(), seen), 1, 1)
	})
	t.Run("neither, though one has a silent address here", func(t *testing.T) {
		b, d, _ := twins()
		b.at(d, ip(10), with(hw(9)))
		expect(t, compare(b.inventory, everyone(), seen), 1, 0,
			`INFO did not answer ip=10.20.0.10 device="vm-02"`,
			`INFO address not recorded ip=10.20.0.57 mac=[00:00:5E:00:53:09] device="vm-01, vm-02"`)
	})
}

func TestPool(t *testing.T) {
	seen := map[netip.Addr]sighting{}
	for _, n := range []int{99, 100, 199, 200} {
		seen[ip(n)] = saw(hw(n))
	}
	pools := func(inv inventory) (got []string) {
		for _, f := range compare(inv, everyone(), seen).findings {
			got = append(got, f.pool)
		}
		return got
	}
	b := newBook()
	if got := pools(b.inventory); !slices.Equal(got, []string{"outside", "inside", "inside", "outside"}) {
		t.Errorf("99, 100, 199, 200: %v", got)
	}
	b.dhcpStart, b.dhcpEnd = netip.Addr{}, netip.Addr{}
	if got := pools(b.inventory); !slices.Equal(got, []string{"unknown", "unknown", "unknown", "unknown"}) {
		t.Errorf("no pool: %v", got)
	}
}

func TestSilent(t *testing.T) {
	b := newBook()
	b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
	b.owners[ip(2)] = owner{kind: "appliance", name: "sw-core", deviceID: "a1"}
	b.owners[ip(5)] = owner{kind: "vip", name: "vip-web"}
	b.owners[ip(6)] = owner{kind: "hidden"}
	b.owners[ip(1)] = owner{kind: "gateway"}
	b.owners[ip(20)] = owner{kind: "reservation"}
	b.host("pc-01", hw(9)).dhcp = true

	expect(t, compare(b.inventory, everyone(), nil), 0, 0,
		`INFO did not answer ip=10.20.0.2 device="sw-core"`,
		`INFO did not answer ip=10.20.0.5 device="vip-web"`,
		`INFO did not answer ip=10.20.0.10 device="nas-01"`)

	// A sighting with no MAC is no answer.
	expect(t, compare(b.inventory, []netip.Addr{ip(1), ip(10)}, map[netip.Addr]sighting{ip(10): {}}), 0, 0,
		`INFO did not answer ip=10.20.0.10 device="nas-01"`)
}

func TestExcluded(t *testing.T) {
	b := newBook()
	d := b.host("nas-01", hw(10))
	b.at(d, ip(10), with(hw(10)))
	b.at(d, ip(11), with(hw(10)))
	seen := map[netip.Addr]sighting{ip(57): saw(hw(10)), ip(58): saw(hw(9))}
	// .10 wasn't looked for, so nothing says the device left it.
	expect(t, compare(b.inventory, []netip.Addr{ip(11), ip(57)}, seen), 1, 0,
		`INFO did not answer ip=10.20.0.11 device="nas-01"`,
		`INFO additional address ip=10.20.0.57 mac=[00:00:5E:00:53:0A] device="nas-01"`)
}

// ---------------------------------------------------------------- behind a router

func TestRoutedRows(t *testing.T) {
	record := func(b book, a netip.Addr, kind, name string) { b.owners[a] = owner{kind: kind, name: name} }
	// .2 is at home in every case, so that something always answers.
	for _, tc := range []struct {
		name            string
		record          func(b *book)
		seen            []int
		matched, leases int
		want            []string
	}{
		{"a host's address", func(b *book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))) }, []int{10}, 2, 0, nil},
		{"an appliance's", func(b *book) { record(*b, ip(3), "appliance", "ap-01") }, []int{3}, 2, 0, nil},
		{"a VIP's", func(b *book) { record(*b, ip(5), "vip", "vip-web") }, []int{5}, 2, 0, nil},
		{"the gateway's, on nobody", func(b *book) { record(*b, ip(1), "gateway", "") }, []int{1}, 2, 0, nil},
		{"an owner's hidden from the token", func(b *book) { record(*b, ip(5), "hidden", "") }, []int{5}, 2, 0, nil},
		{"somebody's, inside the pool", func(b *book) { b.at(b.host("nas-01"), ip(150), recorded{}) }, []int{150}, 2, 0, nil},
		{
			"reserved", func(b *book) { record(*b, ip(20), "reservation", "printer-02") }, []int{20}, 1, 0,
			[]string{`WARN reserved but in use ip=10.20.0.20 owner="printer-02"`},
		},
		{
			"reserved, inside the pool", func(b *book) { record(*b, ip(120), "reservation", "") }, []int{120}, 1, 0,
			[]string{`WARN reserved but in use ip=10.20.0.120`},
		},
		{"nobody's, inside the pool, its ends too", func(*book) {}, []int{100, 150, 199}, 1, 3, nil},
		{
			"nobody's, outside the pool", func(*book) {}, []int{99, 200}, 1, 0,
			[]string{
				`WARN not recorded ip=10.20.0.99 pool="outside"`,
				`WARN not recorded ip=10.20.0.200 pool="outside"`,
			},
		},
		{
			"nobody's, no pool recorded", func(b *book) { b.dhcpStart, b.dhcpEnd = netip.Addr{}, netip.Addr{} }, []int{150}, 1, 0,
			[]string{`INFO not recorded ip=10.20.0.150 pool="unknown"`},
		},
		{
			"recorded and silent", func(b *book) {
				b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
				record(*b, ip(3), "appliance", "ap-01")
				record(*b, ip(5), "vip", "vip-web")
				// Nobody is expected to answer at these.
				record(*b, ip(1), "gateway", "")
				record(*b, ip(6), "hidden", "")
				record(*b, ip(20), "reservation", "")
				b.host("pc-01", hw(9)).dhcp = true
			}, nil, 1, 0,
			[]string{
				`INFO did not answer ip=10.20.0.3 device="ap-01"`,
				`INFO did not answer ip=10.20.0.5 device="vip-web"`,
				`INFO did not answer ip=10.20.0.10 device="nas-01"`,
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newBook()
			record(b, ip(2), "appliance", "sw-core")
			tc.record(&b)
			answered := map[netip.Addr]bool{ip(2): true}
			for _, n := range tc.seen {
				answered[ip(n)] = true
			}
			got := compareRouted(b.inventory, everyone(), answered)
			expect(t, got, 1+len(tc.seen), tc.matched, tc.want...)
			if got.leases != tc.leases || got.method != "ping" {
				t.Errorf("leases=%d method=%q, want %d and ping", got.leases, got.method, tc.leases)
			}
		})
	}
}

// Nothing at all: a firewall or a missing route, not everybody away at once.
func TestRoutedNothingAnswered(t *testing.T) {
	b := newBook()
	b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
	got := compareRouted(b.inventory, everyone(), nil)
	expect(t, got, 0, 0, `WARN nothing answered ip=invalid IP`)
}

// With the whole network excluded nobody was asked.
func TestRoutedNothingAsked(t *testing.T) {
	b := newBook()
	b.at(b.host("nas-01"), ip(10), recorded{})
	expect(t, compareRouted(b.inventory, nil, nil), 0, 0)
}

// A router answers for itself even when its firewall drops what it forwards.
func TestRoutedOnlyTheGatewayAnswered(t *testing.T) {
	nothing, quiet := `WARN nothing answered ip=invalid IP`, `INFO did not answer ip=10.20.0.10 device="nas-01"`
	gateway := func(b *book, o owner) { b.gateway, b.owners[ip(1)] = ip(1), o }
	nas := func(b *book) { b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10))) }
	for _, tc := range []struct {
		name    string
		record  func(b *book)
		seen    []int
		matched int
		want    []string
	}{
		{"on nobody", func(b *book) { gateway(b, owner{kind: "gateway"}); nas(b) }, []int{1}, 1, []string{nothing}},
		{"an appliance's", func(b *book) { gateway(b, owner{kind: "appliance", name: "gw-01"}); nas(b) }, []int{1}, 1, []string{nothing}},
		{"nobody else is recorded", func(b *book) { gateway(b, owner{kind: "gateway"}) }, []int{1}, 1, nil},
		{"and a lease", func(b *book) { gateway(b, owner{kind: "gateway"}); nas(b) }, []int{1, 150}, 1, []string{quiet}},
		{"another address, not the gateway", func(b *book) {
			gateway(b, owner{kind: "gateway"})
			nas(b)
			b.owners[ip(2)] = owner{kind: "vip", name: "vip-web"}
		}, []int{2}, 1, []string{quiet}},
		{"no gateway recorded", func(b *book) { nas(b); b.owners[ip(1)] = owner{kind: "vip", name: "vip-web"} }, []int{1}, 1, []string{quiet}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newBook()
			tc.record(&b)
			got := compareRouted(b.inventory, everyone(), set(ips(tc.seen...)))
			expect(t, got, len(tc.seen), tc.matched, tc.want...)
		})
	}
}

// Something on the way answers in everybody's place, or so it seems: then the
// scan tells nothing about the network, and accuses no address.
func TestRoutedEveryAddressAnswered(t *testing.T) {
	for _, tc := range []struct {
		name    string
		outside int // nobody's addresses outside the pool, from .20
		silent  []netip.Addr
		many    bool
	}{
		{"10 are nobody's, the leases too", 8, nil, true},
		{"9 are", 7, nil, false},
		{"19 of 20 answered", 15, ips(10), true},
		{"18 of 20", 14, ips(10, 90), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newBook()
			b.owners[ip(2)] = owner{kind: "appliance", name: "sw-core"}
			b.owners[ip(3)] = owner{kind: "reservation"}
			b.at(b.host("nas-01"), ip(10), recorded{})
			answering := ips(2, 3, 100, 101) // two leases
			want := []string{`WARN reserved but in use ip=10.20.0.3`}
			if tc.silent != nil {
				want = append(want, `INFO did not answer ip=10.20.0.10 device="nas-01"`)
			}
			for i := range tc.outside {
				answering = append(answering, ip(20+i))
				want = append(want, fmt.Sprintf(`WARN not recorded ip=10.20.0.%d pool="outside"`, 20+i))
			}
			if tc.many {
				want = []string{fmt.Sprintf(`WARN every address answered ip=invalid IP count=%d`, len(answering))}
			}
			got := compareRouted(b.inventory, slices.Concat(answering, tc.silent), set(answering))
			expect(t, got, len(answering), 1, want...)
			if got.leases != 2 {
				t.Errorf("leases=%d, want 2", got.leases)
			}
		})
	}
}

// 95 % of the addresses asked, rounded up: a reply or two may be lost, but not
// on a small network.
func TestRoutedEveryAddressThreshold(t *testing.T) {
	for _, tc := range []struct {
		network  string
		answered int
		many     bool
	}{
		{"10.20.0.0/24", 254, true},
		{"10.20.0.0/24", 242, true},
		{"10.20.0.0/24", 241, false},
		{"10.20.0.0/28", 14, true},
		{"10.20.0.0/28", 13, false},
	} {
		targets := config{}.targets(netip.MustParsePrefix(tc.network))
		got := compareRouted(newBook().inventory, targets, set(targets[:tc.answered]))
		many := len(got.findings) == 1 && got.findings[0].kind == "every address answered" && got.findings[0].count == tc.answered
		if many != tc.many {
			t.Errorf("%d of %s: %d findings, the first %q", tc.answered, tc.network, len(got.findings), text(got.findings[0]))
		}
	}
}

// An excluded address wasn't asked, so its silence says nothing.
func TestRoutedExcluded(t *testing.T) {
	b := newBook()
	d := b.host("nas-01")
	b.at(d, ip(10), recorded{})
	b.at(d, ip(11), recorded{})
	expect(t, compareRouted(b.inventory, ips(11), map[netip.Addr]bool{ip(11): true}), 1, 1)
}

func TestPingIsCarried(t *testing.T) {
	yes, no := true, false
	got := compare(newBook().inventory, everyone(), map[netip.Addr]sighting{
		ip(57): {macs: []mac{hw(1)}, ping: &yes},
		ip(58): {macs: []mac{hw(2)}, ping: &no},
		ip(59): {macs: []mac{hw(3)}},
	})
	if len(got.findings) != 3 {
		t.Fatalf("got %+v", got)
	}
	for i, want := range []*bool{&yes, &no, nil} {
		if !reflect.DeepEqual(got.findings[i].ping, want) {
			t.Errorf("%s: wrong ping", got.findings[i].ip)
		}
	}
}

// The same answers in another order are the same report, and the input stays
// as it was.
func TestSameEveryRun(t *testing.T) {
	run := func(flip bool) result {
		b := newBook()
		for i := range 20 {
			b.host(fmt.Sprintf("vm-%02d", i), hw(9), hw(8))
		}
		b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
		b.at(b.devices["id-nas-01"], ip(11), with(hw(10)))
		macs := []mac{hw(9), hw(8), hw(7), hw(6)}
		proxies := []mac{hw(2), hw(1)}
		if flip {
			slices.Reverse(macs)
			slices.Reverse(proxies)
		}
		seen := map[netip.Addr]sighting{ip(10): saw(hw(9)), ip(57): saw(hw(10)), ip(58): saw(macs...)}
		for i := range 12 {
			seen[ip(30+i)] = saw(proxies...)
		}
		before := slices.Clone(macs)
		got := compare(b.inventory, everyone(), seen)
		if !slices.Equal(macs, before) {
			t.Fatal("the sighting was changed")
		}
		return got
	}
	first := run(false)
	if len(first.findings) != 5 {
		t.Fatalf("got %+v", first)
	}
	for i := range 50 {
		if got := run(i%2 == 0); !reflect.DeepEqual(got, first) {
			t.Fatalf("run %d:\n%+v\nfirst:\n%+v", i, got, first)
		}
	}
}

func found(r result) []string {
	var out []string
	for _, f := range r.found {
		out = append(out, text(f))
	}
	return out
}

func TestFoundIsEverythingThatAnswered(t *testing.T) {
	b := newBook()
	b.at(b.host("nas-01", hw(10)), ip(10), with(hw(10)))
	b.at(b.host("nas-02", hw(11)), ip(11), with(hw(11)))
	dhcp := b.host("pc-01", hw(9))
	dhcp.dhcp = true
	b.at(b.host("nas-03"), ip(12), recorded{})
	b.at(b.host("nas-04", hw(13)), ip(13), with(hw(13)))
	b.owners[ip(20)] = owner{kind: "reservation", name: "printer"}

	// What IPMaze has at an address is said there as in its finding: the line
	// comes back at every scan, the finding doesn't.
	got := compare(b.inventory, everyone(), map[netip.Addr]sighting{
		ip(57): saw(hw(0x57)), ip(10): saw(hw(10)), ip(58): saw(hw(9)),
		ip(12): saw(hw(0x12)), ip(13): saw(hw(10)), ip(20): saw(hw(0x20)),
	})
	want := []string{
		`DEBUG found ip=10.20.0.10 mac=[00:00:5E:00:53:0A] device="nas-01"`,
		`DEBUG found ip=10.20.0.12 mac=[00:00:5E:00:53:12] owner="nas-03"`,
		`DEBUG found ip=10.20.0.13 mac=[00:00:5E:00:53:0A] device="nas-01" owner="nas-04"`,
		`DEBUG found ip=10.20.0.20 mac=[00:00:5E:00:53:20] owner="printer"`,
		`DEBUG found ip=10.20.0.57 mac=[00:00:5E:00:53:57]`,
		`DEBUG found ip=10.20.0.58 mac=[00:00:5E:00:53:09] device="pc-01"`,
	}
	if !slices.Equal(found(got), want) || got.answered != len(want) {
		t.Errorf("arp: got %q", found(got))
	}

	got = compareRouted(b.inventory, everyone(), set(ips(10, 20, 57, 150)))
	want = []string{
		`DEBUG found ip=10.20.0.10 device="nas-01"`,
		`DEBUG found ip=10.20.0.20 owner="printer"`,
		`DEBUG found ip=10.20.0.57`,
		`DEBUG found ip=10.20.0.150 pool="inside"`,
	}
	if !slices.Equal(found(got), want) || got.answered != len(want) {
		t.Errorf("ping: got %q", found(got))
	}
}

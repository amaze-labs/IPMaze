"""The comparison of a network scan with what is recorded (#595), case by case
those of the scanner's own tests, which had the rules first.

Left out: `TestPingIsCarried` and `TestFoundIsEverythingThatAnswered`, about the
lines of the scanner's log, and the cases of an owner hidden from the token: a
token that can't read everything is refused before anything is compared. An
address that "did not answer" is no finding here, only the count `silent`.
"""
from ipaddress import IPv4Address, IPv4Network
from uuid import UUID, uuid5

import pytest

from scan_compare import (
    KINDS,
    NOTICES,
    Answer,
    Device,
    Inventory,
    Party,
    Recorded,
    compare,
)


def ip(n: int) -> IPv4Address:
    return IPv4Address(f"10.20.0.{n}")


def ips(*numbers: int) -> list[IPv4Address]:
    return [ip(n) for n in numbers]


def hw(n: int) -> str:
    return f"00:00:5E:00:53:{n:02X}"


def uid(name: str) -> UUID:
    return uuid5(UUID(int=0), name)


# Every usable address of the network.
EVERYONE = list(IPv4Network("10.20.0.0/24").hosts())


class Book(Inventory):
    """An inventory being written, with the pool .100 to .199."""

    def __init__(self):
        super().__init__(devices={}, owners={}, gateway=None, pool=(ip(100), ip(199)))

    def host(self, name, *macs, kind="host", key=None):
        device = Device(Party(kind, uid(key or name), name), set(macs), False, {})
        self.devices[device.party.id] = device
        return device

    def at(self, device, address, recorded=None):
        """Give a device an address, with a MAC of its own there or none."""
        device.addrs[address] = recorded or Recorded(None)
        self.owners[address] = device.party

    def public(self, device, address):
        """Give a device an address that is none of its interfaces'."""
        self.owners[address] = device.party

    def own(self, address, kind, name=None):
        party_id = None if kind == "gateway" else uid(f"{kind}-{name}-{address}")
        self.owners[address] = Party(kind, party_id, name)


def arp(inventory, seen, targets=EVERYONE):
    answers = [Answer(a, tuple(macs), {}, None, None) for a, macs in seen.items()]
    return compare("arp", targets, answers, inventory)


def ping(inventory, answered, targets=EVERYONE):
    answers = [Answer(a, (), {}, None, None) for a in answered]
    return compare("ping", targets, answers, inventory)


def text(f) -> str:
    """A finding with everything in it that the comparison decides."""
    s = f"{f.kind} ip={f.ip}"
    if f.macs:
        s += f" mac=[{' '.join(f.macs)}]"
    for key, value in (
        ("device", ", ".join(d.name for d in f.devices)),
        ("owner", f.owner.name if f.owner else None),
        ("pool", f.pool),
        ("hint", f.hint),
    ):
        if value:
            s += f' {key}="{value}"'
    if f.recorded:
        s += f" recorded=[{' '.join(map(str, f.recorded))}]"
    if f.count:
        s += f" count={f.count}"
    return s


def expect(got, answered, matched, silent, *want):
    assert [text(f) for f in got.findings] == list(want)
    assert (got.answered, got.matched, got.silent) == (answered, matched, silent)


# ---------------------------------------------------------------- by ARP

def _nas(b, *macs, recorded=hw(10), at=10):
    d = b.host("nas-01", *(macs or (hw(10),)))
    b.at(d, ip(at), Recorded(recorded))
    return d


def _vip(b):
    b.own(ip(5), "vip", "vip-web")


def _reserved(b):
    b.own(ip(20), "reservation")


def _reserved_dhcp(b):
    _reserved(b)
    b.host("pc-01", hw(9)).dhcp = True


def _reserved_two(b):
    _reserved(b)
    b.own(ip(21), "reservation")


def _reserved_vm(b):
    _reserved(b)
    b.host("vm-01", "52:54:00:00:53:01")


def _nas_and_pc(b):
    _nas(b)
    b.host("pc-01", hw(9))


def _no_mac_and_pc(b):
    b.at(b.host("nas-01"), ip(10))
    b.host("pc-01", hw(9))


def _several(b):
    _nas(b)
    b.host("pc-02", hw(9))
    b.host("pc-01", hw(9))


def _one_name(b):
    _nas(b)
    b.host("nas-01", hw(9), key="other")


def _public_next_to_interface(b):
    b.public(_nas(b), ip(30))


def _only_public(b):
    b.public(b.host("nas-01", hw(10)), ip(30))


def _public_and_pc(b):
    _only_public(b)
    b.host("pc-01", hw(9))


def _dhcp_with_an_address(b):
    d = b.host("pc-01", hw(9))
    d.dhcp = True
    b.at(d, ip(10), Recorded(hw(9)))


def _two_addresses(b):
    d = _nas(b, at=15)
    b.at(d, ip(10), Recorded(hw(10)))


ROWS = [
    # name, record, seen, matched, silent, findings
    ("2 a VIP, whatever the MAC", _vip, {5: [hw(1), hw(2)]}, 1, 0, []),
    ("3 two MACs on a device's address", _nas_and_pc, {10: [hw(10), hw(9)]}, 0, 0,
     [f'ip_conflict ip=10.20.0.10 mac=[{hw(9)} {hw(10)}] device="nas-01, pc-01" owner="nas-01" pool="outside"']),
    ("3 one of the two MACs unknown", _nas, {10: [hw(10), hw(9)]}, 0, 0,
     [f'ip_conflict ip=10.20.0.10 mac=[{hw(9)} {hw(10)}] device="nas-01" pool="outside"']),
    ("3 two unknown MACs on nobody's address", lambda b: None, {57: [hw(1), hw(2)]}, 0, 0,
     [f'ip_conflict ip=10.20.0.57 mac=[{hw(1)} {hw(2)}] pool="outside"']),
    ("3 two MACs on a reserved address", _reserved, {20: [hw(1), hw(2)]}, 0, 0,
     [f'ip_conflict ip=10.20.0.20 mac=[{hw(1)} {hw(2)}] pool="outside"']),
    ("4 a reserved address, even by a device on DHCP", _reserved_dhcp, {20: [hw(9)]}, 0, 0,
     [f'reserved_in_use ip=10.20.0.20 mac=[{hw(9)}] device="pc-01" pool="outside"']),
    ("4 a reserved address, by an unknown virtual machine or a phone", _reserved_two,
     {20: ["52:54:00:00:53:01"], 21: ["DA:00:5E:00:53:01"]}, 0, 0,
     ['reserved_in_use ip=10.20.0.20 mac=[52:54:00:00:53:01] pool="outside" hint="virtual_machine"',
      'reserved_in_use ip=10.20.0.21 mac=[DA:00:5E:00:53:01] pool="outside"']),
    ("4 a reserved address, by a recorded virtual machine", _reserved_vm, {20: ["52:54:00:00:53:01"]}, 0, 0,
     ['reserved_in_use ip=10.20.0.20 mac=[52:54:00:00:53:01] device="vm-01" pool="outside"']),
    ("5 one of the device's MACs, not the address's own", lambda b: _nas(b, hw(10), hw(11)),
     {10: [hw(11)]}, 1, 0, []),
    ("6 another recorded device", _nas_and_pc, {10: [hw(9)]}, 0, 0,
     [f'different_device ip=10.20.0.10 mac=[{hw(9)}] device="pc-01" owner="nas-01" pool="outside"']),
    ("6 another recorded device, where no MAC is recorded", _no_mac_and_pc, {10: [hw(9)]}, 0, 0,
     [f'different_device ip=10.20.0.10 mac=[{hw(9)}] device="pc-01" owner="nas-01" pool="outside"']),
    ("6 a MAC of several devices names them all", _several, {10: [hw(9)]}, 0, 0,
     [f'different_device ip=10.20.0.10 mac=[{hw(9)}] device="pc-01, pc-02" owner="nas-01" pool="outside"']),
    ("6 two hosts with one name are two devices", _one_name, {10: [hw(9)]}, 0, 0,
     [f'different_device ip=10.20.0.10 mac=[{hw(9)}] device="nas-01" owner="nas-01" pool="outside"']),
    ("7 an unknown MAC where one is recorded", _nas, {10: [hw(9)]}, 0, 0,
     [f'different_device ip=10.20.0.10 mac=[{hw(9)}] owner="nas-01" pool="outside"']),
    # The other interface has one: that says nothing about this address.
    ("8 an unknown MAC where none is recorded", lambda b: _nas(b, hw(11), recorded=None),
     {10: [hw(9)]}, 0, 0, [f'mac_missing ip=10.20.0.10 mac=[{hw(9)}] owner="nas-01" pool="outside"']),
    ("8 nowhere to record the MAC",
     lambda b: b.at(b.host("gw-01", hw(1)), ip(1), Recorded(None, mac_unknowable=True)),
     {1: [hw(9)]}, 1, 0, []),
    # A public address record: the interface has a MAC, the address no place for one.
    ("8 a device's address that is none of its interfaces'", _public_next_to_interface,
     {10: [hw(10)], 30: [hw(9)]}, 2, 0, []),
    ("6 another device on such an address", _public_and_pc, {30: [hw(9)]}, 0, 0,
     [f'different_device ip=10.20.0.30 mac=[{hw(9)}] device="pc-01" owner="nas-01" pool="outside"']),
    ("9 the gateway, on nobody", lambda b: b.own(ip(1), "gateway"), {1: [hw(1)]}, 1, 0, []),
    ("10 a device on DHCP, wherever it is", _dhcp_with_an_address,
     {10: [hw(9)], 57: [hw(9)], 150: [hw(9)]}, 3, 0, []),
    ("11 the recorded address answers too", _nas, {10: [hw(10)], 57: [hw(10)]}, 1, 0,
     [f'additional_address ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside"']),
    ("11 the recorded address answers with another MAC of the device",
     lambda b: _nas(b, hw(10), hw(11)), {10: [hw(11)], 57: [hw(10)]}, 1, 0,
     [f'additional_address ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside"']),
    ("11 a public address record of the device answers", _public_next_to_interface,
     {30: [hw(10)], 57: [hw(10)]}, 1, 1,
     [f'additional_address ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside"']),
    ("11 its only address is such a record", _only_public, {30: [hw(10)], 57: [hw(10)]}, 1, 0,
     [f'additional_address ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside"']),
    ("12 its only address is such a record, silent", _only_public, {57: [hw(10)]}, 0, 0,
     [f'address_changed ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside" recorded=[10.20.0.30]']),
    ("12 the recorded addresses are silent", _two_addresses, {57: [hw(10)]}, 0, 0,
     [f'address_changed ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside" recorded=[10.20.0.10 10.20.0.15]']),
    ("12 the recorded address answers with somebody else's MAC", _nas,
     {10: [hw(9)], 57: [hw(10)]}, 0, 0,
     [f'different_device ip=10.20.0.10 mac=[{hw(9)}] owner="nas-01" pool="outside"',
      f'address_changed ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside" recorded=[10.20.0.10]']),
    ("13 a device with no address here", lambda b: b.host("pc-01", hw(9)), {57: [hw(9)]}, 0, 0,
     [f'address_not_recorded ip=10.20.0.57 mac=[{hw(9)}] device="pc-01" pool="outside"']),
    ("14 an unknown local MAC", lambda b: None,
     {57: ["DA:00:5E:00:53:01"], 58: ["52:54:00:00:53:01"],
      59: ["02:42:5E:00:53:01"], 60: ["02:00:5E:00:53:01"]}, 0, 0,
     ['not_recorded_local_mac ip=10.20.0.57 mac=[DA:00:5E:00:53:01] pool="outside"',
      'not_recorded_local_mac ip=10.20.0.58 mac=[52:54:00:00:53:01] pool="outside" hint="virtual_machine"',
      'not_recorded_local_mac ip=10.20.0.59 mac=[02:42:5E:00:53:01] pool="outside" hint="virtual_machine"',
      'not_recorded_local_mac ip=10.20.0.60 mac=[02:00:5E:00:53:01] pool="outside"']),
    ("15 an unknown MAC", lambda b: None, {57: [hw(0x57)]}, 0, 0,
     [f'not_recorded ip=10.20.0.57 mac=[{hw(0x57)}] pool="outside"']),
]


@pytest.mark.parametrize("record, seen, matched, silent, want", [r[1:] for r in ROWS], ids=[r[0] for r in ROWS])
def test_rows(record, seen, matched, silent, want):
    b = Book()
    record(b)
    seen = {ip(n): macs for n, macs in seen.items()}
    expect(arp(b, seen), len(seen), matched, silent, *want)


def on(m, n):
    """One MAC answering on n addresses nobody has recorded, from .50."""
    return {ip(50 + i): [m] for i in range(n)}


PROXIED = f'one_mac_many_addresses ip=10.20.0.50 mac=[{hw(1)}]'


def _gateway_nobody(b):
    b.own(ip(1), "gateway")


def _router_no_mac(b):
    b.at(b.host("gw-01"), ip(1))


def _router_old_mac(b):
    b.at(b.host("gw-01", hw(9)), ip(1), Recorded(hw(9)))


class TestRow1ManyAddresses:
    def test_nine_are_nine_findings(self):
        got = arp(Book(), on(hw(1), 9))
        assert (got.answered, got.matched, len(got.findings)) == (9, 0, 9)
        assert {f.kind for f in got.findings} == {"not_recorded"}

    def test_ten_are_one(self):
        expect(arp(Book(), on(hw(1), 10)), 0, 0, 0, f"{PROXIED} count=10")

    def test_a_recorded_router(self):
        b = Book()
        b.at(b.host("gw-01", hw(1)), ip(1), Recorded(hw(1)))
        seen = on(hw(1), 10) | {ip(1): [hw(1)]}
        expect(arp(b, seen), 1, 1, 0, f'{PROXIED} device="gw-01" count=10')

    def test_recorded_addresses_dont_count(self):
        b = Book()
        b.own(ip(50), "reservation")
        got = arp(b, on(hw(1), 10))
        assert len(got.findings) == 10 and got.findings[0].kind == "reserved_in_use"

    def test_neither_do_the_ones_that_werent_probed(self):
        targets = [a for a in EVERYONE if a != ip(50)]
        got = arp(Book(), on(hw(1), 10), targets)
        assert (len(got.findings), got.answered) == (9, 9)

    def test_next_to_the_mac_of_the_addresss_device(self):
        b = Book()
        _nas(b)
        seen = on(hw(1), 10) | {ip(10): [hw(1), hw(10)]}
        expect(arp(b, seen), 1, 1, 0, f"{PROXIED} count=10")

    # A silent host behind the router is still silent.
    def test_alone_on_a_recorded_address_and_a_reserved_one(self):
        b = Book()
        _nas(b)
        _reserved(b)
        b.gateway = ip(1)
        seen = on(hw(1), 10) | {ip(10): [hw(1)], ip(20): [hw(1)]}
        expect(arp(b, seen), 0, 0, 1, f"{PROXIED} count=10")

    # The router itself is at the gateway, whatever is recorded of its MAC.
    @pytest.mark.parametrize("record, matched, findings", [
        (_gateway_nobody, 1, []),
        (_router_no_mac, 0, [f'mac_missing ip=10.20.0.1 mac=[{hw(1)}] owner="gw-01" pool="outside"']),
        (_router_old_mac, 0, [f'different_device ip=10.20.0.1 mac=[{hw(1)}] owner="gw-01" pool="outside"']),
    ], ids=["the gateway on nobody", "a router with no MAC", "a router with an old MAC"])
    def test_the_gateway(self, record, matched, findings):
        b = Book()
        b.gateway = ip(1)
        record(b)
        seen = on(hw(1), 10) | {ip(1): [hw(1)]}
        expect(arp(b, seen), 1, matched, 0, *findings, f"{PROXIED} count=10")

    def test_next_to_the_gateways_own_mac(self):
        b = Book()
        b.gateway = ip(1)
        _router_old_mac(b)
        seen = on(hw(1), 10) | {ip(1): [hw(9), hw(1)]}
        expect(arp(b, seen), 1, 0, 0,
               f'ip_conflict ip=10.20.0.1 mac=[{hw(1)} {hw(9)}] device="gw-01" pool="outside"',
               f"{PROXIED} count=10")

    def test_a_vip_it_holds(self):
        b = Book()
        b.at(b.host("gw-01", hw(1)), ip(2), Recorded(hw(1)))
        _vip(b)
        seen = on(hw(1), 10) | {ip(2): [hw(1)], ip(5): [hw(1)]}
        expect(arp(b, seen), 2, 2, 0, f'{PROXIED} device="gw-01" count=10')

    # The router answers for the address the host left: that is not the host.
    def test_on_the_old_address_of_a_device(self):
        b = Book()
        _nas(b)
        seen = on(hw(1), 10) | {ip(10): [hw(1)], ip(90): [hw(10), hw(1)]}
        expect(arp(b, seen), 1, 0, 0, f"{PROXIED} count=11",
               f'address_changed ip=10.20.0.90 mac=[{hw(10)}] device="nas-01" pool="outside" recorded=[10.20.0.10]')

    # The lowest address has a finding of its own as well.
    def test_two_at_once(self):
        seen = {ip(50 + i): [hw(2), hw(1)] for i in range(10)}
        seen[ip(50)] = [hw(3), hw(2), hw(1)]
        expect(arp(Book(), seen), 1, 0, 0,
               f'not_recorded ip=10.20.0.50 mac=[{hw(3)}] pool="outside"',
               f"{PROXIED} count=10",
               f'one_mac_many_addresses ip=10.20.0.50 mac=[{hw(2)}] count=10')


class TestSeveralMACsOfOneDevice:
    def test_two_interfaces_on_this_network(self):
        b = Book()
        d = b.host("nas-01", hw(10), hw(11))
        b.at(d, ip(10), Recorded(hw(10)))
        b.at(d, ip(11), Recorded(hw(11)))
        both = [hw(11), hw(10)]
        expect(arp(b, {ip(10): both, ip(11): both}), 2, 2, 0)

    def test_a_bonds_member(self):
        b = Book()
        # The address is on the bond's device, which has no MAC recorded.
        _nas(b, hw(10), hw(11), recorded=None)
        expect(arp(b, {ip(10): [hw(11)]}), 1, 1, 0)

    def test_on_another_devices_address(self):
        b = Book()
        _nas(b)
        b.host("pc-01", hw(8), hw(9))
        expect(arp(b, {ip(10): [hw(9), hw(8)]}), 1, 0, 0,
               f'different_device ip=10.20.0.10 mac=[{hw(8)} {hw(9)}] device="pc-01" owner="nas-01" pool="outside"')


class TestMACOnSeveralDevices:
    seen = {ip(57): [hw(9)]}

    @staticmethod
    def twins():
        b = Book()
        return b, b.host("vm-02", hw(9)), b.host("vm-01", hw(9))

    def test_one_has_the_address(self):
        b, d, _ = self.twins()
        b.at(d, ip(57), Recorded(hw(9)))
        expect(arp(b, self.seen), 1, 1, 0)

    def test_one_is_on_dhcp_here(self):
        b, d, _ = self.twins()
        d.dhcp = True
        expect(arp(b, self.seen), 1, 1, 0)

    def test_neither_though_one_has_a_silent_address_here(self):
        b, d, _ = self.twins()
        b.at(d, ip(10), Recorded(hw(9)))
        expect(arp(b, self.seen), 1, 0, 1,
               f'address_not_recorded ip=10.20.0.57 mac=[{hw(9)}] device="vm-01, vm-02" pool="outside"')


def test_pool():
    seen = {ip(n): [hw(n)] for n in (99, 100, 199, 200)}
    b = Book()
    assert [f.pool for f in arp(b, seen).findings] == ["outside", "inside", "inside", "outside"]
    b.pool = None
    assert [f.pool for f in arp(b, seen).findings] == ["unknown"] * 4


def test_silent():
    b = Book()
    _nas(b)
    b.own(ip(2), "appliance", "sw-core")
    _vip(b)
    b.own(ip(1), "gateway")
    _reserved(b)
    b.host("pc-01", hw(9)).dhcp = True

    expect(arp(b, {}), 0, 0, 3)
    # An answer with no MAC is none by ARP.
    expect(arp(b, {ip(10): []}, ips(1, 10)), 0, 0, 1)


def test_excluded():
    b = Book()
    d = _nas(b)
    b.at(d, ip(11), Recorded(hw(10)))
    # .10 wasn't looked for, so nothing says the device left it.
    expect(arp(b, {ip(57): [hw(10)], ip(58): [hw(9)]}, ips(11, 57)), 1, 0, 1,
           f'additional_address ip=10.20.0.57 mac=[{hw(10)}] device="nas-01" pool="outside"')


# ---------------------------------------------------------------- behind a router

def _host_inside(b):
    b.at(b.host("nas-01"), ip(150))


def _recorded_and_silent(b):
    _nas(b)
    b.own(ip(3), "appliance", "ap-01")
    _vip(b)
    # Nobody is expected to answer at these.
    b.own(ip(1), "gateway")
    _reserved(b)
    b.host("pc-01", hw(9)).dhcp = True


ROUTED_ROWS = [
    # name, record, seen, matched, leases, silent, findings
    ("a host's address", _nas, [10], 2, 0, 0, []),
    ("an appliance's", lambda b: b.own(ip(3), "appliance", "ap-01"), [3], 2, 0, 0, []),
    ("a VIP's", _vip, [5], 2, 0, 0, []),
    ("the gateway's, on nobody", _gateway_nobody, [1], 2, 0, 0, []),
    ("somebody's, inside the pool", _host_inside, [150], 2, 0, 0, []),
    ("reserved", lambda b: b.own(ip(20), "reservation", "printer-02"), [20], 1, 0, 0,
     ['reserved_in_use ip=10.20.0.20 owner="printer-02" pool="outside"']),
    ("reserved, inside the pool", lambda b: b.own(ip(120), "reservation"), [120], 1, 0, 0,
     ['reserved_in_use ip=10.20.0.120 pool="inside"']),
    ("nobody's, inside the pool, its ends too", lambda b: None, [100, 150, 199], 1, 3, 0, []),
    ("nobody's, outside the pool", lambda b: None, [99, 200], 1, 0, 0,
     ['not_recorded ip=10.20.0.99 pool="outside"', 'not_recorded ip=10.20.0.200 pool="outside"']),
    ("nobody's, no pool recorded", lambda b: setattr(b, "pool", None), [150], 1, 0, 0,
     ['not_recorded ip=10.20.0.150 pool="unknown"']),
    ("recorded and silent", _recorded_and_silent, [], 1, 0, 3, []),
]


@pytest.mark.parametrize(
    "record, seen, matched, leases, silent, want",
    [r[1:] for r in ROUTED_ROWS], ids=[r[0] for r in ROUTED_ROWS],
)
def test_routed_rows(record, seen, matched, leases, silent, want):
    b = Book()
    # .2 is at home in every case, so that something always answers.
    b.own(ip(2), "appliance", "sw-core")
    record(b)
    got = ping(b, [ip(2), *ips(*seen)])
    expect(got, 1 + len(seen), matched, silent, *want)
    assert got.leases == leases


# Nothing at all: a firewall or a missing route, not everybody away at once.
def test_routed_nothing_answered():
    b = Book()
    _nas(b)
    expect(ping(b, []), 0, 0, 0, "nothing_answered ip=None")


# With the whole network excluded nobody was asked.
def test_routed_nothing_asked():
    b = Book()
    b.at(b.host("nas-01"), ip(10))
    expect(ping(b, [], []), 0, 0, 0)


def _gateway_and_nas(b, kind="gateway", name=None):
    b.gateway = ip(1)
    b.own(ip(1), kind, name)
    _nas(b)


def _gateway_alone(b):
    b.gateway = ip(1)
    b.own(ip(1), "gateway")


def _gateway_and_vip(b):
    _gateway_and_nas(b)
    b.own(ip(2), "vip", "vip-web")


def _no_gateway(b):
    _nas(b)
    b.own(ip(1), "vip", "vip-web")


NOTHING = "nothing_answered ip=None"


# A router answers for itself even when its firewall drops what it forwards.
@pytest.mark.parametrize("record, seen, matched, silent, want", [
    (_gateway_and_nas, [1], 1, 0, [NOTHING]),
    (lambda b: _gateway_and_nas(b, "appliance", "gw-01"), [1], 1, 0, [NOTHING]),
    (_gateway_alone, [1], 1, 0, []),
    (_gateway_and_nas, [1, 150], 1, 1, []),
    (_gateway_and_vip, [2], 1, 1, []),
    (_no_gateway, [1], 1, 1, []),
], ids=["on nobody", "an appliance's", "nobody else is recorded", "and a lease",
        "another address, not the gateway", "no gateway recorded"])
def test_routed_only_the_gateway_answered(record, seen, matched, silent, want):
    b = Book()
    record(b)
    expect(ping(b, ips(*seen)), len(seen), matched, silent, *want)


# Something on the way answers in everybody's place, or so it seems: then the
# scan tells nothing about the network, and accuses no address.
@pytest.mark.parametrize("outside, quiet, many", [
    (8, [], True),
    (7, [], False),
    (15, [10], True),
    (14, [10, 90], False),
], ids=["10 are nobody's, the leases too", "9 are", "19 of 20 answered", "18 of 20"])
def test_routed_every_address_answered(outside, quiet, many):
    b = Book()
    b.own(ip(2), "appliance", "sw-core")
    b.own(ip(3), "reservation")
    b.at(b.host("nas-01"), ip(10))
    answering = [*ips(2, 3, 100, 101), *(ip(20 + i) for i in range(outside))]  # two leases
    want = ['reserved_in_use ip=10.20.0.3 pool="outside"']
    want += [f'not_recorded ip=10.20.0.{20 + i} pool="outside"' for i in range(outside)]
    silent = 1 if quiet else 0
    if many:
        want = [f"every_address_answered ip=None count={len(answering)}"]
        silent = 0
    got = ping(b, answering, answering + ips(*quiet))
    expect(got, len(answering), 1, silent, *want)
    assert got.leases == 2


# 95 % of the addresses asked, rounded up: a reply or two may be lost, but not
# on a small network.
@pytest.mark.parametrize("network, answered, many", [
    ("10.20.0.0/24", 254, True),
    ("10.20.0.0/24", 242, True),
    ("10.20.0.0/24", 241, False),
    ("10.20.0.0/28", 14, True),
    ("10.20.0.0/28", 13, False),
])
def test_routed_every_address_threshold(network, answered, many):
    targets = list(IPv4Network(network).hosts())
    got = ping(Book(), targets[:answered], targets)
    one = [(f.kind, f.count) for f in got.findings] == [("every_address_answered", answered)]
    assert one == many


# An excluded address wasn't asked, so its silence says nothing.
def test_routed_excluded():
    b = Book()
    d = b.host("nas-01")
    b.at(d, ip(10))
    b.at(d, ip(11))
    expect(ping(b, ips(11), ips(11)), 1, 1, 0)


# The same answers in another order are the same result, and the input stays as
# it was.
def test_same_every_run():
    def run(flip):
        b = Book()
        names = [f"vm-{i:02d}" for i in range(20)]
        for name in reversed(names) if flip else names:
            b.host(name, hw(9), hw(8))
        d = _nas(b)
        b.at(d, ip(11), Recorded(hw(10)))
        macs = [hw(9), hw(8), hw(7), hw(6)]
        proxies = [hw(2), hw(1)]
        if flip:
            macs.reverse()
            proxies.reverse()
        seen = {ip(10): [hw(9)], ip(57): [hw(10)], ip(58): macs}
        seen |= {ip(30 + i): proxies for i in range(12)}
        if flip:
            seen = dict(reversed(seen.items()))
        before = list(macs)
        got = arp(b, seen)
        assert macs == before
        assert b.devices[d.party.id].addrs.keys() == {ip(10), ip(11)}
        return got

    first = run(False)
    assert len(first.findings) == 5
    assert run(True) == first


# ---------------------------------------------------------------- what is new

def test_a_physical_port_has_nowhere_to_record_a_mac():
    b = Book()
    router = b.host("gw-01", hw(1), kind="appliance")
    b.at(router, ip(1), Recorded(None, mac_unknowable=True))
    expect(arp(b, {ip(1): [hw(9)]}), 1, 1, 0)


def test_a_dhcp_device_matches_at_any_address():
    b = Book()
    b.host("pc-01", hw(9)).dhcp = True
    for address in ips(143, 150):
        expect(arp(b, {address: [hw(9)]}), 1, 1, 0)


def _unaddressed_appliance():
    b = Book()
    b.host("sw-core", hw(9), kind="appliance").dhcp = True
    return b


def test_an_appliance_here_with_no_address():
    b = _unaddressed_appliance()
    expect(arp(b, {ip(143): [hw(9)]}), 1, 1, 0)
    expect(arp(b, {ip(57): [hw(9)]}), 1, 0, 0,
           f'address_not_recorded ip=10.20.0.57 mac=[{hw(9)}] device="sw-core" pool="outside"')
    b.pool = None
    expect(arp(b, {ip(143): [hw(9)]}), 1, 0, 0,
           f'address_not_recorded ip=10.20.0.143 mac=[{hw(9)}] device="sw-core" pool="unknown"')


# It may also have an address on this network, its management one aside.
def test_an_appliance_here_with_no_management_address_and_another_one():
    b = _unaddressed_appliance()
    b.at(b.devices[uid("sw-core")], ip(5), Recorded(hw(9)))
    silent = {ip(143): [hw(9)]}, {ip(57): [hw(9)]}
    expect(arp(b, silent[0]), 1, 1, 1)
    expect(arp(b, silent[1]), 1, 0, 0,
           f'address_changed ip=10.20.0.57 mac=[{hw(9)}] device="sw-core" pool="outside" recorded=[10.20.0.5]')
    expect(arp(b, {**silent[0], ip(5): [hw(9)]}), 2, 2, 0)
    expect(arp(b, {**silent[1], ip(5): [hw(9)]}), 2, 1, 0,
           f'additional_address ip=10.20.0.57 mac=[{hw(9)}] device="sw-core" pool="outside"')


# Read a moment later than the devices, or none of the kinds that have a MAC.
@pytest.mark.parametrize("kind", ["host", "appliance", "member"])
@pytest.mark.parametrize("macs", [[hw(1)], [hw(9)], [hw(1), hw(2)]], ids=["unknown", "a device's", "two"])
def test_an_owner_that_is_not_among_the_devices_is_a_match(kind, macs):
    b = Book()
    b.host("pc-01", hw(9))
    b.own(ip(10), kind, "nas-01")
    expect(arp(b, {ip(10): macs}), 1, 1, 0)
    expect(ping(b, [ip(10)]), 1, 1, 0)


@pytest.mark.parametrize("method", ["ARP", "nmap", ""])
def test_another_method_is_refused(method):
    with pytest.raises(KeyError):
        compare(method, [], [], Inventory({}, {}, None, None))


@pytest.mark.parametrize("method", ["arp", "ping"])
def test_no_answers_and_no_targets(method):
    got = compare(method, [], [], Inventory({}, {}, None, None))
    expect(got, 0, 0, 0)
    assert got.leases == 0


# The name, the vendors and the port are what the answer said, a device named or
# not: the page chooses what to show.
def test_name_vendor_and_port():
    b = Book()
    _nas(b)
    b.host("pc-01", hw(9))
    maker = "Example Devices, Inc."
    vendors = {hw(9): maker, hw(0x57): maker, hw(1): maker, hw(0x99): "Not one of the finding"}

    def answer(n, *macs, port=None):
        return Answer(ip(n), macs, vendors, f"host-{n}.lan", port)

    def hints(method, answers, targets=EVERYONE):
        return [(f.kind, f.name, f.vendor, f.port) for f in compare(method, targets, answers, b).findings]

    assert hints("arp", [answer(10, hw(10)), answer(57, hw(0x57)), answer(58, hw(9))]) == [
        ("not_recorded", "host-57.lan", {hw(0x57): maker}, None),
        ("address_not_recorded", "host-58.lan", {hw(9): maker}, None),
    ]
    assert hints("arp", [answer(57, hw(0x57), hw(9))]) == [
        ("ip_conflict", "host-57.lan", {hw(0x57): maker, hw(9): maker}, None),
    ]
    # A line about many addresses only names the lowest: no name.
    assert hints("arp", [answer(50 + i, hw(1)) for i in range(10)]) == [
        ("one_mac_many_addresses", None, {hw(1): maker}, None),
    ]
    b.own(ip(20), "reservation")
    assert hints("ping", [answer(10), answer(20, port=22), answer(57, port=443)]) == [
        ("reserved_in_use", "host-20.lan", {}, 22),
        ("not_recorded", "host-57.lan", {}, 443),
    ]


def test_kinds():
    assert NOTICES == {"one_mac_many_addresses", "every_address_answered", "nothing_answered"}
    assert len(set(KINDS)) == 12

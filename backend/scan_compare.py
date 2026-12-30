"""How what a network scan saw differs from what is recorded (#595).

A pure function: no database, no clock. The rows are those of the two tables of
`docs/superpowers/specs/2026-12-29-network-scanner-design.md`, "Comparison": the
first that applies wins, so their order is behaviour.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from ipaddress import IPv4Address
from typing import Literal, Optional
from uuid import UUID

KINDS = ("not_recorded", "not_recorded_local_mac", "reserved_in_use", "mac_missing", "address_changed",
         "additional_address", "address_not_recorded", "different_device", "ip_conflict",
         "one_mac_many_addresses", "every_address_answered", "nothing_answered")
# About the scan as a whole: it says little about the network.
NOTICES = frozenset(KINDS[-3:])

Method = Literal["arp", "ping"]
Hint = Literal["virtual_machine"]  # or a container

# How many unrecorded addresses one MAC answers on before it is taken for a
# router doing proxy ARP.
PROXY_ADDRESSES = 10

# Something is taken to answer in everybody's place when this much of the
# addresses asked answers (all of a small network, but a reply or two may be
# lost on a larger one) and at least so many of them are nobody's.
ANSWERING_PERCENT = 95
ANSWERING_ADDRESSES = 10


@dataclass
class Party:
    """Who has an address."""

    kind: str  # host, appliance, vip, reservation, gateway, member (of a VPN)
    id: Optional[UUID]
    name: Optional[str]  # of a reservation, what the address is kept for


@dataclass
class Recorded:
    mac: Optional[str]  # of this very address; None = not recorded
    mac_unknowable: bool = False  # there is nowhere to record one


@dataclass
class Device:
    """A host or an appliance with every MAC recorded on it."""

    party: Party
    macs: set[str]
    # A DHCP interface on this network; for an appliance, which can't be on
    # DHCP: it is here, on an address that isn't recorded.
    dhcp: bool
    addrs: dict[IPv4Address, Recorded]  # its addresses on this network


@dataclass
class Inventory:
    """What is recorded about one network. An owner that has MACs is expected
    among the devices; one that isn't (a VPN's member, a host recorded a moment
    after they were read) has its address, and whatever answers there is a
    match."""

    devices: dict[UUID, Device]
    owners: dict[IPv4Address, Party]
    gateway: Optional[IPv4Address]
    pool: Optional[tuple[IPv4Address, IPv4Address]]


@dataclass
class Answer:
    ip: IPv4Address
    macs: tuple[str, ...]  # normalised; none behind a router
    vendors: dict[str, str]  # by MAC
    name: Optional[str]
    port: Optional[int]  # found by TCP, on this port


@dataclass
class Finding:
    kind: str
    ip: Optional[IPv4Address] = None  # none for what is about the whole scan
    macs: list[str] = field(default_factory=list)  # sorted
    name: Optional[str] = None
    vendor: dict[str, str] = field(default_factory=dict)  # by MAC
    port: Optional[int] = None
    pool: Optional[str] = None  # inside, outside, unknown; None = doesn't apply
    hint: Optional[Hint] = None
    devices: list[Party] = field(default_factory=list)  # who the MACs are recorded on
    owner: Optional[Party] = None  # who the address is recorded on, when somebody else
    recorded: list[IPv4Address] = field(default_factory=list)  # where "address_changed" should be
    recorded_in_pool: bool = False  # one of those at least
    count: Optional[int] = None  # addresses, for the findings about many


@dataclass
class Result:
    answered: int = 0
    matched: int = 0
    leases: int = 0  # by ping only: unrecorded addresses inside the DHCP pool
    silent: int = 0  # recorded, asked and not answering
    findings: list[Finding] = field(default_factory=list)


def compare(method: Method, targets: list[IPv4Address], answers: list[Answer], inventory: Inventory) -> Result:
    """How what answered among `targets` differs from `inventory`."""
    by_ip = {a.ip: a for a in answers}
    table = {"arp": _Segment, "ping": _Routed}[method]
    result = table(inventory, targets, by_ip).result()
    result.findings = [_described(f, inventory, by_ip.get(f.ip)) for f in result.findings]
    result.findings.sort(key=lambda f: (f.ip is not None, int(f.ip or 0), f.kind, f.macs))
    return result


def _described(finding: Finding, inventory: Inventory, answer: Optional[Answer]) -> Finding:
    """With where the address is for the DHCP pool, and what the answer says of
    the device: hints, never compared."""
    if finding.ip is None:  # about the whole scan
        return finding
    vendor = {m: answer.vendors[m] for m in finding.macs if m in answer.vendors}
    # A line about many addresses names the lowest: the rest is not about it.
    if finding.count is not None:
        return replace(finding, vendor=vendor)
    return replace(finding, vendor=vendor, name=answer.name, port=answer.port,
                   pool=_pool(inventory, finding.ip),
                   recorded_in_pool=any(_pool(inventory, a) == "inside" for a in finding.recorded))


def _pool(inventory: Inventory, address: IPv4Address) -> str:
    if inventory.pool is None:
        return "unknown"
    start, end = inventory.pool
    return "inside" if start <= address <= end else "outside"


def _is_silent_record(inventory: Inventory, address: IPv4Address) -> bool:
    """Whether a device is expected there, so that its silence says something."""
    owner = inventory.owners.get(address)
    return owner is not None and owner.kind in ("host", "appliance", "vip")


class _Segment:
    """By ARP, on the network's own segment (rows 1 to 15)."""

    def __init__(self, inventory: Inventory, targets: list[IPv4Address], answers: dict[IPv4Address, Answer]):
        self.inv = inventory
        # By probed address, empty = silent.
        self.macs = {a: sorted(set(answers[a].macs)) if a in answers else [] for a in targets}
        self.holders: dict[str, list[Device]] = {}
        for device in inventory.devices.values():
            for mac in device.macs:
                self.holders.setdefault(mac, []).append(device)

    def result(self) -> Result:
        result = Result(findings=self.drop_proxies())
        moved: set[IPv4Address] = set()  # already in an "address_changed"
        for address, macs in self.macs.items():
            if not macs:
                continue
            result.answered += 1
            finding = self.judge(address)
            if finding is None:
                result.matched += 1
                continue
            finding.ip, finding.macs = address, macs
            result.findings.append(finding)
            moved.update(finding.recorded)
        result.silent = sum(
            not macs and address not in moved and _is_silent_record(self.inv, address)
            for address, macs in self.macs.items()
        )
        return result

    def drop_proxies(self) -> list[Finding]:
        """Row 1. A router answering for others says nothing about who is at an
        address, so its MAC only stays where the router itself may be: on its
        own device's addresses, on a VIP, and on the gateway, where a router
        with no MAC recorded, or an old one, is still found."""
        unrecorded: dict[str, list[IPv4Address]] = {}
        for address, macs in self.macs.items():
            if address not in self.inv.owners:
                for mac in macs:
                    unrecorded.setdefault(mac, []).append(address)
        proxies = {m: found for m, found in unrecorded.items() if len(found) >= PROXY_ADDRESSES}

        for address, macs in self.macs.items():
            owner = self.inv.owners.get(address)
            if (owner and owner.kind == "vip") or address == self.inv.gateway:
                continue
            device = self.inv.devices.get(owner.id) if owner else None
            self.macs[address] = [m for m in macs if m not in proxies or (device and m in device.macs)]

        return [
            Finding("one_mac_many_addresses", ip=min(found), macs=[mac],
                    devices=_parties(self.holders.get(mac, [])), count=len(found))
            for mac, found in proxies.items()
        ]

    def judge(self, address: IPv4Address) -> Optional[Finding]:
        """Rows 2 to 15 for an address that answered; None is a match."""
        macs = self.macs[address]
        owner = self.inv.owners.get(address)
        kind = owner.kind if owner else None
        # A VIP's MAC follows the failover, and it is never among the devices.
        if owner and kind not in ("reservation", "gateway") and owner.id not in self.inv.devices:
            return None
        who = self.holders_of_all(macs)
        if not who and len(macs) > 1:
            return _finding("ip_conflict", self.holders_of_any(macs), owner)
        if kind == "reservation":
            return replace(_finding("reserved_in_use", who, owner), hint=None if who else _hint(macs[0]))
        if kind == "gateway":
            return None
        if owner:
            return self.judge_recorded(address, owner, who)
        if who:
            return self.judge_device(address, who)
        return self.judge_unknown(macs[0])

    def judge_recorded(self, address: IPv4Address, owner: Party, who: list[Device]) -> Optional[Finding]:
        """The address is a device's (rows 5 to 8)."""
        device = self.inv.devices[owner.id]
        if any(d is device for d in who):
            return None
        # Not among its addresses: a public address record, with no place for a MAC.
        here = device.addrs.get(address)
        if who or (here and here.mac):
            return _finding("different_device", who, owner)
        if here is None or here.mac_unknowable:
            return None
        return _finding("mac_missing", [], owner)

    def judge_device(self, address: IPv4Address, who: list[Device]) -> Optional[Finding]:
        """Nobody's address, the MAC of recorded devices (rows 10 to 13)."""
        # An appliance with no address recorded is a match only where it may
        # have got one by itself: in the pool.
        if any(d.dhcp and (d.party.kind != "appliance" or _pool(self.inv, address) == "inside") for d in who):
            return None
        addresses = self.addresses(who[0])
        if len(who) > 1 or not addresses:
            return _finding("address_not_recorded", who, None)
        if self.answers(who[0], addresses):
            return _finding("additional_address", who, None)
        return replace(_finding("address_changed", who, None), recorded=addresses)

    def addresses(self, device: Device) -> list[IPv4Address]:
        """All those recorded as the device's on this network: its own, and the
        public address records, which only the owners have."""
        owned = (a for a, owner in self.inv.owners.items() if owner.id == device.party.id)
        return sorted({*device.addrs, *owned})

    def answers(self, device: Device, addresses: list[IPv4Address]) -> bool:
        """The device is at one of its recorded addresses, or at one that wasn't
        probed, where nothing says it isn't."""
        return any(a not in self.macs or not device.macs.isdisjoint(self.macs[a]) for a in addresses)

    def judge_unknown(self, mac: str) -> Finding:
        """Nobody's address, nobody's MAC (rows 14 and 15)."""
        finding = Finding("not_recorded")
        # Locally administered: given by software and not by a maker.
        if int(mac[:2], 16) & 0x02:
            finding.kind = "not_recorded_local_mac"
            finding.hint = _hint(mac)
        return finding

    def holders_of_all(self, macs: list[str]) -> list[Device]:
        """The devices every one of these MACs is recorded on: several MACs of
        one device are that device."""
        return [d for d in self.holders.get(macs[0], []) if d.macs.issuperset(macs)]

    def holders_of_any(self, macs: list[str]) -> list[Device]:
        return list({d.party.id: d for m in macs for d in self.holders.get(m, [])}.values())


def _hint(mac: str) -> Optional[Hint]:
    """What the MAC of a device nobody recorded says it is: QEMU and Docker give
    these; any other made up by software may be a phone's random one."""
    return "virtual_machine" if mac.startswith(("52:54:00", "02:42")) else None


def _finding(kind: str, who: list[Device], owner: Optional[Party]) -> Finding:
    """Names who the MACs are recorded on, and the address's owner unless that
    is the one device already named."""
    if owner and len(who) == 1 and who[0].party.id == owner.id:
        owner = None
    return Finding(kind, devices=_parties(who), owner=owner)


def _parties(devices: list[Device]) -> list[Party]:
    return sorted((d.party for d in devices), key=lambda p: (p.name or "", str(p.id)))


class _Routed:
    """For a network behind a router, where no MAC is seen: it only says which
    addresses answer, a ping or a TCP connection (the spec's second table)."""

    def __init__(self, inventory: Inventory, targets: list[IPv4Address], answers: dict[IPv4Address, Answer]):
        self.inv = inventory
        self.targets = targets
        self.answered = answers.keys() & set(targets)

    def result(self) -> Result:
        result = Result()
        unrecorded: list[Finding] = []
        for address in self.targets:
            if address not in self.answered:
                result.silent += _is_silent_record(self.inv, address)
                continue
            result.answered += 1
            owner = self.inv.owners.get(address)
            if owner and owner.kind == "reservation":
                result.findings.append(Finding("reserved_in_use", ip=address, owner=owner))
            elif owner:
                result.matched += 1
            elif _pool(self.inv, address) == "inside":
                # Maybe a recorded DHCP device: with no MAC nothing tells.
                result.leases += 1
            else:
                unrecorded.append(Finding("not_recorded", ip=address))

        if not self.targets:
            pass
        elif result.answered == 0 or (
            result.answered == 1 and self.inv.gateway in self.answered and result.silent
        ):
            # A firewall or a missing route, more likely than everybody away. A
            # router answers for itself even when it drops what it forwards.
            result.findings.append(Finding("nothing_answered"))
            result.silent = 0
        elif (result.answered * 100 >= len(self.targets) * ANSWERING_PERCENT
              and len(unrecorded) + result.leases >= ANSWERING_ADDRESSES):
            # A firewall or a VPN answering for all, more likely than a full
            # network: the scan says nothing about any single address.
            result.findings = [Finding("every_address_answered", count=result.answered)]
            result.silent = 0
            return result
        result.findings += unrecorded
        return result

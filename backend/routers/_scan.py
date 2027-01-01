"""The last scan of a network as the API answers it (#595): what is recorded,
read once for all the networks asked for, compared with what answered
(`scan_compare.py`), and the one record a correction would change. Worked out
at every read, never stored: a find is gone as soon as its record is right."""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from ipaddress import IPv4Address, IPv4Network, ip_address
from typing import Iterable, Optional
from uuid import UUID

from sqlalchemy import Row, func
from sqlmodel import Session, select

from db_types import ids_in
from dependencies import RequestContext
from models import (
    SCAN_PREFIXES,
    ApplianceAddress,
    AppliancePort,
    Host,
    Interface,
    IpReservation,
    Network,
    NetworkAppliance,
    NetworkScan,
    NetworkScanAnswer,
    NetworkScanIgnore,
    Overlay,
    OverlayMember,
    ScanFinding,
    ScanFix,
    ScanIgnoreRead,
    ScanMac,
    ScanParty,
    ScanRead,
    Vip,
)
from routers._ip_validation import network_allocation
from routers._public_addresses import Recorded as PublicRecord
from routers._public_addresses import load_recorded, owner_kind, public_ips_by_network
from routers._scope import scope_list
from scan_compare import NOTICES, Answer, Device, Finding, Inventory, Party, Recorded, compare
from site_access import everywhere

# ----------------------------------------------------------- what is recorded


@dataclass
class NetworkInventory(Inventory):
    # By device and address: where that address is written, with its MAC.
    records: dict[tuple[UUID, IPv4Address], ScanFix] = field(default_factory=dict)
    # For an access kept to some sites (#742), by device and MAC: an interface
    # it doesn't see, where the device it does see has that MAC.
    unseen: dict[tuple[UUID, str], UUID] = field(default_factory=dict)

    def add(self, device: Device, ip: str, here: Recorded, record: Optional[ScanFix] = None) -> None:
        """An address of a host or an appliance."""
        address = ip_address(ip)
        self.owners.setdefault(address, device.party)
        device.addrs[address] = here
        if record:
            self.records[device.party.id, address] = record


def load_inventories(
    session: Session, ctx: RequestContext, networks: list[Network], answered: dict[UUID, set[str]],
) -> dict[UUID, NetworkInventory]:
    """What is recorded about each network, in the same queries whatever their
    number: call it on a `read_snapshot`, or an owner may be missing. Its devices
    are only those that are on it or have a MAC that `answered` there: a scope
    may have thousands, and hundreds of networks. Who has an address follows the
    priority of `read_network_addresses` (`routers/networks.py`): the first to
    claim it.

    Everything recorded counts, whoever asks (`everywhere`, #742): without what
    an access kept to some sites doesn't see, a device recorded at another one
    would be found as unknown. `site_answers.py` takes the hidden ones out of
    the answer."""
    ids = [n.id for n in networks]
    interfaces = session.exec(everywhere(scope_list(
        select(
            Interface.id, Interface.host_id, Interface.network_id, Interface.ip, Interface.mac,
            Interface.addressing, Host.hostname,
        ).join(Host, Host.id == Interface.host_id), Interface, ctx,
    ))).all()
    appliances = session.exec(everywhere(scope_list(
        select(
            NetworkAppliance.id, NetworkAppliance.name, NetworkAppliance.management_network_id,
            NetworkAppliance.management_ip, NetworkAppliance.management_mac, NetworkAppliance.virtual,
        ), NetworkAppliance, ctx,
    ))).all()
    ports = {p.id: p for p in session.exec(everywhere(
        scope_list(select(AppliancePort.id, AppliancePort.appliance_id, AppliancePort.mac), AppliancePort, ctx)
    )).all()}

    # A MAC is its device's, whatever network it is recorded on.
    parties: dict[UUID, Party] = {}
    macs: dict[UUID, set[str]] = defaultdict(set)
    for i in interfaces:
        parties[i.host_id] = Party("host", i.host_id, i.hostname)
        macs[i.host_id].add(i.mac)
    for a in appliances:
        parties[a.id] = Party("appliance", a.id, a.name)
        macs[a.id].add(a.management_mac)
    for p in ports.values():
        macs[p.appliance_id].add(p.mac)
    having: dict[str, list[UUID]] = defaultdict(list)
    for party_id, recorded in macs.items():
        recorded.discard(None)
        for mac in recorded:
            having[mac].append(party_id)

    out = {
        n.id: NetworkInventory(
            devices={}, owners={},
            gateway=ip_address(n.gateway) if n.gateway else None,
            pool=(ip_address(n.dhcp_start), ip_address(n.dhcp_end)) if n.dhcp_start and n.dhcp_end else None,
        )
        for n in networks
    }
    if ctx.sites is not None:
        heard = set().union(*answered.values())
        on = [i for i in interfaces if i.mac in heard]
        seen = set(session.exec(select(Interface.id).where(ids_in(session, Interface.id, [i.id for i in on]))).all())
        unseen = {(i.host_id, i.mac): i.id for i in on if i.id not in seen}
        for i in on:
            if i.id in seen:
                unseen.pop((i.host_id, i.mac), None)
        for inventory in out.values():
            inventory.unseen = unseen

    def device(inventory: NetworkInventory, party_id: UUID) -> Device:
        if (found := inventory.devices.get(party_id)) is None:
            found = inventory.devices[party_id] = Device(parties[party_id], macs[party_id], dhcp=False, addrs={})
        return found

    # A MAC may be recorded on several devices.
    for network_id, inventory in out.items():
        for mac in answered.get(network_id, ()):
            for party_id in having.get(mac, ()):
                device(inventory, party_id)
    for i in interfaces:
        if (inventory := out.get(i.network_id)) is None:
            continue
        here = device(inventory, i.host_id)
        if i.addressing == "dhcp":
            here.dhcp = True
        if i.ip:
            record = ScanFix(kind="interface", id=i.id, addressing=i.addressing)
            inventory.add(here, i.ip, Recorded(i.mac), record)
    vips = {}
    for v in session.exec(everywhere(
        scope_list(select(Vip.id, Vip.hostname, Vip.network_id, Vip.ip), Vip, ctx)
    )).all():
        vips[v.id] = Party("vip", v.id, v.hostname)
        if v.network_id in out and v.ip:
            out[v.network_id].owners.setdefault(ip_address(v.ip), vips[v.id])
    for a in appliances:
        if (inventory := out.get(a.management_network_id)) is None:
            continue
        here = device(inventory, a.id)
        if a.management_ip:
            inventory.add(here, a.management_ip, Recorded(a.management_mac), ScanFix(kind="appliance", id=a.id))
        else:
            here.dhcp = True
    virtual = {a.id for a in appliances if a.virtual}
    for x in session.exec(everywhere(
        select(ApplianceAddress.appliance_id, ApplianceAddress.network_id, ApplianceAddress.ip, ApplianceAddress.port_id)
        .where(ids_in(session, ApplianceAddress.network_id, ids))
    )).all():
        mac = ports[x.port_id].mac if x.port_id else None
        # Only a virtual appliance's port takes a MAC.
        port = None
        if x.port_id and x.appliance_id in virtual:
            port = ScanFix(kind="port", id=x.port_id, appliance_id=x.appliance_id)
        inventory = out[x.network_id]
        inventory.add(
            device(inventory, x.appliance_id), x.ip, Recorded(mac, mac_unknowable=mac is None and port is None), port,
        )
    for network_id, ip, member_id, name in session.exec(everywhere(
        select(Overlay.network_id, OverlayMember.overlay_ip, OverlayMember.id, OverlayMember.name)
        .join(Overlay, Overlay.id == OverlayMember.overlay_id)
        .where(
            ids_in(session, Overlay.network_id, ids), OverlayMember.host_id.is_(None),
            OverlayMember.overlay_ip.is_not(None),
        )
    )).all():
        out[network_id].owners.setdefault(ip_address(ip), Party("member", member_id, name))
    for r in session.exec(select(IpReservation).where(ids_in(session, IpReservation.network_id, ids))).all():
        out[r.network_id].owners.setdefault(ip_address(r.ip), Party("reservation", r.id, r.note))

    hosts = {i.id: i.host_id for i in interfaces}

    def holder(r: PublicRecord) -> Party:
        """Whose a public address is: `_public_address_row`, without a query."""
        kind, row = owner_kind(r), r.row
        if kind == "reservation":
            return Party(kind, None, row.description)
        if kind == "vip":
            return vips[row.vip_id]
        if kind == "host":
            return parties[hosts[row.interface_id] if row.interface_id else r.line.host.id]
        if row.port_id:
            return parties[ports[row.port_id].appliance_id]
        return parties[row.appliance_id or r.line.appliance.id]

    public = public_ips_by_network(load_recorded(session, ctx), networks)
    for n in networks:
        inventory = out[n.id]
        for ip, r in public[n.id].items():
            if (address := ip_address(ip)) != inventory.gateway:
                owner = inventory.owners.setdefault(address, holder(r))
                if owner.id in parties:
                    device(inventory, owner.id)
        if inventory.gateway:
            inventory.owners.setdefault(inventory.gateway, Party("gateway", None, None))
        # The network's own address and the broadcast are nobody's.
        for ip in network_allocation(n, set()).endpoints:
            inventory.owners.pop(ip_address(ip), None)
    return out


# ------------------------------------------------------------------ the scans


def _after(scan: NetworkScan, least: timedelta, intervals: int) -> datetime:
    return scan.scanned_at + max(least, timedelta(seconds=intervals * (scan.interval_seconds or 0)))


def _last_scans(session: Session, networks: list[Network]) -> dict[UUID, NetworkScan]:
    """One too old is none: its scanner was removed."""
    now = datetime.now(timezone.utc)
    return {
        scan.network_id: scan
        for scan in session.exec(
            select(NetworkScan).where(ids_in(session, NetworkScan.network_id, [n.id for n in networks]))
        ).all()
        if now <= _after(scan, timedelta(days=30), 3)
    }


def _is_of(network: Network, ips: Iterable[str]) -> bool:
    """Not when all that answered is outside the subnet: the network was given
    another one since, and the scan says nothing of it."""
    subnet, ips = IPv4Network(network.subnet), list(ips)
    return not ips or any(IPv4Address(ip) in subnet for ip in ips)


def load_scans(session: Session, networks: Iterable[Network]) -> dict[UUID, tuple[NetworkScan, list[Row]]]:
    """The networks' last scans that still say something, each with its answers."""
    networks = list(networks)
    scans = _last_scans(session, networks)
    answers: dict[UUID, list[Row]] = defaultdict(list)
    for a in session.exec(  # the columns: a /20 may have 4,094 answers
        select(
            NetworkScanAnswer.network_id, NetworkScanAnswer.ip, NetworkScanAnswer.macs, NetworkScanAnswer.name,
            NetworkScanAnswer.port,
        ).where(ids_in(session, NetworkScanAnswer.network_id, scans))
    ).all():
        answers[a.network_id].append(a)
    return {
        n.id: (scans[n.id], answers[n.id]) for n in networks
        if n.id in scans and _is_of(n, (a.ip for a in answers[n.id]))
    }


def answered_ips(session: Session, ctx: RequestContext, networks: list[Network]) -> dict[UUID, set[str]]:
    """The addresses that answered each network's last scan: what `next-ip`
    offers last. None of them for a token that can't read what the scans find:
    the address it is given would tell."""
    if ctx.limits is not None and not ctx.limits.has("scans.findings"):
        return {}
    scans = _last_scans(session, networks)
    # Asked with the usage of every network: one row each, never one an answer.
    answered = {
        network_id: ips.split(",") for network_id, ips in session.exec(
            select(NetworkScanAnswer.network_id, func.aggregate_strings(NetworkScanAnswer.ip, ","))
            .where(ids_in(session, NetworkScanAnswer.network_id, scans)).group_by(NetworkScanAnswer.network_id)
        ).all()
    }
    return {n.id: set(answered[n.id]) for n in networks if n.id in answered and _is_of(n, answered[n.id])}


def _targets(network: Network, scan: NetworkScan) -> list[IPv4Address]:
    """The addresses that were asked, of those the network has now. None when
    it was given a larger subnet than any scan is of."""
    subnet = IPv4Network(network.subnet)
    if subnet.prefixlen < min(SCAN_PREFIXES):
        return []
    first, last = int(subnet.network_address), int(subnet.broadcast_address)
    excluded: set[int] = set()
    for e in map(IPv4Network, scan.excluded):
        excluded.update(range(max(first, int(e.network_address)), min(last, int(e.broadcast_address)) + 1))
    return [a for a in subnet.hosts() if int(a) not in excluded]


def _owners_by_mac(answers: list[Answer], inventory: NetworkInventory) -> dict[str, set[Optional[UUID]]]:
    """Whose the recorded addresses are that each MAC answered at. Not a VIP's:
    it answers with the MAC of the device that holds it."""
    out: dict[str, set[Optional[UUID]]] = defaultdict(set)
    for answer in answers:
        owner = inventory.owners.get(answer.ip)
        if owner and owner.kind != "vip":
            for mac in answer.macs:
                out[mac].add(owner.id)
    return out


def _fix(
    finding: Finding, inventory: NetworkInventory, owners: dict[str, set[Optional[UUID]]],
) -> Optional[ScanFix]:
    """The one record that a correction would change; None when there isn't
    exactly one."""
    if finding.kind == "mac_missing":
        # Somebody else's address too: a router doing proxy ARP, or machines
        # behind one MAC. Whose it is isn't known.
        if any(owners[mac] != {finding.owner.id} for mac in finding.macs):
            return None
        return inventory.records.get((finding.owner.id, finding.ip))
    if finding.kind != "address_changed" or len(finding.recorded) != 1:
        return None
    device, address = finding.devices[0].id, finding.recorded[0]
    record = inventory.records.get((device, address))
    # The device answered with the MAC of another of its interfaces, or this one
    # has none: its address may still be right.
    if record is None or inventory.devices[device].addrs[address].mac not in finding.macs:
        return None
    # A further address of an appliance is one of a set; its management one
    # can't say that it is a lease.
    if record.kind == "port" or (record.kind == "appliance" and finding.pool == "inside"):
        return None
    return record


# Listed whatever is ignored: somebody is on an address that belongs to
# somebody else, or the scan as a whole says little about the network.
_ALWAYS_LISTED = NOTICES | {"ip_conflict", "different_device"}
_UNKNOWN = frozenset({"not_recorded", "not_recorded_local_mac"})


def _listed(findings: list[Finding], network: Network, ignored: list[ScanIgnoreRead]) -> tuple[list[Finding], int]:
    """What is left of the findings without what somebody chose not to be told
    about, and how many `scan_ignores_pool` left out."""
    devices = {i.mac or i.ip for i in ignored}
    # By every MAC that answered, by the address where none is seen.
    left = [
        f for f in findings
        if f.kind in _ALWAYS_LISTED or not devices.issuperset(f.macs or [str(f.ip)])
    ]
    if not network.scan_ignores_pool:
        return left, 0
    listed = [f for f in left if f.kind not in _UNKNOWN or f.pool != "inside"]
    return listed, len(left) - len(listed)


def _party(party: Party) -> ScanParty:
    return ScanParty(kind=party.kind, id=party.id, name=party.name)


def _device(party: Party, finding: Finding, inventory: NetworkInventory) -> ScanParty:
    """A device that the MACs say it is. Where those of them that are its own
    are only on interfaces that the caller doesn't see, naming it would tell
    their MAC: it goes under such an interface's id, and `site_answers.py` takes
    it out like any hidden record. Another device's MAC at the same address (an
    `ip_conflict`) changes nothing."""
    own = [mac for mac in finding.macs if mac in inventory.devices[party.id].macs]
    unseen = [inventory.unseen.get((party.id, mac)) for mac in own]
    if unseen and all(unseen):
        return ScanParty(kind=party.kind, id=unseen[0], name=None)
    return _party(party)


def _finding(
    finding: Finding, inventory: NetworkInventory, owners: dict[str, set[Optional[UUID]]],
) -> ScanFinding:
    return ScanFinding(
        kind=finding.kind,
        ip=finding.ip and str(finding.ip),
        macs=[ScanMac(mac=mac, vendor=finding.vendor.get(mac)) for mac in finding.macs],
        name=finding.name,
        port=finding.port,
        pool=finding.pool,
        hint=finding.hint,
        devices=[_device(d, finding, inventory) for d in finding.devices],
        owner=finding.owner and _party(finding.owner),
        recorded=[str(a) for a in finding.recorded],
        recorded_in_pool=finding.recorded_in_pool,
        count=finding.count,
        fix=_fix(finding, inventory, owners),
    )


def scan_reads(session: Session, ctx: RequestContext, networks: list[Network]) -> list[ScanRead]:
    """The networks that have a scan, in the order they are given. It ends the
    caller's `read_snapshot`: what was read is detached."""
    scans = load_scans(session, networks)
    networks = [n for n in networks if n.id in scans]
    if not networks:
        return []
    answers = {
        network_id: [
            Answer(
                ip=IPv4Address(a.ip), macs=tuple(m["mac"] for m in a.macs),
                vendors={m["mac"]: m["vendor"] for m in a.macs if m["vendor"]}, name=a.name, port=a.port,
            ) for a in seen
        ] for network_id, (_, seen) in scans.items()
    }
    ignored: dict[UUID, list[ScanIgnoreRead]] = defaultdict(list)
    for i in session.exec(
        select(NetworkScanIgnore).where(ids_in(session, NetworkScanIgnore.network_id, scans))
        .order_by(NetworkScanIgnore.created_at, NetworkScanIgnore.id)
    ).all():
        ignored[i.network_id].append(ScanIgnoreRead.model_validate(i, from_attributes=True))
    answered = {network_id: {mac for a in seen for mac in a.macs} for network_id, seen in answers.items()}
    inventories = load_inventories(session, ctx, networks, answered)
    session.close()  # on SQLite a write waits for the snapshot: not for the comparison too

    out = []
    for n in networks:
        (scan, _), inventory = scans[n.id], inventories[n.id]
        result = compare(scan.method, _targets(n, scan), answers[n.id], inventory)
        findings, pool_hidden = _listed(result.findings, n, ignored[n.id])
        owners = _owners_by_mac(answers[n.id], inventory)
        out.append(ScanRead(
            network_id=n.id, subnet=n.subnet, site_id=n.site_id, method=scan.method,
            scanned_at=scan.scanned_at, stale_at=_after(scan, timedelta(hours=24), 2),
            answered=result.answered, matched=result.matched, leases=result.leases, silent=result.silent,
            differences=sum(f.kind not in NOTICES for f in findings),
            pool_hidden=pool_hidden, ignored=ignored[n.id],
            findings=[_finding(f, inventory, owners) for f in findings],
        ))
    return out

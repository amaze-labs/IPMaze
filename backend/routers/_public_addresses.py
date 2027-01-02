"""The rules of the public addresses (#610), once: where a recorded address
comes in, who has it, and what a write on a line, an interface, a VIP or the
address itself does to the others.

An address is recorded once per site, and it is a used address of the site's
networks: both are checked here, under locks, because a line's site is
derived and no database constraint can say it. What a later edit of something
else leaves behind (an appliance moved to another site) is never judged.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Generic, Iterable, Iterator, Optional, TypeVar
from uuid import UUID

from sqlalchemy import or_
from sqlmodel import Session, select

from api_errors import ApiError, api_error
from db_lock import lock_row
from db_types import ids_in
from models import (
    CLOUD_ADDRESS_KINDS,
    NETWORK_KIND_MESH,
    ApplianceAddress,
    AppliancePort,
    Host,
    Interface,
    IpReservation,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    PublicAddress,
    Site,
    Uplink,
    UplinkRead,
    UplinkWrite,
    Vip,
    parse_public_address,
    split_public_address,
)
from routers._in_line import load_paths, read_path, set_path
from routers._host_site import hosts_maybe_at, load_host_sites, load_router_line_sites
from routers._iface_label import interface_label
from routers._port_name import load_unnumbered_indexes, port_name
from routers._router_pair import vip_router_ids

# The lines of a site, the main one first.
UPLINK_ROLE_ORDER = {"primary": 0, "balanced": 1, "failover": 2}

# Whose list `set_machine_addresses` writes, and the column that says so.
Machine = Interface | Vip | NetworkAppliance
_HOLDER_COLUMN = {Interface: "interface_id", Vip: "vip_id", NetworkAppliance: "appliance_id"}

_BITS = {4: 32, 6: 128}  # the length of an address, by IP version
T = TypeVar("T")


# ---------------------------------------------------------------------
#  Reading
# ---------------------------------------------------------------------

def address_sort_key(address: str) -> tuple:
    """By value: IPv4 first, a subnet before what is inside it. What isn't an
    address (an upgrade keeps it) goes last. It is (version, first address,
    prefix length, ""), an IP one longer than any prefix: what `Subnets`
    looks up."""
    value = parse_public_address(address)
    if value is None:
        return (9, 0, 0, address)
    if hasattr(value, "network_address"):
        return (value.version, int(value.network_address), value.prefixlen, "")
    return (value.version, int(value), value.max_prefixlen + 1, "")


def contains(outer: str, inner: str) -> bool:
    """`outer` is a subnet that holds `inner`, an IP or a smaller subnet."""
    a, b = parse_public_address(outer), parse_public_address(inner)
    if a is None or b is None or a.version != b.version or not hasattr(a, "network_address"):
        return False
    return a != b and (b.subnet_of(a) if hasattr(b, "network_address") else b in a)


class Subnets(Generic[T]):
    """What contains an address, looked up by the prefix lengths there are
    instead of compared with every subnet: a scope may have any number of
    both. Keys are `address_sort_key`s, so each value is parsed once; a key
    that is no subnet contains nothing."""

    def __init__(self, items: Iterable[tuple[tuple, T]] = ()):
        self._items: dict[tuple, list[T]] = {}
        self._lengths: dict[int, list[int]] = {}  # by version, the narrowest first
        for key, item in items:
            self.add(key, item)

    def add(self, key: tuple, item: T) -> None:
        version, start, length, _ = key
        if length > _BITS.get(version, -1):
            return
        self._items.setdefault((version, length, start), []).append(item)
        lengths = self._lengths.setdefault(version, [])
        if length not in lengths:
            lengths.append(length)
            lengths.sort(reverse=True)

    def around(self, key: tuple, *, itself: bool = False) -> Iterator[T]:
        """The narrowest first; `itself`: an equal subnet too."""
        version, start, own, _ = key
        for length in self._lengths.get(version, ()):
            if length < own or (itself and length == own):
                rest = _BITS[version] - length
                yield from self._items.get((version, length, start >> rest << rest), ())


@dataclass(frozen=True)
class Line:
    """An Internet line with its router: an appliance's WAN port, or an
    interface of a host connected directly."""
    uplink: Uplink
    site_id: Optional[UUID]
    appliance: Optional[NetworkAppliance] = None
    port: Optional[AppliancePort] = None
    host: Optional[Host] = None
    interface: Optional[Interface] = None

    @property
    def sort_key(self) -> tuple:
        """An appliance's lines are the site's; a host's own one (#597) comes
        after them, whatever its role."""
        router = self.appliance.name if self.appliance else self.host.hostname
        place = self.port.number if self.port else self.interface.name or ""
        return (
            self.appliance is None, UPLINK_ROLE_ORDER.get(self.uplink.role, 9), router,
            str(place).rjust(6, "0"), str(self.uplink.id),
        )


@dataclass(frozen=True)
class Recorded:
    row: PublicAddress
    line: Optional[Line]
    site_id: Optional[UUID]

    @property
    def held(self) -> bool:
        return self.holder_id is not None

    @property
    def holder_id(self) -> Optional[UUID]:
        """The interface, the VIP, the appliance's port or the cloud component
        that has it."""
        return self.row.interface_id or self.row.vip_id or self.row.port_id or self.row.appliance_id

    @property
    def sort_key(self) -> tuple:
        """The one order (spec §4): the lines, an appliance's first, then by
        role, what their router has before what machines have; then what is on
        no line, assigned first."""
        if self.line is not None:
            return (0, self.line.sort_key, self.held, address_sort_key(self.row.address), str(self.row.id))
        return (1, (), not self.held, address_sort_key(self.row.address), str(self.row.id))


def load_lines(session: Session, uplinks: Iterable[Uplink]) -> dict[UUID, Line]:
    """Each line with its router and the site it is at."""
    uplinks = list(uplinks)
    port_ids = {u.port_id for u in uplinks if u.port_id is not None}
    interface_ids = {u.interface_id for u in uplinks if u.interface_id is not None}
    ports = {p.id: (p, a) for p, a in session.exec(
        select(AppliancePort, NetworkAppliance)
        .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
        .where(ids_in(session, AppliancePort.id, port_ids))
    ).all()} if port_ids else {}
    interfaces = {i.id: (i, h) for i, h in session.exec(
        select(Interface, Host)
        .join(Host, Host.id == Interface.host_id)
        .where(ids_in(session, Interface.id, interface_ids))
    ).all()} if interface_ids else {}
    line_sites = load_router_line_sites(session, [i for i, _ in interfaces.values()])
    out: dict[UUID, Line] = {}
    for u in uplinks:
        if u.port_id in ports:
            port, appliance = ports[u.port_id]
            out[u.id] = Line(u, appliance.site_id, appliance=appliance, port=port)
        elif u.interface_id in interfaces:
            interface, host = interfaces[u.interface_id]
            out[u.id] = Line(u, line_sites[interface.id], host=host, interface=interface)
    return out


def _in_scope(stmt, model, owner: Any):
    """`scope_list` for anything that has an owner: the caller's context, or
    a row (`find_ip_collision_in_network` has no context)."""
    if owner.tenant_id is None:
        return stmt.where(model.user_id == owner.user_id, model.tenant_id.is_(None))
    return stmt.where(model.tenant_id == owner.tenant_id)


def load_recorded(session: Session, owner: Any, *where: Any) -> list[Recorded]:
    """The addresses of a scope, each with its line and its site, in the one
    order. Read again from the database: they are looked at under a lock."""
    rows = session.exec(
        _in_scope(select(PublicAddress), PublicAddress, owner).where(*where)
        .execution_options(populate_existing=True)
    ).all()
    line_ids = {r.uplink_id for r in rows if r.uplink_id is not None}
    lines = load_lines(
        session, session.exec(select(Uplink).where(ids_in(session, Uplink.id, line_ids))).all()
    ) if line_ids else {}
    out = [
        Recorded(r, lines.get(r.uplink_id), r.site_id if r.uplink_id is None else lines[r.uplink_id].site_id)
        for r in rows if r.uplink_id is None or r.uplink_id in lines
    ]
    return sorted(out, key=lambda r: r.sort_key)


def come_in_at(session: Session, site_ids: Iterable[UUID]) -> Any:
    """The condition on PublicAddress for what comes in at these sites, with a
    few of others (#754: a line of a host that turns out to be elsewhere);
    `Recorded.site_id` then says which."""
    site_ids = set(site_ids)
    lines = select(Uplink.id).join(AppliancePort, AppliancePort.id == Uplink.port_id).join(
        NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id
    ).where(ids_in(session, NetworkAppliance.site_id, site_ids))
    own_lines = select(Uplink.id).join(Interface, Interface.id == Uplink.interface_id).where(
        ids_in(session, Interface.host_id, hosts_maybe_at(session, site_ids))
    )
    return or_(
        ids_in(session, PublicAddress.site_id, site_ids), PublicAddress.uplink_id.in_(lines),
        PublicAddress.uplink_id.in_(own_lines),
    )


def addresses_by_site(session: Session, owner: Any) -> dict[UUID, list[str]]:
    """`SiteRead.public_addresses`: each value once, the main line's first."""
    out: dict[UUID, dict[str, None]] = defaultdict(dict)
    for r in load_recorded(session, owner):
        if r.site_id is not None:
            out[r.site_id][r.row.address] = None
    return {site_id: list(values) for site_id, values in out.items()}


def addresses_by(session: Session, column: Any, ids: Iterable[UUID]) -> dict[UUID, list[str]]:
    """The values by the line, the interface, the VIP or the cloud component
    they are on: `column` is that column of PublicAddress."""
    ids = list(ids)
    out: dict[UUID, list[tuple]] = defaultdict(list)
    if ids:
        for key, address, *holder in session.exec(
            select(
                column, PublicAddress.address, PublicAddress.interface_id, PublicAddress.vip_id,
                PublicAddress.port_id, PublicAddress.appliance_id,
            ).where(ids_in(session, column, ids))
        ).all():
            # On a line, what its router has comes first: it is the line's address.
            held = column.key == "uplink_id" and any(h is not None for h in holder)
            out[key].append((held, address_sort_key(address), address))
    return {key: list(dict.fromkeys(a for _, _, a in sorted(rows))) for key, rows in out.items()}


def uplink_reads(session: Session, uplinks: Iterable[Uplink]) -> list[UplinkRead]:
    uplinks = list(uplinks)
    addresses = addresses_by(session, PublicAddress.uplink_id, [u.id for u in uplinks])
    paths = load_paths(session, Uplink, [u.id for u in uplinks])
    return [
        UplinkRead.model_validate(u, from_attributes=True, update={
            "public_addresses": addresses.get(u.id, []),
            "public_address": next(iter(addresses.get(u.id, [])), None),
            "path": read_path(paths.get(u.id, [])),
        })
        for u in uplinks
    ]


def owner_kind(r: Recorded) -> str:
    """Whose a recorded address counts as, in the kinds a network has."""
    if r.row.interface_id is not None:
        return "host"
    if r.row.vip_id is not None:
        return "vip"
    if r.row.port_id is not None or r.row.appliance_id is not None:
        return "appliance"
    if r.line is not None:
        return "appliance" if r.line.appliance is not None else "host"
    return "reservation"


def public_ips_by_network(
    recorded: Iterable[Recorded], networks: Iterable[Network]
) -> dict[UUID, dict[str, Recorded]]:
    """The recorded IPs that are addresses of each network: inside it, and
    come in at its site. The one rule every count of used addresses reads."""
    out: dict[UUID, dict[str, Recorded]] = {}
    at_site: dict[UUID, Subnets[UUID]] = defaultdict(Subnets)
    for n in networks:
        out[n.id] = {}
        if n.site_id is not None and n.kind != NETWORK_KIND_MESH:
            at_site[n.site_id].add(address_sort_key(n.subnet), n.id)
    for r in recorded:
        if r.site_id not in at_site or "/" in r.row.address:
            continue
        for network_id in at_site[r.site_id].around(address_sort_key(r.row.address)):
            ips = out[network_id]
            # Recorded twice (one moved here with its appliance), somebody's wins.
            if r.row.address not in ips or (r.held and not ips[r.row.address].held):
                ips[r.row.address] = r
    return out


def used_public_ips(recorded: Iterable[Recorded], network: Network) -> dict[str, Recorded]:
    """`public_ips_by_network` for one."""
    return public_ips_by_network(recorded, [network])[network.id]


# ---------------------------------------------------------------------
#  Who has it
# ---------------------------------------------------------------------

@dataclass(frozen=True)
class Taker:
    """Who writes an address as its own: an interface (none yet on a create,
    its host always), a VIP (its network and its routers always) or an appliance. Nothing set: nobody (a
    reservation)."""
    interface_id: Optional[UUID] = None
    host_id: Optional[UUID] = None
    vip_id: Optional[UUID] = None
    vip_network_id: Optional[UUID] = None
    vip_routers: frozenset[UUID] = frozenset()
    appliance_id: Optional[UUID] = None


def _owns(session: Session, r: Recorded, who: Taker) -> bool:
    """Whether `who` is the owner of the recorded address: whoever it is set
    on, else its line's router with the VIPs recorded on it (#664)."""
    if r.row.interface_id is not None:
        return who.interface_id == r.row.interface_id
    if r.row.vip_id is not None:
        return who.vip_id == r.row.vip_id
    if r.row.port_id is not None:
        return who.appliance_id is not None and who.appliance_id == session.get(AppliancePort, r.row.port_id).appliance_id
    if r.row.appliance_id is not None:
        return who.appliance_id == r.row.appliance_id
    if r.line is None:
        return False
    if r.line.appliance is not None:
        return who.appliance_id == r.line.appliance.id or r.line.appliance.id in who.vip_routers
    if who.host_id is not None:
        return who.host_id == r.line.host.id
    return who.vip_network_id is not None and who.vip_network_id == r.line.interface.network_id


def _interface_name(session: Session, interface: Interface) -> str:
    network = session.get(Network, interface.network_id) if interface.network_id else None
    return interface_label(interface, network)


def _port_name(session: Session, appliance: NetworkAppliance, port: AppliancePort) -> str:
    return port_name(port, appliance.kind, load_unnumbered_indexes(session, [appliance.id]).get(port.id))


def _line_name(session: Session, line: Line) -> str:
    """The carrier, else the router and the port."""
    if line.uplink.carrier:
        return line.uplink.carrier
    if line.host is not None:
        return f"{line.host.hostname} {_interface_name(session, line.interface)}"
    return f"{line.appliance.name} {_port_name(session, line.appliance, line.port)}"


def _on_other_line(session: Session, r: Recorded) -> ApiError:
    return api_error("public_address_on_line", address=r.row.address, line=_line_name(session, r.line))


def _on_other_machine(session: Session, r: Recorded) -> ApiError:
    if r.row.vip_id is not None:
        return api_error("public_address_on_vip", address=r.row.address, vip=session.get(Vip, r.row.vip_id).hostname)
    if r.row.port_id is not None:
        port = session.get(AppliancePort, r.row.port_id)
        appliance = session.get(NetworkAppliance, port.appliance_id)
        return api_error(
            "public_address_on_port", address=r.row.address,
            appliance=appliance.name, port=_port_name(session, appliance, port),
        )
    if r.row.appliance_id is not None:
        return api_error(
            "public_address_on_appliance", address=r.row.address,
            appliance=session.get(NetworkAppliance, r.row.appliance_id).name,
        )
    interface = session.get(Interface, r.row.interface_id)
    return api_error(
        "public_address_on_interface", address=r.row.address,
        host=session.get(Host, interface.host_id).hostname, interface=_interface_name(session, interface),
    )


def public_address_conflict(
    session: Session, network_id: Any, ip: str, who: Taker, claims: Iterable[str] = ()
) -> Optional[ApiError]:
    """The half of `find_ip_collision_in_network` about the recorded public
    addresses; it holds the network. `claims`: the public addresses the same
    request gives `who`, about to be its own."""
    network = session.get(Network, network_id)
    if network is None:
        return None
    r = used_public_ips(load_recorded(session, network, PublicAddress.address == ip), network).get(ip)
    if r is None or _owns(session, r, who):
        return None
    machine = who.host_id is not None or who.vip_network_id is not None
    if machine and not r.held and (r.line is None or ip in claims):
        return None  # nobody's: it becomes theirs (`take_own_ip`, `set_machine_addresses`)
    return api_error("ip_used_by_public_address", ip=ip)


def _own_ip_owner(session: Session, r: Recorded, networks: Subnets[Network]) -> Optional[ApiError]:
    """The other half: a recorded IP that is already the own address of
    something else in a network of its site (`networks`, `_site_networks`).
    The reservation on it is used up, like by any owner."""
    ip = r.row.address
    if "/" in ip:
        return None
    for network in sorted(networks.around(address_sort_key(ip)), key=lambda n: n.id):
        lock_row(session, Network, network.id)
        for i in session.exec(select(Interface).where(Interface.network_id == network.id, Interface.ip == ip)).all():
            if not _owns(session, r, Taker(interface_id=i.id, host_id=i.host_id)):
                return api_error("ip_used_by_interface", ip=ip)
        for v in session.exec(select(Vip).where(Vip.network_id == network.id, Vip.ip == ip)).all():
            routers = frozenset(vip_router_ids(session, [v.id])[v.id])
            if not _owns(session, r, Taker(vip_id=v.id, vip_network_id=v.network_id, vip_routers=routers)):
                return api_error("ip_used_by_vip", ip=ip)
        for a in session.exec(select(NetworkAppliance).where(
            NetworkAppliance.management_network_id == network.id, NetworkAppliance.management_ip == ip,
        )).all():
            if not _owns(session, r, Taker(appliance_id=a.id)):
                return api_error("ip_used_by_appliance", ip=ip)
        further = session.get(ApplianceAddress, (network.id, ip))
        if further is not None and not _owns(session, r, Taker(appliance_id=further.appliance_id)):
            return api_error("ip_used_by_appliance", ip=ip)
        if session.exec(
            select(OverlayMember.id).join(Overlay, Overlay.id == OverlayMember.overlay_id).where(
                Overlay.network_id == network.id, OverlayMember.host_id.is_(None), OverlayMember.overlay_ip == ip,
            )
        ).first() is not None:
            return api_error("ip_used_by_overlay_member", ip=ip)
        for reservation in session.exec(select(IpReservation).where(
            IpReservation.network_id == network.id, IpReservation.ip == ip,
        )).all():
            session.delete(reservation)
    return None


def _site_networks(session: Session, site_id: Optional[UUID]) -> Subnets[Network]:
    """A site's networks, to look up the ones an IP is an address of."""
    if site_id is None:
        return Subnets()
    networks = session.exec(select(Network).where(Network.site_id == site_id)).all()
    return Subnets((address_sort_key(n.subnet), n) for n in networks)


# ---------------------------------------------------------------------
#  Holding
# ---------------------------------------------------------------------

def hold_places(
    session: Session, site_ids: Iterable[Optional[UUID]], values: Iterable[str] = (),
    uplink_ids: Iterable[Optional[UUID]] = (), network_ids: Iterable[Optional[UUID]] = (),
) -> None:
    """Hold where addresses are about to be written, BEFORE reading what is
    there: the sites ("once per site"), a line whose router has none, and
    the sites' networks these values are addresses of, with the ones the
    request holds anyway (`network_ids`). In the one order (the
    sites, then the networks, by id), so it comes before any network, host
    or interface the request holds."""
    sites = sorted({s for s in site_ids if s is not None})
    for site_id in sites:
        lock_row(session, Site, site_id, key_share=True)
    for uplink_id in sorted({u for u in uplink_ids if u is not None}):
        lock_row(session, Uplink, uplink_id, key_share=True)
    for network_id in sorted({n for n in network_ids if n is not None} | networks_around(session, sites, values)):
        lock_row(session, Network, network_id)


def networks_around(session: Session, site_ids: Iterable[UUID], values: Iterable[str]) -> set[UUID]:
    """The sites' networks that one of these IPs is an address of."""
    ips = [address_sort_key(v) for v in values if "/" not in v]
    out: set[UUID] = set()
    for site_id in site_ids if ips else ():
        at_site = _site_networks(session, site_id)
        out |= {n.id for ip in ips for n in at_site.around(ip)}
    return out


def machine_site(session: Session, network_id: Optional[UUID], host_id: Optional[UUID]) -> Optional[UUID]:
    """Where an interface or a VIP is: its network's site, else its host's
    derived one."""
    network = session.get(Network, network_id) if network_id is not None else None
    if network is not None and network.site_id is not None:
        return network.site_id
    return load_host_sites(session, [host_id]).get(host_id) if host_id is not None else None


# ---------------------------------------------------------------------
#  Writing
# ---------------------------------------------------------------------

def _store(session: Session, r: Recorded, networks: Subnets[Network]) -> None:
    """Save a row whose value, place or holder is new, once nothing else has
    its IP in its site's `networks`."""
    conflict = _own_ip_owner(session, r, networks)
    if conflict:
        raise conflict
    session.add(r.row)
    session.flush()


def _at(session: Session, owner: Any, site_id: Optional[UUID], uplink_id: Optional[UUID] = None) -> list[Recorded]:
    """What is recorded at a site, its lines included. A line whose router
    has no site is a place of its own."""
    return [
        r for r in load_recorded(session, owner)
        if (r.site_id == site_id if site_id is not None else r.site_id is None and r.row.uplink_id == uplink_id)
    ]


def _by_value(recorded: Iterable[Recorded]) -> dict[str, list[Recorded]]:
    out: dict[str, list[Recorded]] = defaultdict(list)
    for r in recorded:
        out[r.row.address].append(r)
    return out


def _new(owner: Any, owned: dict, address: str, site_id, line: Optional[Line], **links) -> Recorded:
    row = PublicAddress(
        address=address, site_id=None if line else site_id, uplink_id=line.uplink.id if line else None,
        tenant_id=owner.tenant_id, **owned, **links,
    )
    return Recorded(row, line, line.site_id if line else site_id)


def line_of(session: Session, uplink: Uplink) -> Line:
    line = load_lines(session, [uplink]).get(uplink.id)
    if line is None:  # removed since the caller read it, with its port or its site
        raise api_error("uplink_not_found")
    return line


def set_line_addresses(session: Session, ctx: Any, owned: dict, uplink: Uplink, values: list[str]) -> None:
    """A line's list: replaces its set, the machines' addresses included. The
    line is already flushed and its place held (`hold_places`)."""
    line = line_of(session, uplink)
    here = _at(session, ctx, line.site_id, uplink.id)
    own = {r.row.address for r in here if r.row.uplink_id == uplink.id}
    kept = set(values)
    for r in here:
        if r.row.uplink_id == uplink.id and r.row.address not in kept:
            session.delete(r.row)
    session.flush()
    new = [v for v in values if v not in own]
    if not new:
        return
    known, networks = _by_value(here), _site_networks(session, line.site_id)
    for value in new:
        _put_on_line(session, ctx, owned, line, value, known.get(value, []), networks)


def _put_on_line(session, ctx, owned, line: Line, value: str, same: list[Recorded], networks) -> None:
    """`same`: what is recorded at the line's place with this value."""
    elsewhere = next((r for r in same if r.row.uplink_id is not None), None)
    if elsewhere is not None:
        raise _on_other_line(session, elsewhere)
    if not same:
        _store(session, _new(ctx, owned, value, None, line), networks)
        return
    row = same[0].row  # recorded at the site: it moves, holder and note kept
    row.site_id, row.uplink_id = None, line.uplink.id
    _store(session, Recorded(row, line, line.site_id), networks)


def set_machine_addresses(
    session: Session, ctx: Any, owned: dict, machine: Machine, site_id: Optional[UUID], values: list[str],
    own_ips: Optional[Iterable[str]] = None,
) -> None:
    """An interface's, a VIP's or a cloud component's list: replaces what it
    has. Taken off, an address stays recorded, on nobody. The machine is
    already flushed and its place held. `own_ips`: the ones the save leaves
    it, where they are not its `ip`."""
    column = _HOLDER_COLUMN[type(machine)]
    own_ips = set(own_ips if own_ips is not None else [machine.ip] if machine.ip is not None else [])
    has = load_recorded(session, ctx, getattr(PublicAddress, column) == machine.id)
    own = {r.row.address for r in has}
    kept = set(values)
    for r in has:
        # Its own IP stays its own, listed or not: it is one fact.
        own_ip = r.row.address in own_ips and r.site_id == site_id
        if r.row.address not in kept and not own_ip:
            setattr(r.row, column, None)
            session.add(r.row)
    session.flush()
    new = [v for v in values if v not in own]
    if not new:
        return
    if isinstance(machine, Interface) and machine.bond_id is not None:
        raise api_error("public_address_on_bond_member")
    if site_id is None:
        raise api_error("public_address_no_site")
    here = _at(session, ctx, site_id)
    known, networks = _by_value(here), _site_networks(session, site_id)
    on_lines = Subnets((address_sort_key(r.row.address), r.line) for r in here if r.line)
    for value in new:
        same = known.get(value, [])
        free = next((r for r in same if not r.held), None)
        if free is not None:
            setattr(free.row, column, machine.id)
            _store(session, free, networks)
        elif same:
            raise _on_other_machine(session, same[0])
        else:
            key = address_sort_key(value)
            lines = {line.uplink.id: line for line in on_lines.around(key)}
            line = next(iter(lines.values())) if len(lines) == 1 else None
            _store(session, _new(ctx, owned, value, site_id, line, **{column: machine.id}), networks)
            if line is not None:
                on_lines.add(key, line)


def take_own_ip(session: Session, machine: Interface | Vip) -> None:
    """An interface or a VIP whose own IP is recorded at its site, on nobody
    and on no line, has it. After the flush that stored the IP."""
    if machine.ip is None or machine.network_id is None:
        return
    network = session.get(Network, machine.network_id)
    r = used_public_ips(
        load_recorded(session, network, PublicAddress.address == machine.ip), network
    ).get(machine.ip)
    if r is not None and r.line is None and not r.held:
        if isinstance(machine, Interface) and machine.bond_id is not None:
            raise api_error("public_address_on_bond_member")
        setattr(r.row, "interface_id" if isinstance(machine, Interface) else "vip_id", machine.id)
        session.add(r.row)
        session.flush()


def place_of_old_value(values: Iterable[str], lines: Iterable[tuple[Any, str]]) -> Any:
    """The line a site's old `public_subnet` belongs to: the one line with an
    address that one of its values equals, holds or lies inside. None = the
    site itself. `lines` are (line, address) pairs. The migration has its own
    copy, compared with this one by `tests/test_public_addresses.py`."""
    found = {
        line for line, own in lines
        if any(own == v or contains(own, v) or contains(v, own) for v in values)
    }
    return next(iter(found)) if len(found) == 1 else None


def write_old_field(
    session: Session, ctx: Any, owned: dict, field: str, value: Optional[str], *,
    site_id: Optional[UUID] = None, uplink: Optional[Uplink] = None,
) -> None:
    """`Uplink.public_address` and `Site.public_subnet`, the single fields of
    before #610: each is about its own records, a line's or those the site has
    on no line. Nothing sent changes nothing: a client of before no longer
    reads the value and would send it back empty."""
    values = split_public_address(value) if value else None
    if not values:
        return
    line = line_of(session, uplink) if uplink is not None else None
    here = _at(session, ctx, line.site_id if line else site_id, uplink.id if uplink else None)
    known, networks = _by_value(here), _site_networks(session, line.site_id if line else site_id)
    missing = [v for v in values if v not in known]
    own = [r for r in here if r.row.uplink_id == (uplink.id if uplink else None)]
    if line is not None:
        for v in values:
            if v in known and not any(r.row.uplink_id == uplink.id for r in known[v]):
                _put_on_line(session, ctx, owned, line, v, known[v], networks)
    if not missing:
        return
    others = [r for r in own if r.row.address not in values]
    if others:
        if len(own) > 1 or others[0].held:
            raise api_error("public_address_use_list", field=field)
        others[0].row.address = missing.pop(0)
        _store(session, others[0], networks)
    on = line
    if line is None:
        found = place_of_old_value(values, [(r.row.uplink_id, r.row.address) for r in here if r.line])
        on = next((r.line for r in here if r.row.uplink_id == found), None) if found else None
    for v in missing:
        _store(session, _new(ctx, owned, v, site_id, on), networks)


def write_line(
    session: Session, ctx: Any, owned: dict, payload: UplinkWrite, uplink: Optional[Uplink], **place: UUID
) -> UplinkRead:
    """The PUT of an Internet line, whole, on a port or on an interface
    (`place`): the row, its addresses, then its path. `hold_line` comes first."""
    values = payload.model_dump(exclude={"public_address", "public_addresses", "make_wan", "path"})
    if uplink is None:
        uplink = Uplink(**values, **place, tenant_id=ctx.tenant_id, **owned)
    else:
        for key, value in values.items():
            setattr(uplink, key, value)
        uplink.updated_at = datetime.now(timezone.utc)
    session.add(uplink)
    session.flush()
    if payload.public_addresses is not None:
        set_line_addresses(session, ctx, owned, uplink, payload.public_addresses)
    else:
        write_old_field(session, ctx, owned, "public_address", payload.public_address, uplink=uplink)
    if payload.path is not None:
        set_path(session, ctx, uplink, payload.path)
    session.commit()
    session.refresh(uplink)
    return uplink_reads(session, [uplink])[0]


def hold_line(
    session: Session, payload: UplinkWrite, site_id: Optional[UUID], uplink: Optional[Uplink],
    network_id: Optional[UUID] = None,
) -> None:
    """Hold what `write_line` checks, when it writes addresses at all."""
    values = payload.public_addresses
    if values is None:
        values = split_public_address(payload.public_address) if payload.public_address else None
    if values is not None:
        hold_places(session, [site_id], values, [uplink.id] if uplink and site_id is None else [], [network_id])


def hold_kept_addresses(session: Session, uplink: Optional[Uplink], network_id: Optional[UUID] = None) -> None:
    """Hold what `keep_line_addresses` writes: the line's site, the networks
    its addresses are in and the line."""
    if uplink is not None:
        values = addresses_by(session, PublicAddress.uplink_id, [uplink.id]).get(uplink.id, [])
        hold_places(session, [line_of(session, uplink).site_id], values, [uplink.id], [network_id])


def keep_line_addresses(session: Session, ctx: Any, uplink: Uplink) -> None:
    """The line is about to be removed and what came in on it stays at its
    site, on no line and on nobody — except whose own IP it is: that is one
    fact, it stays its own."""
    line = line_of(session, uplink)
    recorded = load_recorded(session, ctx, PublicAddress.uplink_id == uplink.id)
    if recorded and line.site_id is None:
        raise api_error("public_address_no_site")
    networks = _site_networks(session, line.site_id)
    for r in recorded:
        own = _own_ip_holder(session, r, networks)
        r.row.site_id, r.row.uplink_id = line.site_id, None
        r.row.interface_id = r.row.vip_id = r.row.port_id = r.row.appliance_id = None
        if own is not None:
            setattr(r.row, *own)
        session.add(r.row)
    session.flush()


def _own_ip_holder(session: Session, r: Recorded, networks: Subnets[Network]) -> Optional[tuple[str, UUID]]:
    """Who has the address of a line as its own IP in a network of the site,
    as the column and the id that say so."""
    ip = r.row.address
    if "/" in ip:
        return None
    for network in sorted(networks.around(address_sort_key(ip)), key=lambda n: n.id):
        interface = session.exec(
            select(Interface).where(Interface.network_id == network.id, Interface.ip == ip)
        ).first()
        if interface is not None:
            return ("interface_id", interface.id) if interface.bond_id is None else None
        vip_id = session.exec(select(Vip.id).where(Vip.network_id == network.id, Vip.ip == ip)).first()
        if vip_id is not None:
            return "vip_id", vip_id
        further = session.get(ApplianceAddress, (network.id, ip))
        if further is not None and further.port_id is not None:
            return "port_id", further.port_id
        if further is not None and session.get(NetworkAppliance, further.appliance_id).kind in CLOUD_ADDRESS_KINDS:
            return "appliance_id", further.appliance_id
        if r.row.port_id is not None:
            return "port_id", r.row.port_id
        # The router's own, with no port recorded on it: the line's port.
        if r.line.port is not None and (further is not None or session.exec(select(NetworkAppliance.id).where(
            NetworkAppliance.management_network_id == network.id, NetworkAppliance.management_ip == ip,
        )).first() is not None):
            return "port_id", r.line.port.id
    return None


def refuse_recorded_twice(session: Session, ctx: Any, r: Recorded) -> None:
    """Once per site, for the address's own endpoint: the answer says where
    it already is."""
    for other in _at(session, ctx, r.site_id, r.row.uplink_id):
        if other.row.id != r.row.id and other.row.address == r.row.address:
            if other.line is not None:
                raise _on_other_line(session, other)
            raise api_error(
                "public_address_at_site", address=r.row.address, site=session.get(Site, other.site_id).name
            )


def store_address(session: Session, ctx: Any, r: Recorded, *, moved: bool = True, judged: bool = True) -> None:
    """Save the address its own endpoint writes. What didn't change is not
    judged again: `moved` = another value or place, `judged` = those or
    another holder."""
    if moved:
        refuse_recorded_twice(session, ctx, r)
    if judged:
        _store(session, r, _site_networks(session, r.site_id))
    else:
        session.add(r.row)
        session.flush()

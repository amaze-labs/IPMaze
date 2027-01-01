"""The one reading rule of the public addresses (#610): a site's list, put
together from what is recorded, the site's registered public networks and the
IP its agent reports. Every read model takes it from here and the SPA never
re-derives it.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Collection, Iterable, Literal, Optional
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import or_
from sqlmodel import Session, select

from db_types import ids_in
from models import (
    NETWORK_KIND_MESH,
    AppliancePort,
    Host,
    Interface,
    Network,
    NetworkAppliance,
    PublicAddress,
    Site,
    Uplink,
    Vip,
    split_public_address,
)
from routers._host_site import hosts_maybe_at, load_host_sites
from routers._iface_label import interface_label
from routers._ip_validation import load_addresses_in_use, network_allocation
from routers._port_name import load_unnumbered_indexes
from routers._public_addresses import Recorded, Subnets, address_sort_key, load_recorded
from routers._scope import scope_list

_NO_PORT = dict.fromkeys(
    ("appliance_id", "appliance_name", "port_id", "printed_number", "number_prefix", "unnumbered_index", "media")
)

# Not reachable from the Internet: LANs, the carrier's NAT, link-local, loopback.
_PRIVATE = Subnets((address_sort_key(n), n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8",
    "fc00::/7", "fe80::/10",
))


class PublicAddressHolder(BaseModel):
    """The interface, the VIP, the appliance's port or the cloud component
    (`appliance`, #717) that has it: `name` is the hostname (an appliance's
    name), `label` what to call the interface (a port's own label), `ip` its
    own one (it may be this very address; null for a port and a component),
    and the site is where the machine is. The `appliance_*` fields are a
    port's or a component's, the port ones a port's: null on the others."""
    kind: Literal["interface", "vip", "port", "appliance"]
    id: UUID
    name: str
    label: Optional[str]
    ip: Optional[str]
    host_id: Optional[UUID]
    appliance_id: Optional[UUID]
    appliance_name: Optional[str]
    port_id: Optional[UUID]
    printed_number: Optional[int]
    number_prefix: Optional[str]
    unnumbered_index: Optional[int]
    media: Optional[str]
    site_id: Optional[UUID]
    site_name: Optional[str]


class PublicAddressRow(BaseModel):
    """One public address or subnet, with everything known about that value.
    `id` null = a registered network, not a record. `depth` 0 = top level,
    n + 1 = inside the previous row of depth n. `listed_uplink_id` is the line
    it is listed with: its own (`uplink_id`), or the one whose subnet contains
    it. `seen`: the narrowest row that holds the IP the site's agent reports."""
    id: Optional[UUID]
    address: str
    depth: int
    uplink_id: Optional[UUID]
    listed_uplink_id: Optional[UUID]
    derived_site_id: Optional[UUID]
    holder: Optional[PublicAddressHolder]
    network_id: Optional[UUID]
    network_used: Optional[int]
    description: Optional[str]
    private: bool
    seen: bool


class DetectedAddress(BaseModel):
    """The IP the site's agent last reported. `covered` = a row has it."""
    address: str
    at: Optional[datetime]
    covered: bool


@dataclass
class SiteAddresses:
    rows: list[PublicAddressRow]
    detected: Optional[DetectedAddress]

    @property
    def main(self) -> Optional[str]:
        """The site's address: the first recorded one, else the first public
        network, else what the agent reports."""
        row = next((r for r in self.rows if r.id is not None), next(iter(self.rows), None))
        return row.address if row else self.detected.address if self.detected else None

    @property
    def more(self) -> int:
        """The other rows at the top level; the detected IP never counts."""
        main = next((r for r in self.rows if r.id is not None), next(iter(self.rows), None))
        return sum(1 for r in self.rows if r.depth == 0 and r is not main)


def _is_private(key: tuple) -> bool:
    return next(_PRIVATE.around(key, itself=True), None) is not None


def is_private_address(address: str) -> bool:
    return _is_private(address_sort_key(address))


def compose_site(
    recorded: Iterable[Recorded],
    networks: Iterable[tuple[Network, int]],
    holders: dict[UUID, PublicAddressHolder],
    current_ip: Optional[str],
    current_at: Optional[datetime],
) -> SiteAddresses:
    """`recorded` is one site's, in `load_recorded`'s order; `networks` its
    public networks with how many of their addresses are used; `holders` by
    interface, VIP, port or appliance id."""
    records: dict[str, Recorded] = {}
    for r in recorded:
        # Twice at one site (one moved here with its router): one row, the
        # one that says who has it.
        if r.row.address not in records or (r.held and not records[r.row.address].held):
            records[r.row.address] = r
    # Written like a record: a network of one address is that address. Two
    # virtual networks of the site with one range (#724) are one row: the one
    # in use names it, and it counts both.
    by_value: dict[str, tuple[Network, int]] = {}
    for n, used in sorted(networks, key=lambda x: (-x[1], str(x[0].id))):
        value = split_public_address(n.subnet)[0]
        first, before = by_value.get(value, (n, 0))
        by_value[value] = (first, before + used)

    rows: dict[str, PublicAddressRow] = {}
    rank: dict[str, int] = {}
    keys: dict[str, tuple] = {}  # each value parsed once
    for address in [*records, *(a for a in by_value if a not in records)]:
        r = records.get(address)
        network, used = by_value.get(address, (None, None))
        keys[address] = address_sort_key(address)
        rows[address] = PublicAddressRow(
            id=r.row.id if r else None,
            address=address,
            depth=0,
            uplink_id=r.row.uplink_id if r else None,
            listed_uplink_id=None,
            derived_site_id=r.site_id if r else network.site_id,
            holder=holders.get(r.holder_id) if r and r.held else None,
            network_id=network.id if network else None,
            network_used=used,
            description=r.row.description if r else None,
            private=_is_private(keys[address]),
            seen=False,
        )
        if r is None:
            rank[address] = 2
        elif r.row.uplink_id is not None:
            rank[address] = 1 if r.held else 0  # the router's first
        else:
            rank[address] = 0 if r.held else 1  # assigned first

    subnets = Subnets((key, a) for a, key in keys.items())
    around = {a: list(subnets.around(key)) for a, key in keys.items()}
    for address, row in rows.items():
        row.listed_uplink_id = row.uplink_id or next(
            (rows[o].uplink_id for o in around[address] if rows[o].uplink_id is not None), None
        )
    inside: dict[Optional[str], list[str]] = defaultdict(list)
    for address, row in rows.items():
        parent = next((o for o in around[address] if rows[o].listed_uplink_id == row.listed_uplink_id), None)
        inside[parent].append(address)

    lines = {r.line.uplink.id: r.line.sort_key for r in records.values() if r.line is not None}

    def order(address: str) -> tuple:
        line = rows[address].listed_uplink_id
        return (0, lines[line]) if line else (1, ()), rank[address], keys[address]

    out: list[PublicAddressRow] = []

    def walk(parent: Optional[str], depth: int) -> None:
        for address in sorted(inside[parent], key=order):
            rows[address].depth = depth
            out.append(rows[address])
            walk(address, depth + 1)

    walk(None, 0)

    detected = None
    if current_ip:
        seen = rows.get(current_ip) or next(
            (rows[a] for a in subnets.around(address_sort_key(current_ip))), None
        )
        if seen is not None:
            seen.seen = True
        detected = DetectedAddress(address=current_ip, at=current_at, covered=seen is not None)
    return SiteAddresses(out, detected)


@dataclass(frozen=True)
class Around:
    """Whose lists are asked for: these sites', these lines', and what these
    hosts and appliances have."""
    site_ids: Collection[UUID] = ()
    line_ids: Collection[UUID] = ()
    host_ids: Collection[UUID] = ()
    appliance_ids: Collection[UUID] = ()


class PublicAddressLists:
    """The lists of a whole scope, loaded once: no query per site or host.
    With `around`, only the places they are in, each one whole: a row's depth,
    its line and its network depend on what else comes in there (#754)."""

    def __init__(self, session: Session, ctx: Any, around: Optional[Around] = None):
        self._session, self._ctx, self._whole = session, ctx, around is None
        self.sites: dict[UUID, Site] = {}
        if around is None:
            recorded, at = load_recorded(session, ctx), ()
            self._load_sites()
        else:
            recorded, place_sites = self._recorded_around(around)
            at = (ids_in(session, Network.site_id, place_sites),)
            self._load_sites(place_sites)
        self.recorded = recorded
        # Each line's values, in the lists' order.
        self.by_line: dict[UUID, list[str]] = defaultdict(list)
        for r in recorded:
            if r.row.uplink_id is not None:
                self.by_line[r.row.uplink_id].append(r.row.address)
        place_keys = set(self.sites)
        networks = [
            n for n in session.exec(scope_list(select(Network), Network, ctx).where(*at)).all()
            if n.site_id is not None and n.kind != NETWORK_KIND_MESH and not is_private_address(n.subnet)
        ]
        in_use = load_addresses_in_use(session, networks, recorded)
        holders = self._holders(session, recorded)

        # A line whose router has no site is a place of its own.
        places: dict[Any, list[Recorded]] = defaultdict(list)
        for r in recorded:
            places[r.site_id or ("line", r.row.uplink_id)].append(r)
        public: dict[UUID, list[tuple[Network, int]]] = defaultdict(list)
        for n in networks:
            use = in_use[n.id]
            public[n.site_id].append((n, network_allocation(n, use.ips).used(use.dhcp_clients)))
        self._places: dict[Any, SiteAddresses] = {}
        for key in {*place_keys, *places}:
            site = self.sites.get(key)
            self._places[key] = compose_site(
                places.get(key, ()), public.get(key, ()), holders,
                site.current_public_ip if site else None, site.public_ip_updated_at if site else None,
            )
        # Every row of every place, the one it is inside of, and the ones of
        # each line, host and appliance, by their position: `of` reads only
        # its own.
        self.rows: list[PublicAddressRow] = []
        self._parent: list[Optional[int]] = []
        self._on_line: dict[UUID, list[int]] = defaultdict(list)
        self._of: dict[UUID, list[int]] = defaultdict(list)
        for key in sorted(self._places, key=str):
            above: list[int] = []
            for row in self._places[key].rows:
                at = len(self.rows)
                del above[row.depth:]
                self.rows.append(row)
                self._parent.append(above[-1] if above else None)
                above.append(at)
                if row.listed_uplink_id is not None:
                    self._on_line[row.listed_uplink_id].append(at)
                owner = row.holder and (row.holder.host_id or row.holder.appliance_id)
                if owner:
                    self._of[owner].append(at)

    def _load_sites(self, ids: Optional[set[UUID]] = None) -> None:
        stmt = scope_list(select(Site), Site, self._ctx)
        if ids is not None:
            stmt = stmt.where(ids_in(self._session, Site.id, ids))
        self.sites.update((s.id, s) for s in self._session.exec(stmt).all())

    def _recorded_around(self, around: Around) -> tuple[list[Recorded], set[UUID]]:
        """Every record of the places asked for, and the sites among those."""
        session, ctx = self._session, self._ctx
        found = load_recorded(session, ctx, or_(
            ids_in(session, PublicAddress.uplink_id, around.line_ids),
            PublicAddress.interface_id.in_(select(Interface.id).where(ids_in(session, Interface.host_id, around.host_ids))),
            PublicAddress.port_id.in_(select(AppliancePort.id).where(ids_in(session, AppliancePort.appliance_id, around.appliance_ids))),
            ids_in(session, PublicAddress.appliance_id, around.appliance_ids),
        )) if around.line_ids or around.host_ids or around.appliance_ids else []
        sites = {r.site_id for r in found if r.site_id is not None} | set(around.site_ids)
        alone = {r.row.uplink_id for r in found if r.site_id is None}
        if not sites and not alone:
            return [], sites
        lines = select(Uplink.id).join(AppliancePort, AppliancePort.id == Uplink.port_id).join(
            NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id
        ).where(ids_in(session, NetworkAppliance.site_id, sites))
        own_lines = select(Uplink.id).join(Interface, Interface.id == Uplink.interface_id).where(
            ids_in(session, Interface.host_id, hosts_maybe_at(session, sites))
        )
        recorded = load_recorded(session, ctx, or_(
            ids_in(session, PublicAddress.site_id, sites), PublicAddress.uplink_id.in_(lines),
            PublicAddress.uplink_id.in_(own_lines), ids_in(session, PublicAddress.uplink_id, alone),
        ))
        return [r for r in recorded if r.site_id in sites or r.row.uplink_id in alone], sites

    def _holders(self, session: Session, recorded: list[Recorded]) -> dict[UUID, PublicAddressHolder]:
        interface_ids = {r.row.interface_id for r in recorded if r.row.interface_id is not None}
        vip_ids = {r.row.vip_id for r in recorded if r.row.vip_id is not None}
        port_ids = {r.row.port_id for r in recorded if r.row.port_id is not None}
        appliance_ids = {r.row.appliance_id for r in recorded if r.row.appliance_id is not None}
        out: dict[UUID, PublicAddressHolder] = {}

        def site_of(site_id: Optional[UUID]) -> dict:
            return {"site_id": site_id, "site_name": None}

        if interface_ids:
            found = session.exec(
                select(Interface, Host, Network)
                .join(Host, Host.id == Interface.host_id)
                .join(Network, Network.id == Interface.network_id, isouter=True)
                .where(ids_in(session, Interface.id, interface_ids))
            ).all()
            host_sites = load_host_sites(session, {h.id for _, h, _ in found})
            for i, h, n in found:
                out[i.id] = PublicAddressHolder(
                    kind="interface", id=i.id, name=h.hostname, label=interface_label(i, n), ip=i.ip, host_id=h.id,
                    **_NO_PORT, **site_of((n.site_id if n else None) or host_sites.get(h.id)),
                )
        if vip_ids:
            for v, n in session.exec(
                select(Vip, Network).join(Network, Network.id == Vip.network_id).where(ids_in(session, Vip.id, vip_ids))
            ).all():
                out[v.id] = PublicAddressHolder(
                    kind="vip", id=v.id, name=v.hostname, label=None, ip=v.ip, host_id=None,
                    **_NO_PORT, **site_of(n.site_id),
                )
        if port_ids:
            ports = session.exec(
                select(AppliancePort, NetworkAppliance)
                .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
                .where(ids_in(session, AppliancePort.id, port_ids))
            ).all()
            rank = load_unnumbered_indexes(session, {a.id for _, a in ports})
            for p, a in ports:
                out[p.id] = PublicAddressHolder(
                    kind="port", id=p.id, name=a.name, label=p.label, ip=None, host_id=None,
                    appliance_id=a.id, appliance_name=a.name, port_id=p.id, printed_number=p.printed_number,
                    number_prefix=p.number_prefix,
                    unnumbered_index=rank.get(p.id), media=p.media, **site_of(a.site_id),
                )
        if appliance_ids:
            for a in session.exec(select(NetworkAppliance).where(ids_in(session, NetworkAppliance.id, appliance_ids))).all():
                out[a.id] = PublicAddressHolder(
                    kind="appliance", id=a.id, name=a.name, label=None, ip=None, host_id=None,
                    **(_NO_PORT | {"appliance_id": a.id, "appliance_name": a.name}), **site_of(a.site_id),
                )
        if not self._whole:
            self._load_sites({h.site_id for h in out.values() if h.site_id is not None} - self.sites.keys())
        for holder in out.values():
            site = self.sites.get(holder.site_id)
            holder.site_id, holder.site_name = (site.id, site.name) if site else (None, None)
        return out

    def site(self, site_id: UUID) -> SiteAddresses:
        return self._places.get(site_id) or SiteAddresses([], None)

    def of(self, line_ids: Iterable[UUID], owner_id: Optional[UUID] = None) -> list[PublicAddressRow]:
        """What is listed with these lines, and what this host's interfaces,
        or this appliance or its ports, have, wherever it comes in. The depth is the
        one within this list."""
        mine = set(self._of.get(owner_id, ())).union(*(self._on_line.get(i, ()) for i in line_ids))
        out: list[PublicAddressRow] = []
        for at in sorted(mine):
            depth, outer = 0, self._parent[at]
            while outer is not None:
                depth += outer in mine
                outer = self._parent[outer]
            out.append(self.rows[at].model_copy(update={"depth": depth}))
        return out

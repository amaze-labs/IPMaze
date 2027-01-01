"""Which sites each record touches (#742): the ONE table behind an access kept
to some sites (`site_access.py`).

Two questions are asked of it. May they SEE a record: yes when it touches one
of their sites. May they CHANGE it: only when everything it touches is theirs.

It is worked out from ids alone, read as the questions need them
(`site_rows.py`), and only for a caller who doesn't see everything. A new
table with data goes in `KINDS`, and in `WAYS` how one is found from the sites
(`tests/test_site_reach.py` fails until it does). What no way leads to is
hidden: a way that is missing shows less, never more.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Callable, Iterable, Optional, Union
from uuid import UUID

from sqlalchemy import Connection, Uuid
from sqlmodel import SQLModel

from models import (
    ApplianceAddress, ApplianceLink, ApplianceParent, AppliancePort, AppliancePortBridge,
    ApplianceWifi, Bond, Cluster, Host, HostLabel, HostLink, HostParent, InLineDevice, InLineStep, Interface,
    InterfaceBridge, InterfaceWifiAp, IpReservation, Label, NETWORK_KIND_MESH, Network,
    NetworkAppliance, NetworkScan, NetworkScanAnswer, NetworkScanIgnore, NetworkWifi, Overlay, OverlayMember, OverlayRoute, Page, PublicAddress,
    Site, SiteSpeedtest, SiteVpn, Uplink, Vip, VipAppliance, Wifi,
)
from routers._host_site import derive_host_sites, router_line_site, settled_site
from site_rows import NotRead, Rows, Shape, Undone

Sites = frozenset[UUID]
NOWHERE: Sites = frozenset()
At = tuple[type[SQLModel], Any]  # a record: its table and its key
# What a record is at: a site, the sites of another record, or some worked out.
Place = Union[UUID, At, Sites]


@dataclass(frozen=True)
class Kind:
    """One table. `touches` is every place a record is at."""
    touches: Callable[["Reach", Any], Iterable[Place]]
    # Seen with the record it belongs to, the one this column names. A row of
    # a link table, which has no id, always is.
    of: Optional[str] = None
    # Seen only when ALL it touches is theirs: what has no place of its own
    # and is taken to be wherever its host is.
    whole: bool = False
    # Whose end has to be seen, where one isn't enough to go by the sites.
    ends: tuple[str, ...] = ()
    # Never changed by somebody kept to some sites.
    fixed: bool = False
    # Theirs to edit, never to make or to delete.
    stays: bool = False


def _those(model: type[SQLModel], rows: Iterable, column: str = "id") -> list[At]:
    return [(model, getattr(row, column)) for row in rows]


KINDS: dict[type[SQLModel], Kind] = {
    Site: Kind(lambda r, s: [s.id], stays=True),
    # A mesh range has no site: it is where its mesh is.
    Network: Kind(lambda r, n: [n.site_id] if n.site_id else _those(Overlay, r.rows.by(Overlay, "network_id", n.id))),
    NetworkAppliance: Kind(lambda r, a: [a.site_id]),
    AppliancePort: Kind(lambda r, p: [(NetworkAppliance, p.appliance_id)], of="appliance_id"),
    ApplianceAddress: Kind(
        lambda r, a: [(NetworkAppliance, a.appliance_id), (Network, a.network_id)], of="appliance_id",
    ),
    ApplianceWifi: Kind(lambda r, w: [(NetworkAppliance, w.appliance_id)], of="appliance_id"),
    ApplianceParent: Kind(lambda r, p: [(NetworkAppliance, p.appliance_id), (Host, p.host_id)], of="appliance_id"),
    AppliancePortBridge: Kind(
        lambda r, b: [(AppliancePort, b.port_id), (Interface, b.bridge_interface_id)], of="port_id",
    ),
    Host: Kind(lambda r, h: [r.host_sites(h.id)]),
    HostLabel: Kind(lambda r, x: [(Host, x.host_id)], of="host_id"),
    HostParent: Kind(lambda r, p: [(Host, p.vm_host_id), (Host, p.parent_host_id)], of="vm_host_id"),
    Interface: Kind(lambda r, i: [r.interface_votes(i) or r.at(Host, i.host_id)], whole=True),
    InterfaceBridge: Kind(
        lambda r, b: [(Interface, b.vm_interface_id), (Interface, b.bridge_interface_id)], ends=("vm_interface_id",),
    ),
    InterfaceWifiAp: Kind(
        lambda r, w: [(Interface, w.interface_id), (NetworkAppliance, w.appliance_id)], of="interface_id",
    ),
    Bond: Kind(lambda r, b: [r.bond_sites(b)], whole=True),
    ApplianceLink: Kind(
        lambda r, x: [(AppliancePort, x.port_id), (AppliancePort, x.peer_port_id), (Interface, x.peer_interface_id)],
        ends=("port_id", "peer_port_id", "peer_interface_id"),
    ),
    HostLink: Kind(
        lambda r, x: [(Interface, x.interface_a_id), (Interface, x.interface_b_id)],
        ends=("interface_a_id", "interface_b_id"),
    ),
    Uplink: Kind(
        lambda r, u: [(AppliancePort, u.port_id), (Interface, u.interface_id)], ends=("port_id", "interface_id"),
    ),
    PublicAddress: Kind(lambda r, a: [a.site_id or r.line_sites(a.uplink_id)]),
    Vip: Kind(lambda r, v: [(Network, v.network_id)]),
    VipAppliance: Kind(lambda r, x: [(Vip, x.vip_id), (NetworkAppliance, x.appliance_id)], of="vip_id"),
    IpReservation: Kind(lambda r, x: [(Network, x.network_id)]),
    SiteSpeedtest: Kind(lambda r, x: [x.site_id], of="site_id"),
    SiteVpn: Kind(lambda r, v: [v.site_a_id, v.site_b_id]),
    Wifi: Kind(lambda r, w: _those(Network, r.rows.by(NetworkWifi, "wifi_id", w.id), "network_id")),
    NetworkWifi: Kind(lambda r, x: [(Network, x.network_id)], of="network_id"),
    NetworkScan: Kind(lambda r, x: [(Network, x.network_id)], of="network_id"),
    NetworkScanAnswer: Kind(lambda r, x: [(Network, x.network_id)], of="network_id"),
    NetworkScanIgnore: Kind(lambda r, x: [(Network, x.network_id)], of="network_id"),
    Cluster: Kind(lambda r, c: [
        *_those(Host, r.rows.by(Host, "cluster_id", c.id)), *_those(Vip, r.rows.by(Vip, "cluster_id", c.id)),
    ]),
    Label: Kind(lambda r, x: _those(Host, r.rows.by(HostLabel, "label_id", x.id), "host_id"), fixed=True),
    Overlay: Kind(lambda r, o: [
        *_those(OverlayMember, r.rows.by(OverlayMember, "overlay_id", o.id)),
        *(route.site_id for route in r.rows.by(OverlayRoute, "overlay_id", o.id)),
    ], fixed=True),
    OverlayMember: Kind(lambda r, m: [(Host, m.host_id), (NetworkAppliance, m.appliance_id)]),
    OverlayRoute: Kind(lambda r, x: [x.site_id, (OverlayMember, x.router_member_id)], ends=("site_id",)),
    Page: Kind(lambda r, p: [], fixed=True),
    InLineDevice: Kind(lambda r, d: [d.site_id]),
    # Theirs to change with both: the device and the cable that goes through it.
    InLineStep: Kind(
        lambda r, x: [
            (InLineDevice, x.device_id), (ApplianceLink, x.appliance_link_id), (HostLink, x.host_link_id),
            (Uplink, x.uplink_id),
        ], of="device_id",
    ),
}

# How what is at some sites is found, starting from them: from a record at one
# of them, column after column, to others that MAY be at one too. A column of
# the table one stands on leads to the record it names; one of another table,
# to the rows that name this record.
Way = tuple[tuple[type[SQLModel], str], ...]
WAYS: tuple[tuple[type[SQLModel], Way], ...] = (
    (Site, ((Network, "site_id"),)),
    # Not from any network: a mesh range puts nobody anywhere.
    (Site, ((Network, "site_id"), (Interface, "network_id"), (Interface, "host_id"))),
    (Site, ((NetworkAppliance, "site_id"),)),
    (Site, ((PublicAddress, "site_id"),)),
    (Site, ((SiteVpn, "site_a_id"),)),
    (Site, ((SiteVpn, "site_b_id"),)),
    (Site, ((OverlayRoute, "site_id"),)),
    (Site, ((InLineDevice, "site_id"),)),
    (Network, ((Vip, "network_id"),)),
    (Network, ((IpReservation, "network_id"),)),
    (Network, ((NetworkWifi, "network_id"), (NetworkWifi, "wifi_id"))),
    (NetworkAppliance, ((AppliancePort, "appliance_id"),)),
    (NetworkAppliance, ((Bond, "appliance_id"),)),
    (NetworkAppliance, ((OverlayMember, "appliance_id"),)),
    (AppliancePort, ((ApplianceLink, "port_id"),)),
    (AppliancePort, ((ApplianceLink, "peer_port_id"),)),
    (AppliancePort, ((Uplink, "port_id"),)),
    (AppliancePort, ((Uplink, "port_id"), (PublicAddress, "uplink_id"))),
    (PublicAddress, ((PublicAddress, "interface_id"), (Interface, "host_id"))),
    (Host, ((Interface, "host_id"),)),
    (Host, ((Bond, "host_id"),)),
    # A line is where its host is, wherever its interface is on its own.
    (Host, ((Interface, "host_id"), (Uplink, "interface_id"), (PublicAddress, "uplink_id"))),
    # Who has one of its addresses goes by its networks alone, so the address
    # itself may be nowhere.
    (Host, (
        (Interface, "host_id"), (Uplink, "interface_id"), (PublicAddress, "uplink_id"),
        (PublicAddress, "interface_id"), (Interface, "host_id"),
    )),
    (Host, ((HostParent, "parent_host_id"), (HostParent, "vm_host_id"))),
    (Host, ((HostLabel, "host_id"), (HostLabel, "label_id"))),
    (Host, ((OverlayMember, "host_id"),)),
    (Host, ((Host, "cluster_id"),)),
    (Cluster, ((Host, "cluster_id"),)),
    (Vip, ((Vip, "cluster_id"),)),
    (Interface, ((InterfaceBridge, "vm_interface_id"),)),
    (Interface, ((HostLink, "interface_a_id"),)),
    (Interface, ((HostLink, "interface_b_id"),)),
    (Interface, ((ApplianceLink, "peer_interface_id"),)),
    (Interface, ((Uplink, "interface_id"),)),
    (OverlayMember, ((OverlayMember, "overlay_id"),)),
    (OverlayRoute, ((OverlayRoute, "overlay_id"),)),
    (Overlay, ((Overlay, "network_id"),)),
)

# What a change to a record's place may move with it, up to a host, a Wi-Fi or
# a cluster: the ones that could be left with no place at all.
_MOVES: tuple[tuple[type[SQLModel], Way], ...] = (
    (Overlay, ((Overlay, "network_id"),)),
    (Network, ((Interface, "network_id"),)),
    (Network, ((Vip, "network_id"),)),
    (Network, ((NetworkWifi, "network_id"), (NetworkWifi, "wifi_id"))),
    (NetworkAppliance, ((AppliancePort, "appliance_id"), (Uplink, "port_id"), (PublicAddress, "uplink_id"))),
    (AppliancePort, ((Uplink, "port_id"), (PublicAddress, "uplink_id"))),
    (Uplink, ((PublicAddress, "uplink_id"),)),
    (PublicAddress, ((PublicAddress, "interface_id"),)),
    (Interface, ((Interface, "host_id"),)),
    (Interface, ((Interface, "represents_bond_id"), (Interface, "bond_id"))),
    (Interface, ((Uplink, "interface_id"), (PublicAddress, "uplink_id"))),
    (Host, ((Interface, "host_id"), (Uplink, "interface_id"), (PublicAddress, "uplink_id"))),
    (Host, ((HostParent, "parent_host_id"), (HostParent, "vm_host_id"))),
    (Host, ((Host, "cluster_id"),)),
    (Cluster, ((Host, "cluster_id"),)),
    (Vip, ((Vip, "cluster_id"),)),
)

# Tables with a `tenant_id` (or tied to one) that hold no record of a network.
NOT_DATA = {
    "tenant_membership": "who is in the workspace",
    "tenant_invitation": "who is invited",
    "tenant_token": "the service tokens",
    "tenant_membership_site": "the sites a member is kept to",
    "tenant_invitation_site": "the sites of an invitation",
    "tenant_token_site": "the sites a service token is kept to",
    "audit_event": "the audit log",
}

_MODEL_OF = {model.__table__: model for model in KINDS}


@lru_cache(maxsize=None)
def target_of(model: type[SQLModel], column: str) -> type[SQLModel]:
    """The table of data this column has an id of."""
    if column == "id":
        return model
    return _MODEL_OF[next(iter(model.__table__.c[column].foreign_keys)).column.table]


def model_of(table: Any) -> Optional[type[SQLModel]]:
    """The table of data this is, if it is one."""
    return _MODEL_OF.get(table)


def key_columns(model: type[SQLModel]) -> list:
    return list(model.__table__.primary_key.columns)


@lru_cache(maxsize=None)
def references(model: type[SQLModel]) -> tuple[tuple[Any, type[SQLModel]], ...]:
    """(foreign key, the table of data it points at), for each."""
    return tuple(
        (fk, _MODEL_OF[fk.column.table])
        for column in model.__table__.columns for fk in column.foreign_keys if fk.column.table in _MODEL_OF
    )


def has_id(model: type[SQLModel]) -> bool:
    """A table of records, not of links between them."""
    return "id" in model.__table__.c


def _shape(model: type[SQLModel]) -> Shape:
    table, of = model.__table__, KINDS[model].of
    keys = key_columns(model)
    ids = [c.name for c in keys if isinstance(c.type, Uuid)] + [fk.parent.name for fk, _ in references(model)]
    # A further address of an appliance is told by its IP too.
    text = "kind" if model is Network else next((c.name for c in keys if not isinstance(c.type, Uuid)), None)
    owner = None if "tenant_id" in table.c else (of, target_of(model, of).__table__)
    return Shape.of(table, dict.fromkeys(ids), text, owner)


SHAPES = {model: _shape(model) for model in KINDS}

# What the rules ask next, read in the same trip.
_WITH_IT = {
    (Network, "id"): ((Overlay, "network_id"),),
    (Host, "id"): ((Interface, "host_id"), (HostParent, "vm_host_id")),
    (Host, "cluster_id"): ((Vip, "cluster_id"),),
    (OverlayMember, "overlay_id"): ((OverlayRoute, "overlay_id"),),
}


def rows_of(connection: Callable[[], Connection], tenant_id: UUID) -> Rows:
    """The ids of this workspace, as the database has them from now on."""
    return Rows(connection, tenant_id, SHAPES, _WITH_IT)


@lru_cache(maxsize=None)
def _ways_to(
    models: frozenset[type[SQLModel]], empty: frozenset[type[SQLModel]] = frozenset(),
) -> dict[type[SQLModel], tuple[Way, ...]]:
    """The ways that lead to one of these, by where they start: none through a
    table that is `empty`."""
    wanted, ways = set(models), {}
    open_ways = [(start, way) for start, way in WAYS if empty.isdisjoint(_through(start, way))]
    while True:
        useful = [(start, way) for start, way in open_ways if _end(start, way) in wanted]
        if {start for start, _ in useful} <= wanted:
            break
        wanted |= {start for start, _ in useful}
    for start, way in useful:
        ways[start] = (*ways.get(start, ()), way)
    return ways


def _end(start: type[SQLModel], way: Way) -> type[SQLModel]:
    here = start
    for model, column in way:
        here = target_of(model, column) if model is here else model
    return here


def _through(start: type[SQLModel], way: Way) -> set[type[SQLModel]]:
    """Every table there has to be a row of."""
    return {start, *(model for model, _ in way), *(_end(start, way[:i + 1]) for i in range(len(way)))}


class Reach:
    """What some rows say about sites. It goes past the filter of
    `site_access.py`: it is what that filter is made of."""

    def __init__(self, rows: Union[Rows, Undone]):
        self.rows = rows
        self._at: dict[At, Sites] = {}
        self._is_at: dict[tuple[type[SQLModel], Any, Sites], bool] = {}
        self._votes: dict[UUID, Sites] = {}
        self._members_say: dict[UUID, Optional[UUID]] = {}

    # ---- the sites a record touches ----

    def at(self, model: type[SQLModel], key: Any) -> Sites:
        """All of them."""
        found = self._at.get((model, key))
        return self.rows.answer(lambda: self._place((model, key))) if found is None else found

    def _place(self, place: Place) -> Sites:
        if isinstance(place, frozenset):
            return place
        if isinstance(place, UUID):
            return frozenset({place})
        found = self._at.get(place)
        if found is None:
            model, key = place
            row = self.rows.get(model, key)
            found = NOWHERE if row is None else _union(self.rows.every(self._place, KINDS[model].touches(self, row)))
            self._at[place] = found
        return found

    def _at_one(self, place: Place, sites: Sites) -> bool:
        """Whether it is at one of `sites`: the first that is settles it, so a
        label or a mesh isn't followed to every host of the workspace."""
        if isinstance(place, frozenset):
            return not place.isdisjoint(sites)
        if isinstance(place, UUID):
            return place in sites
        found = self._is_at.get((*place, sites))
        if found is None:
            model, key = place
            row = self.rows.get(model, key)
            places = () if row is None else KINDS[model].touches(self, row)
            found = any(isinstance(p, tuple) and self._is_at.get((*p, sites)) for p in places) or any(
                self.rows.every(lambda p: self._at_one(p, sites), places))
            self._is_at[model, key, sites] = found
        return found

    # ---- hosts: the rules are `_host_site.py`'s ----

    def _network(self, network_id: Optional[UUID]) -> Optional[Any]:
        """The network, if it votes for the sites of its hosts: the ones that
        don't are `site_excluded_network_ids`."""
        network = self.rows.get(Network, network_id)
        if network is None or network.kind == NETWORK_KIND_MESH or self.rows.by(Overlay, "network_id", network.id):
            return None
        return network

    def interface_votes(self, interface: Any) -> Sites:
        """Where an interface is by itself: its network, else the bond it is a
        member of, else where its public addresses come in."""
        if interface.network_id is not None:
            network = self._network(interface.network_id)
            return NOWHERE if network is None or network.site_id is None else frozenset({network.site_id})
        for device in self.rows.by(Interface, "represents_bond_id", interface.bond_id):
            if device.network_id is not None:
                return self.interface_votes(device)
        return _union(self.rows.every(
            lambda a: frozenset({a.site_id}) if a.site_id else self._line_site(a.uplink_id, self._networks_say),
            self.rows.by(PublicAddress, "interface_id", interface.id),
        ))

    def _networks_say(self, host_id: UUID) -> Optional[UUID]:
        """The one site the NETWORKS of a host agree on."""
        interfaces = self.rows.by(Interface, "host_id", host_id)
        networks = {n.id: n for n in self.rows.every(self._network, (i.network_id for i in interfaces)) if n}
        return derive_host_sites(interfaces, networks, set()).get(host_id)

    def _line_site(self, uplink_id: Optional[UUID], host_says: Callable[[UUID], Optional[UUID]]) -> Sites:
        line = self.rows.get(Uplink, uplink_id)
        if line is None:
            return NOWHERE
        if line.port_id is not None:
            return self.at(AppliancePort, line.port_id)
        interface = self.rows.get(Interface, line.interface_id)
        if interface is None:
            return NOWHERE
        network = self._network(interface.network_id)
        site_id = router_line_site(
            interface, {network.id: network} if network else {}, set(),
            {interface.host_id: host_says(interface.host_id)},
        )
        return NOWHERE if site_id is None else frozenset({site_id})

    def line_sites(self, uplink_id: Optional[UUID]) -> Sites:
        """Where an Internet line is, and with it its addresses."""
        return self._line_site(uplink_id, lambda host_id: _one(self.host_sites(host_id)))

    def _host_votes(self, host_id: UUID) -> Sites:
        """Every site one of its interfaces is at."""
        votes = self._votes.get(host_id)
        if votes is None:
            interfaces = self.rows.by(Interface, "host_id", host_id)
            votes = self._votes[host_id] = _union(self.rows.every(self.interface_votes, interfaces))
        return votes

    def _agreed(self, host_ids: list[UUID]) -> tuple[bool, Optional[UUID]]:
        """Whether any of these says something by itself, and the one site."""
        votes = dict(zip(host_ids, self.rows.every(self._host_votes, host_ids)))
        said = {host_id: _one(sites) for host_id, sites in votes.items() if sites}
        return bool(said), settled_site(said, said, ())

    def _cluster_says(self, cluster_id: Optional[UUID]) -> Optional[UUID]:
        """The one site of its members. A host that asks says nothing itself,
        so it is the same answer for each."""
        if cluster_id not in self._members_say:
            members = [m.id for m in self.rows.by(Host, "cluster_id", cluster_id)]
            self._members_say[cluster_id] = self._agreed(members)[1]
        return self._members_say[cluster_id]

    def host_sites(self, host_id: Optional[UUID]) -> Sites:
        """Every site one of its interfaces is at; with none, the one IPMaze
        derives from its nodes, else from its cluster."""
        host = self.rows.get(Host, host_id)
        if host is None:
            return NOWHERE
        votes = self._host_votes(host_id)
        if votes:
            return votes
        said, site_id = self._agreed([p.parent_host_id for p in self.rows.by(HostParent, "vm_host_id", host_id)])
        if not said:
            site_id = self._cluster_says(host.cluster_id)
        return NOWHERE if site_id is None else frozenset({site_id})

    def bond_sites(self, bond: Any) -> Sites:
        if bond.appliance_id is not None:
            return self.at(NetworkAppliance, bond.appliance_id)
        own = _union(self.rows.every(
            self.interface_votes,
            self.rows.by(Interface, "represents_bond_id", bond.id) + self.rows.by(Interface, "bond_id", bond.id),
        ))
        return own or self.at(Host, bond.host_id)

    # ---- what a person kept to `sites` may do ----

    def sees(self, model: type[SQLModel], key: Any, sites: Sites) -> bool:
        return self.rows.answer(lambda: self._sees(model, key, sites))

    def _sees(self, model: type[SQLModel], key: Any, sites: Sites) -> bool:
        kind, row = KINDS[model], self.rows.get(model, key)
        if row is None:
            return False
        ends = (kind.of,) if kind.of is not None else kind.ends
        if ends:
            named = [(target_of(model, end), getattr(row, end)) for end in ends if getattr(row, end) is not None]
            return any(self.rows.every(lambda end: self._sees(*end, sites), named))
        if not kind.whole:
            return self._at_one((model, key), sites)
        touched = self._place((model, key))
        return bool(touched) and touched <= sites

    def sees_id(self, key: UUID, sites: Sites, first: Optional[type[SQLModel]] = None) -> bool:
        """The same, of an id that doesn't say of which table; `first` is the
        likely one."""
        model = self.rows.table_of(key, first)
        return model is not None and self._sees(model, key, sites)

    def changes(self, model: type[SQLModel], key: Any, sites: Sites) -> bool:
        return self.rows.answer(lambda: self._changes(model, key, sites))

    def _changes(self, model: type[SQLModel], key: Any, sites: Sites) -> bool:
        if KINDS[model].fixed:
            return False
        row = self.rows.get(model, key)
        if row is None or (model is Network and row.site_id is None):
            return False
        touched = self._place((model, key))
        return bool(touched) and touched <= sites

    def visible(self, sites: Sites, models: Optional[Iterable[type[SQLModel]]] = None) -> dict[type[SQLModel], frozenset]:
        """The ids of what is seen in these tables. None named is all, less the
        ones that go with the record they belong to."""
        wanted = frozenset((k for k, kind in KINDS.items() if kind.of is None) if models is None else models)
        possible, ways = _ways_to(wanted), {}
        tables = {table for start in possible for way in possible[start] for table in _through(start, way)}

        def beyond(item: At) -> Iterable[At]:
            follow = lambda: self._beyond(item, ways.get(item[0], ()))  # noqa: E731
            if item[0] is Host:  # a node's guests, a cluster's members: many may be elsewhere
                return follow() if self._at_one(item, sites) else ()
            here, found = self.rows.every(lambda ask: ask(), (lambda: self._at_one(item, sites), follow))
            return found if here else ()

        def first(site: At) -> Iterable[At]:
            """What each site leads to, by the ways that lead somewhere: with
            no mesh and no node, nobody has to look at the hosts."""
            try:
                there = dict(zip(tables, self.rows.every(self.rows.has, tables)))
            except NotRead:
                self._beyond(site, possible.get(Site, ()))  # in the same trip
                raise
            ways.update(_ways_to(wanted, frozenset(table for table in tables if not there[table])))
            found = self._beyond(site, ways.get(Site, ()))
            if any(at[0] is Host for at in found):
                self._hosts_at(site[1], sites)
            return found

        met = {model: [] for model in wanted}
        start = {(Site, site_id) for site_id in sites}
        for model, key in self.rows.spread(lambda at: first(at) if at in start else beyond(at), start):
            if model in wanted:
                met[model].append(key)
        seen = self.rows.answers(lambda at: self._sees(*at, sites), [(m, key) for m, keys in met.items() for key in keys])
        return {model: frozenset(key for key in keys if seen[model, key]) for model, keys in met.items()}

    def _hosts_at(self, site_id: UUID, sites: Sites) -> None:
        """Settles that a host with an interface on a network of this site is
        at one of `sites`, wherever its other interfaces are."""
        networks = [n for n in self.rows.every(self._network, (n.id for n in self.rows.by(Network, "site_id", site_id))) if n]
        found = self.rows.every(lambda n: self.rows.by(Interface, "network_id", n.id), networks)
        hosts = {i.host_id for interfaces in found for i in interfaces}
        # Only the scope's own, should an interface point at another's.
        there = self.rows.every(lambda host_id: self.rows.get(Host, host_id), hosts)
        self._is_at.update(((Host, h.id, sites), True) for h in there if h)

    def _beyond(self, item: At, ways: Iterable[Way]) -> list[At]:
        """The records these ways lead to."""
        return [at for found in self.rows.every(lambda way: self._follow(item, way), ways) for at in found]

    def _follow(self, item: At, way: Way) -> list[At]:
        here, keys, rows = item[0], [item[1]], None
        for model, column in way:
            if model is here:
                if rows is None:
                    rows = [r for r in self.rows.every(lambda key: self.rows.get(here, key), keys) if r is not None]
                keys = [value for r in rows if (value := getattr(r, column)) is not None]
                here, rows = target_of(model, column), None
            else:
                if rows is not None:
                    keys = [SHAPES[here].key(r) for r in rows]
                rows = [r for found in self.rows.every(lambda key: self.rows.by(model, column, key), keys) for r in found]
                here = model
        return [(here, key) for key in (keys if rows is None else map(SHAPES[here].key, rows))]


def _union(sites: Iterable[Sites]) -> Sites:
    return NOWHERE.union(*sites)


def _one(sites: Sites) -> Optional[UUID]:
    return next(iter(sites)) if len(sites) == 1 else None


def _says(reach: Reach, model: type[SQLModel], key: Any) -> Any:
    """What the sites of others are worked out from."""
    row = reach.rows.get(model, key)
    if row is None:
        return None
    if model is Host:
        return tuple(reach.rows.every(lambda ask: ask(key), (reach._host_votes, reach._networks_say, reach.host_sites)))
    if model is Interface:
        return reach.interface_votes(row)
    if model is Network:
        return row.site_id, reach._network(key) is None
    if model is Cluster:
        return reach._cluster_says(key)
    return reach.at(model, key) if model in (PublicAddress, Vip) else row


def moved(before: Reach, after: Reach, touched: Iterable[At]) -> set[At]:
    """The hosts, the Wi-Fis and the clusters that a save may have moved to
    other sites: from the rows it `touched` on, and only as far as what each
    says about the others is no longer the same."""
    rows, both = after.rows, (before, after)
    was = rows.answers(lambda at: tuple(rows.every(lambda r: r.rows.get(*at), both)), touched)
    changed = {at for at, (old, new) in was.items() if old != new}
    named = {
        (target, getattr(row, fk.parent.name))
        for at in changed for row in was[at] if row is not None
        for fk, target in references(at[0]) if getattr(row, fk.parent.name) is not None
    }

    def beyond(item: At) -> Iterable[At]:
        ways = [way for start, way in _MOVES if start is item[0]]
        if not ways:
            return ()
        if item not in changed:
            old, new = rows.every(lambda r: _says(r, *item), both)
            if old == new:
                return ()
        return [at for found in rows.every(lambda r: r._beyond(item, ways), both) for at in found]

    return {at for at in rows.spread(beyond, changed | named) if at[0] in (Host, Wifi, Cluster)}

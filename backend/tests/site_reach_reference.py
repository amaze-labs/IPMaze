"""The rules of an access kept to some sites (#742), worked out the plain way:
every id of the workspace is read first, then every record is judged.

`site_reach.py` gives the same answers reading only what is around the sites.
This is what `test_site_reach_same.py` holds it to: easy to check by eye, and
too slow for a request. A change of a rule goes in both.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from functools import cached_property
from typing import Any, Callable, Iterable, Optional
from uuid import UUID

from sqlalchemy import Connection, select
from sqlmodel import SQLModel

from models import (
    ApplianceAddress, ApplianceLink, ApplianceParent, AppliancePort, AppliancePortBridge,
    ApplianceWifi, Bond, Cluster, Host, HostLabel, HostLink, HostParent, InLineDevice, InLineStep, Interface,
    InterfaceBridge, InterfaceWifiAp, IpReservation, Label, NETWORK_KIND_MESH, Network,
    NetworkAppliance, NetworkScan, NetworkScanAnswer, NetworkScanIgnore, NetworkWifi, Overlay, OverlayMember, OverlayRoute, Page, PublicAddress,
    Site, SiteSpeedtest, SiteVpn, Uplink, Vip, VipAppliance, Wifi,
)
from routers._host_site import derive_host_sites, router_line_site, settled_site

Sites = frozenset[UUID]
NOWHERE: Sites = frozenset()


@dataclass(frozen=True)
class Kind:
    """One table. `touches` is every site a record is at."""
    touches: Callable[["Reach", Any], Iterable[UUID]]
    # A row of a link table has no id: it is seen with the record it belongs
    # to, the one this column names.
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


def _union(*sites: Iterable[UUID]) -> Sites:
    return frozenset().union(*sites)


KINDS: dict[type[SQLModel], Kind] = {
    Site: Kind(lambda r, s: {s.id}, stays=True),
    # A mesh range has no site: it is where its mesh is.
    Network: Kind(lambda r, n: {n.site_id} if n.site_id else r.of_all(Overlay, r.by(Overlay, "network_id", n.id))),
    NetworkAppliance: Kind(lambda r, a: {a.site_id}),
    AppliancePort: Kind(lambda r, p: r.at(NetworkAppliance, p.appliance_id)),
    ApplianceAddress: Kind(
        lambda r, a: _union(r.at(NetworkAppliance, a.appliance_id), r.at(Network, a.network_id)), of="appliance_id",
    ),
    ApplianceWifi: Kind(lambda r, w: r.at(NetworkAppliance, w.appliance_id), of="appliance_id"),
    ApplianceParent: Kind(
        lambda r, p: _union(r.at(NetworkAppliance, p.appliance_id), r.at(Host, p.host_id)), of="appliance_id",
    ),
    AppliancePortBridge: Kind(
        lambda r, b: _union(r.at(AppliancePort, b.port_id), r.at(Interface, b.bridge_interface_id)), of="port_id",
    ),
    Host: Kind(lambda r, h: r.host_sites(h.id)),
    HostLabel: Kind(lambda r, x: r.at(Host, x.host_id), of="host_id"),
    HostParent: Kind(lambda r, p: _union(r.at(Host, p.vm_host_id), r.at(Host, p.parent_host_id)), of="vm_host_id"),
    Interface: Kind(lambda r, i: r.interface_votes(i) or r.at(Host, i.host_id), whole=True),
    InterfaceBridge: Kind(
        lambda r, b: _union(r.at(Interface, b.vm_interface_id), r.at(Interface, b.bridge_interface_id)),
        ends=("vm_interface_id",),
    ),
    InterfaceWifiAp: Kind(
        lambda r, w: _union(r.at(Interface, w.interface_id), r.at(NetworkAppliance, w.appliance_id)),
        of="interface_id",
    ),
    Bond: Kind(lambda r, b: r.bond_sites(b), whole=True),
    ApplianceLink: Kind(
        lambda r, x: _union(
            r.at(AppliancePort, x.port_id), r.at(AppliancePort, x.peer_port_id), r.at(Interface, x.peer_interface_id),
        ),
        ends=("port_id", "peer_port_id", "peer_interface_id"),
    ),
    HostLink: Kind(
        lambda r, x: _union(r.at(Interface, x.interface_a_id), r.at(Interface, x.interface_b_id)),
        ends=("interface_a_id", "interface_b_id"),
    ),
    Uplink: Kind(
        lambda r, u: _union(r.at(AppliancePort, u.port_id), r.at(Interface, u.interface_id)),
        ends=("port_id", "interface_id"),
    ),
    PublicAddress: Kind(lambda r, a: {a.site_id} if a.site_id else r.line_sites(a.uplink_id)),
    Vip: Kind(lambda r, v: r.at(Network, v.network_id)),
    VipAppliance: Kind(
        lambda r, x: _union(r.at(Vip, x.vip_id), r.at(NetworkAppliance, x.appliance_id)), of="vip_id",
    ),
    IpReservation: Kind(lambda r, x: r.at(Network, x.network_id)),
    SiteSpeedtest: Kind(lambda r, x: {x.site_id}),
    SiteVpn: Kind(lambda r, v: {v.site_a_id, v.site_b_id}),
    Wifi: Kind(lambda r, w: r.of_all(Network, (x.network_id for x in r.by(NetworkWifi, "wifi_id", w.id)))),
    NetworkWifi: Kind(lambda r, x: r.at(Network, x.network_id), of="network_id"),
    NetworkScan: Kind(lambda r, x: r.at(Network, x.network_id), of="network_id"),
    NetworkScanAnswer: Kind(lambda r, x: r.at(Network, x.network_id), of="network_id"),
    NetworkScanIgnore: Kind(lambda r, x: r.at(Network, x.network_id), of="network_id"),
    Cluster: Kind(lambda r, c: _union(
        r.of_all(Host, r.by(Host, "cluster_id", c.id)), r.of_all(Vip, r.by(Vip, "cluster_id", c.id)),
    )),
    Label: Kind(
        lambda r, x: r.of_all(Host, (hl.host_id for hl in r.by(HostLabel, "label_id", x.id))), fixed=True,
    ),
    Overlay: Kind(lambda r, o: _union(
        r.of_all(OverlayMember, r.by(OverlayMember, "overlay_id", o.id)),
        (route.site_id for route in r.by(OverlayRoute, "overlay_id", o.id)),
    ), fixed=True),
    OverlayMember: Kind(lambda r, m: _union(r.at(Host, m.host_id), r.at(NetworkAppliance, m.appliance_id))),
    OverlayRoute: Kind(lambda r, x: _union({x.site_id}, r.at(OverlayMember, x.router_member_id)), ends=("site_id",)),
    Page: Kind(lambda r, p: NOWHERE, fixed=True),
    InLineDevice: Kind(lambda r, d: {d.site_id}),
    InLineStep: Kind(lambda r, x: _union(
        r.at(InLineDevice, x.device_id), r.at(ApplianceLink, x.appliance_link_id), r.at(HostLink, x.host_link_id),
        r.at(Uplink, x.uplink_id),
    ), of="device_id"),
}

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


def target_of(model: type[SQLModel], column: str) -> type[SQLModel]:
    """The table of data a foreign key points at."""
    return _MODEL_OF[next(iter(model.__table__.c[column].foreign_keys)).column.table]


def key_columns(model: type[SQLModel]) -> list:
    return list(model.__table__.primary_key.columns)


def references(model: type[SQLModel]) -> list[tuple[Any, type[SQLModel]]]:
    """(foreign key, the table of data it points at), for each."""
    return [
        (fk, _MODEL_OF[fk.column.table])
        for column in model.__table__.columns for fk in column.foreign_keys if fk.column.table in _MODEL_OF
    ]


def _columns(model: type[SQLModel]) -> list:
    wanted = {c.name: c for c in key_columns(model)}
    wanted.update((fk.parent.name, fk.parent) for fk, _ in references(model))
    if model is Network:
        wanted["kind"] = Network.__table__.c.kind
    return list(wanted.values())


class Reach:
    """The ids of a workspace, as they are in the database when it is made,
    and what they say about sites. It goes by the connection, past the filter
    of `site_access.py`: it is what that filter is made of."""

    def __init__(self, connection: Connection, tenant_id: UUID):
        self.rows: dict[type[SQLModel], dict[Any, Any]] = {}
        for model in KINDS:
            table = model.__table__
            query = select(*_columns(model))
            if "tenant_id" in table.c:
                query = query.where(table.c.tenant_id == tenant_id)
            else:
                column = table.c[KINDS[model].of]
                owner = target_of(model, KINDS[model].of).__table__
                query = query.join(owner, owner.c.id == column).where(owner.c.tenant_id == tenant_id)
            keys = [c.name for c in key_columns(model)]
            self.rows[model] = {
                getattr(row, keys[0]) if len(keys) == 1 else tuple(getattr(row, k) for k in keys): row
                for row in connection.execute(query)
            }
        self._at: dict[tuple[type[SQLModel], Any], Sites] = {}
        self._by: dict[tuple[type[SQLModel], str], dict[UUID, list]] = {}

    # ---- the sites a record touches ----

    def at(self, model: type[SQLModel], key: Any) -> Sites:
        found = self._at.get((model, key))
        if found is None:
            row = self.rows[model].get(key)
            found = NOWHERE if row is None else frozenset(KINDS[model].touches(self, row))
            self._at[model, key] = found
        return found

    def of_all(self, model: type[SQLModel], those: Iterable) -> Sites:
        """All the sites of these records: ids, or rows."""
        return _union(*(self.at(model, x if isinstance(x, UUID) else x.id) for x in those))

    def by(self, model: type[SQLModel], column: str, value: UUID) -> list:
        """The rows of `model` with this value."""
        index = self._by.get((model, column))
        if index is None:
            index = defaultdict(list)
            for row in self.rows[model].values():
                index[getattr(row, column)].append(row)
            self._by[model, column] = index
        return index.get(value, [])

    # ---- hosts: the rules are `_host_site.py`'s ----

    @cached_property
    def _never_vote(self) -> set[UUID]:
        """`site_excluded_network_ids`."""
        ids = {n.id for n in self.rows[Network].values() if n.kind == NETWORK_KIND_MESH}
        ids.update(o.network_id for o in self.rows[Overlay].values() if o.network_id is not None)
        return ids

    @cached_property
    def _sites_by_network(self) -> dict[UUID, Optional[UUID]]:
        """The one site the NETWORKS of each host agree on."""
        return derive_host_sites(self.rows[Interface].values(), self.rows[Network], self._never_vote)

    def interface_votes(self, interface: Any) -> Sites:
        """Where an interface is by itself: its network, else the bond it is a
        member of, else where its public addresses come in."""
        if interface.network_id is not None:
            network = self.rows[Network].get(interface.network_id)
            if network is None or network.id in self._never_vote or network.site_id is None:
                return NOWHERE
            return frozenset({network.site_id})
        for device in self.by(Interface, "represents_bond_id", interface.bond_id) if interface.bond_id else ():
            if device.network_id is not None:
                return self.interface_votes(device)
        return _union(*(
            {a.site_id} if a.site_id else self._line_site(a.uplink_id, self._sites_by_network)
            for a in self.by(PublicAddress, "interface_id", interface.id)
        ))

    def _line_site(self, uplink_id: Optional[UUID], host_sites: dict) -> Sites:
        line = self.rows[Uplink].get(uplink_id)
        if line is None:
            return NOWHERE
        if line.port_id is not None:
            return self.at(AppliancePort, line.port_id)
        interface = self.rows[Interface].get(line.interface_id)
        if interface is None:
            return NOWHERE
        site_id = router_line_site(interface, self.rows[Network], self._never_vote, host_sites)
        return NOWHERE if site_id is None else frozenset({site_id})

    def line_sites(self, uplink_id: Optional[UUID]) -> Sites:
        """Where an Internet line is, and with it its addresses."""
        line = self.rows[Uplink].get(uplink_id)
        if line is None or line.interface_id is None:
            return self._line_site(uplink_id, {})
        host_id = getattr(self.rows[Interface].get(line.interface_id), "host_id", None)
        sites = self.host_sites(host_id)
        return self._line_site(uplink_id, {host_id: next(iter(sites))} if len(sites) == 1 else {})

    @cached_property
    def _votes(self) -> dict[UUID, Sites]:
        votes: dict[UUID, set[UUID]] = defaultdict(set)
        for interface in self.rows[Interface].values():
            votes[interface.host_id] |= self.interface_votes(interface)
        return {host_id: frozenset(sites) for host_id, sites in votes.items() if sites}

    def host_sites(self, host_id: Optional[UUID]) -> Sites:
        """Every site one of its interfaces is at; with none, the one IPMaze
        derives from its nodes, else from its cluster."""
        if host_id in self._votes:
            return self._votes[host_id]
        host = self.rows[Host].get(host_id)
        if host is None:
            return NOWHERE
        said = {h: next(iter(s)) if len(s) == 1 else None for h, s in self._votes.items()}
        nodes = {p.parent_host_id for p in self.by(HostParent, "vm_host_id", host_id)}
        members = {m.id for m in self.by(Host, "cluster_id", host.cluster_id)} if host.cluster_id else set()
        site_id = settled_site(said, nodes, members - {host_id})
        return NOWHERE if site_id is None else frozenset({site_id})

    def bond_sites(self, bond: Any) -> Sites:
        if bond.appliance_id is not None:
            return self.at(NetworkAppliance, bond.appliance_id)
        own = _union(*(
            self.interface_votes(i) for i in
            self.by(Interface, "represents_bond_id", bond.id) + self.by(Interface, "bond_id", bond.id)
        ))
        return own or self.at(Host, bond.host_id)

    # ---- what a person kept to `sites` may do ----

    def sees(self, model: type[SQLModel], key: Any, sites: Sites) -> bool:
        kind, row = KINDS[model], self.rows[model].get(key)
        if row is None:
            return False
        if kind.of is not None:
            return self._end_seen(model, row, kind.of, sites)
        if kind.ends:
            return any(self._end_seen(model, row, end, sites) for end in kind.ends)
        touched = self.at(model, key)
        return bool(touched) and touched <= sites if kind.whole else bool(touched & sites)

    def _end_seen(self, model: type[SQLModel], row: Any, column: str, sites: Sites) -> bool:
        end = getattr(row, column)
        return end is not None and self.sees(target_of(model, column), end, sites)

    def changes(self, model: type[SQLModel], key: Any, sites: Sites) -> bool:
        touched = self.at(model, key)
        if KINDS[model].fixed or (model is Network and self.rows[model][key].site_id is None):
            return False
        return bool(touched) and touched <= sites

    def visible(self, sites: Sites) -> dict[type[SQLModel], frozenset]:
        """The ids of what is seen, for each table that has ids."""
        return {
            model: frozenset(key for key in self.rows[model] if self.sees(model, key, sites))
            for model, kind in KINDS.items() if kind.of is None
        }


# ---- the gate on a save ----


def dependents(before: Reach, deleted: Iterable[tuple[type, Any]]) -> dict[tuple[type, Any], bool]:
    """The records that point at these, as the database will treat them:
    whether each goes too. Read off the foreign keys, so a new table is in."""
    found: dict[tuple[type, Any], bool] = {}
    left = list(deleted)
    while left:
        target, key = left.pop()
        for model in KINDS:
            for fk, pointed in references(model):
                if pointed is not target:
                    continue
                goes = fk.ondelete == "CASCADE"
                for row in before.by(model, fk.parent.name, key):
                    at = model, _key(model, row)
                    if goes and not found.get(at):
                        left.append(at)
                    found[at] = goes or found.get(at, False)
    return found


def _key(model: type, row: Any) -> Any:
    keys = tuple(getattr(row, c.name) for c in key_columns(model))
    return keys[0] if len(keys) == 1 else keys


# What has no site of its own and may be left with none: it would vanish.
_VANISH = ((Host, True), (Wifi, False), (Cluster, False))


def refusal(
    before: Reach, after: Reach, touched: dict[tuple[type, Any], str], sites: Sites,
) -> tuple[Optional[str], set[tuple[type, Any]]]:
    """The code a save is refused with, None if it isn't, and the records that
    would vanish, when that is why."""

    def theirs(reach: Reach, model: type, key: Any) -> bool:
        return reach.changes(model, key, sites)

    if any(KINDS[model].stays and how != "changed" for (model, _), how in touched.items()):
        return "outside_your_sites", set()
    deleted = [at for at, how in touched.items() if how == "deleted"]
    if not all(theirs(before, *at) for at in deleted):
        return "outside_your_sites", set()
    pointing = dependents(before, deleted)
    if not all(theirs(before, *at) for at in pointing):
        return "used_outside_your_sites", set()
    if not all(theirs(before, *at) for at, how in touched.items() if how == "changed"):
        return "outside_your_sites", set()
    gone = {
        (model, key) for model, leaves in _VANISH for key in before.rows[model]
        if key in after.rows[model] and before.sees(model, key, sites)
        and not after.sees(model, key, sites) and (leaves or not after.at(model, key))
    }
    if gone:
        return "leaves_your_sites", gone
    for model, key in {*touched, *pointing}:
        row = after.rows[model].get(key)
        if row is None:
            continue
        if not theirs(after, model, key):
            return "outside_your_sites", set()
        old = before.rows[model].get(key)
        for fk, target in references(model):
            value = getattr(row, fk.parent.name)
            if value is None or value == getattr(old, fk.parent.name, None):
                continue
            if not before.sees(target, value, sites) and touched.get((target, value)) != "new":
                return "outside_your_sites", set()
    return None, set()

"""GET /api/search — the records a text or an address finds (#752).

The global search of a workspace too large to have its lists in the browser. A
smaller one, and the offline copy, are searched there, by
`frontend/src/lib/search.ts`: the two find the same rows, in the same order,
with the same second line. `frontend/scripts/search-cases.json` holds both to
it (`tests/test_search_cases.py`, `scripts/check-search.mjs`), so a rule
changed here is changed there.

What a row says is `SearchHit`. The order: what identifies a record (its name,
an address, a MAC, a VLAN) equal to the text, then starting with it, then
containing it; a match in what is said ABOUT a record (a description, a label,
its site) counts as the last; then the name, then the id. The database puts
them in that order and cuts, never this module over a whole list; except the
sites, read whole anyway because their addresses are put together here.

Every read is an ORM SELECT, so an access kept to some sites (#742) matches,
orders and describes with what it sees and nothing else: the filter is on the
session and reaches the subqueries (`tests/test_search.py`). One thing it can't
do: a record they see may have an address on a network they don't, so an
address is matched through `_told` and shown less `_hidden`. The statements are
as many whatever the workspace holds.
"""

import re
from functools import cached_property
from ipaddress import IPv4Network, IPv6Address
from typing import Annotated, Any, Iterable, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import Integer, String, and_, case, cast, exists, literal, or_, union, union_all
from sqlalchemy.orm import aliased
from sqlmodel import Session, func, select

from db_types import folded, ids_in, position_of
from dependencies import RequestContext, get_context, get_session
from models import (
    NETWORK_KIND_MESH, ApplianceAddress, AppliancePort, Cluster, Host, HostLabel, HostParent, InLineDevice, Interface, Label,
    Network, NetworkAppliance, Overlay, PublicAddress, Site, Uplink, Vip, Wifi,
)
from routers._appliance_addresses import load_appliance_addresses
from routers._host_site import load_host_sites
from routers._iface_label import interface_label
from routers._iface_order import interface_sort_key
from routers._public_address_rows import PublicAddressLists, PublicAddressRow
from routers._public_addresses import contains
from routers._scope import scope_list

router = APIRouter()

Kind = Literal["site", "network", "host", "appliance", "vip", "cluster", "wifi", "label", "in-line-device"]
KINDS: tuple[Kind, ...] = ("site", "network", "host", "appliance", "vip", "cluster", "wifi", "label", "in-line-device")
ApplianceKind = Literal["router", "switch", "ap", "vnet", "igw", "natgw", "vpngw", "lb"]
InLineKind = Literal["patch_panel", "wall_socket", "poe_injector", "surge_protector", "modem", "ont"]

Q_MAX = 200
LIMIT_DEFAULT = 8
LIMIT_MAX = 50

EQUAL, STARTS, CONTAINS = 0, 1, 2

# The hosts whose site is worked out first, by name: enough for a page of hits
# unless hundreds in a row have no single site.
_SITE_BLOCK = 200


class SearchLine(BaseModel):
    carrier: Optional[str] = None
    kind: str


class SearchSubnet(BaseModel):
    """`cloud_network`: the virtual network it is in, when its site has the
    same subnet twice (#724)."""
    subnet: str
    cloud_network: Optional[str] = None


class SearchPlace(BaseModel):
    """Where a network is: its site and virtual network, or its mesh VPN."""
    site: Optional[str] = None
    cloud_network: Optional[str] = None
    mesh: Optional[bool] = None
    overlay: Optional[str] = None


class SearchHit(BaseModel):
    """One record, with what its row in the app's search shows; a field that
    has nothing to say is left out.

    `name`: a network's subnet, a host's or a VIP's hostname, a Wi-Fi's SSID.
    `type`: a host's, an appliance's or an in-line device's kind. `address`: the one that matched,
    else the record's first. `mac` and `interface`: a host found by a whole
    MAC, and the interface that has it.

    `found` is why an ADDRESS found the record: `network` = it is in this
    network, or in the `subnets` of this site; `machine` = this machine has it
    as a public address, at `site`; `line` / `free` / `reported` = it comes in
    at this site on `line`, on no line, or is what its agent reports.
    `place`: only for a subnet the workspace has more than once."""
    kind: Kind
    id: UUID
    name: str
    emoji: Optional[str] = None
    type: Optional[str] = None
    found: Optional[Literal["network", "machine", "line", "free", "reported"]] = None
    address: Optional[str] = None
    mac: Optional[str] = None
    interface: Optional[str] = None
    description: Optional[str] = None
    model: Optional[str] = None
    security: Optional[str] = None
    band: Optional[str] = None
    vlan: Optional[int] = None
    gateway: Optional[str] = None
    place: Optional[SearchPlace] = None
    subnets: Optional[list[SearchSubnet]] = None
    line: Optional[SearchLine] = None
    site: Optional[str] = None


class SearchAnswer(BaseModel):
    """`address`: what was asked for, when it is a whole address, in the form
    the API writes it."""
    address: Optional[str] = None
    hits: list[SearchHit]


_V4 = re.compile(r"[0-9]+(?:\.[0-9]+){3}")
_V6 = re.compile(r"[0-9a-fA-F:]*:[0-9a-fA-F:]*")
_MAC = re.compile(r"[0-9a-f]{12}")


def typed_address(text: str) -> Optional[str]:
    """A whole IP as it is typed (`010.20.0.001`), as the API writes it. Not an
    IPv4 written as an IPv6 (`::ffff:c000:201`): no network here holds one."""
    if _V4.fullmatch(text):
        parts = [p.lstrip("0") or "0" for p in text.split(".")]
        return ".".join(parts) if all(len(p) <= 3 and int(p) <= 255 for p in parts) else None
    if _V6.fullmatch(text):
        try:
            ip = IPv6Address(text)
        except ValueError:
            return None
        return None if ip.ipv4_mapped else str(ip)
    return None


def typed_mac(text: str) -> Optional[str]:
    """A whole MAC in any notation (`aabb.ccdd.ee01`), as the API writes it."""
    bare = re.sub(r"[:\-.\s]", "", text).lower()
    return ":".join(bare[i:i + 2] for i in range(0, 12, 2)).upper() if _MAC.fullmatch(bare) else None


def prefixes(address: str) -> list[str]:
    """Every subnet that may hold an IPv4, as subnets are stored."""
    return [str(IPv4Network(f"{address}/{n}", strict=False)) for n in range(33)] if "." in address else []


class _Search:
    def __init__(
        self, session: Session, ctx: RequestContext, q: str, limit: int,
        appliance_kinds: list[str], in_line_kinds: list[str],
    ):
        self.session, self.ctx, self.limit = session, ctx, limit
        self.appliance_kinds = sorted(set(appliance_kinds))
        self.in_line_kinds = sorted(set(in_line_kinds))
        self.text = q.lower()
        self.address = typed_address(q)
        self.mac = typed_mac(q)
        # What was typed as the API writes it, when that is not how it was typed.
        self.forms = [form for form in (self.address, self.mac) if form]

    # ------------------------------------------------------- what matches

    def rank(self, said: Iterable[Optional[str]], about: Iterable[Optional[str]] = ()) -> Optional[int]:
        """How a record already in memory matches, None = it doesn't: the
        rule `_says` and `_about` ask the database."""
        if not self.text:
            return EQUAL
        found = [CONTAINS for value in about if value and self.text in value.lower()]
        for value in filter(None, said):
            at = value.lower().find(self.text)
            if value in self.forms or value.lower() == self.text:
                return EQUAL
            if at >= 0:
                found.append(CONTAINS if at else STARTS)
        return min(found, default=None)

    def _says(self, record: Any, column: Any, *, fold: Any = folded):
        """The records a value identifies, and how well. `fold=func.lower` for
        one that is ASCII: an address, a MAC."""
        value = fold(column)
        at = position_of(value, self.text)
        same = or_(value == self.text, *(column == form for form in self.forms))
        best = case((same, EQUAL), (at == 1, STARTS), else_=CONTAINS)
        return select(record.label("id"), best.label("rank")).where(or_(same, at > 0))

    def _about(self, record: Any, column: Any):
        """The records something said about them matches."""
        return select(record.label("id"), literal(CONTAINS, Integer).label("rank")).where(
            position_of(folded(column), self.text) > 0
        )

    def _known(self, model: Any, ranks: dict[UUID, int]) -> list:
        """Records found some other way, by id."""
        return [
            select(model.id.label("id"), literal(rank, Integer).label("rank"))
            .where(ids_in(self.session, model.id, [i for i, r in ranks.items() if r == rank]))
            for rank in sorted(set(ranks.values()))
        ]

    def _first(self, model: Any, name: Any, reasons: Any) -> list[UUID]:
        """The first records in the search's order, `reasons` being the ways
        to find one, asked for only when there is a text. One may be deleted
        before its row is read: see `_page`."""
        stmt = scope_list(select(model.id), model, self.ctx)
        order = [folded(name), model.id]
        if self.text:
            each = union_all(*reasons()).subquery()
            best = select(each.c.id, func.min(each.c.rank).label("rank")).group_by(each.c.id).subquery()
            stmt = stmt.join(best, best.c.id == model.id)
            order.insert(0, best.c.rank)
        return list(self.session.exec(stmt.order_by(*order).limit(self.limit)).all())

    def _mine(self, stmt: Any, model: Any):
        return scope_list(stmt, model, self.ctx)

    def _told(self, stmt: Any, network_id: Any):
        """Of rows with an address of their own, the ones whose network the
        caller sees too: kept to some sites, they may see a machine and not
        the network of one of its addresses, and every other read then
        withholds the address (`SAID_WITH`, `ENDS` in `site_answers.py`)."""
        if self.ctx.sites is None:
            return stmt
        return stmt.where(or_(network_id.is_(None), network_id.in_(select(Network.id))))

    def _hidden(self, network_ids: Iterable[Optional[UUID]]) -> set[UUID]:
        """`_told` for the rows of a page: the networks the caller can't see."""
        ids = {i for i in network_ids if i is not None}
        if self.ctx.sites is None or not ids:
            return set()
        return ids - set(self.session.exec(select(Network.id).where(ids_in(self.session, Network.id, ids))).all())

    def _rows(self, model: Any, ids: Iterable[UUID]) -> dict[UUID, Any]:
        rows = self.session.exec(select(model).where(ids_in(self.session, model.id, ids))).all()
        return {row.id: row for row in rows}

    def _page(self, model: Any, name: Any, reasons: Any) -> dict[UUID, Any]:
        """`_first`, with their rows; without the ones deleted in between."""
        ids = self._first(model, name, reasons)
        rows = self._rows(model, ids) if ids else {}
        return {i: rows[i] for i in ids if i in rows}

    # -------------------------------------------------- public addresses

    @cached_property
    def lists(self) -> PublicAddressLists:
        return PublicAddressLists(self.session, self.ctx)

    @cached_property
    def sites(self) -> list[Site]:
        return sorted(self.lists.sites.values(), key=lambda s: (s.name, str(s.id)))

    @cached_property
    def public(self) -> Optional[tuple[Site, Optional[PublicAddressRow]]]:
        """The site the public address asked for comes in at, with the
        narrowest record that is or holds it (None = only its agent says so).
        The same value at two sites: the one a machine has."""
        if self.address is None:
            return None
        found = [
            (site, row) for site in self.sites for row in self.lists.site(site.id).rows
            if row.id is not None and self._holds(row.address, self.address)
        ]
        best = None
        for site, row in sorted(found, key=lambda x: x[1].holder is not None):
            if best is None or self._holds(best[1].address, row.address):
                best = (site, row)
        if best is not None:
            return best
        for site in self.sites:
            detected = self.lists.site(site.id).detected
            if detected and detected.address == self.address:
                return site, None
        return None

    @staticmethod
    def _holds(outer: str, inner: str) -> bool:
        return outer == inner or contains(outer, inner)

    @cached_property
    def machine(self) -> Optional[tuple[Kind, UUID, Optional[str]]]:
        """Who has the public address asked for, and the name of its site. A
        subnet around the address says less than whose own IP it is."""
        site, row = self.public or (None, None)
        if row is None or row.holder is None:
            return None
        if row.address != self.address:
            for model in (Interface, Vip):
                own = self._mine(select(model.id), model).where(model.ip == self.address)
                if self.session.exec(self._told(own, model.network_id).limit(1)).first():
                    return None
        holder = row.holder
        where = self.lists.sites.get(holder.site_id or site.id)
        name = where.name if where else None
        if holder.kind == "vip":
            return "vip", holder.id, name
        return ("host", holder.host_id, name) if holder.kind == "interface" else ("appliance", holder.appliance_id, name)

    def _machine(self, kind: Kind) -> dict[UUID, int]:
        return {self.machine[1]: EQUAL} if self.machine and self.machine[0] == kind else {}

    def _as_machine(self, kind: Kind, record_id: UUID) -> Optional[dict]:
        if record_id not in self._machine(kind):
            return None
        return {"found": "machine", "address": self.address, "site": self.machine[2]}

    # ------------------------------------------------------- the networks

    def _twice(self, ids: list[UUID]) -> dict[UUID, tuple[bool, bool]]:
        """Of these networks, whether the workspace, and their own site, have
        the same subnet again (#724)."""
        other = aliased(Network)
        again = self._mine(select(other.id), other).where(other.subnet == Network.subnet, other.id != Network.id)
        here = again.where(or_(other.site_id == Network.site_id, and_(other.site_id.is_(None), Network.site_id.is_(None))))
        rows = self.session.exec(
            select(Network.id, exists(again.correlate(Network)), exists(here.correlate(Network)))
            .where(ids_in(self.session, Network.id, ids))
        ).all()
        return {i: (bool(anywhere), bool(at_site)) for i, anywhere, at_site in rows}

    def _names(self, column: Any, name: Any, ids: Iterable[Optional[UUID]]) -> dict[UUID, str]:
        known = [i for i in ids if i is not None]
        return dict(self.session.exec(select(column, name).where(ids_in(self.session, column, known))).all())

    def _places(self, networks: dict[UUID, Network]) -> dict[UUID, SearchPlace]:
        """Where each of these is, for a subnet the workspace has again."""
        named = [networks[i] for i, (anywhere, _) in self._twice(list(networks)).items() if anywhere]
        sites = self._names(Site.id, Site.name, (n.site_id for n in named))
        cloud = self._names(NetworkAppliance.id, NetworkAppliance.name, (n.cloud_network_id for n in named))
        overlays = self._names(Overlay.network_id, Overlay.name, (n.id for n in named if n.kind == NETWORK_KIND_MESH))
        out = {}
        for n in named:
            if n.kind == NETWORK_KIND_MESH:
                out[n.id] = SearchPlace(mesh=True, overlay=overlays.get(n.id))
            elif n.site_id in sites or n.cloud_network_id in cloud:
                out[n.id] = SearchPlace(site=sites.get(n.site_id), cloud_network=cloud.get(n.cloud_network_id))
        return out

    # ----------------------------------------------------------- the kinds

    def site(self) -> list[SearchHit]:
        holding: dict[UUID, list[Network]] = {}
        if self.address:
            # On nesting, the narrowest network of each place (#717, #724).
            narrowest: dict[UUID, Network] = {}
            rows = self.session.exec(self._mine(select(Network), Network).where(
                Network.subnet.in_(prefixes(self.address)), Network.site_id.is_not(None),
                Network.kind != NETWORK_KIND_MESH,
            )).all()
            for n in sorted(rows, key=lambda n: (-int(n.subnet.split("/")[1]), n.subnet, str(n.id))):
                if n.site_id in self.lists.sites:
                    narrowest.setdefault(n.cloud_network_id or n.site_id, n)
            for n in narrowest.values():
                holding.setdefault(n.site_id, []).append(n)
        at, row = (self.public or (None, None)) if not holding and not self.machine else (None, None)

        found: list[tuple[int, str, str, Site, dict]] = []
        for s in self.sites:
            rows = self.lists.site(s.id)
            rank, shown = EQUAL, {}
            if s.id in holding:
                shown = {"found": "network", "address": self.address}
            elif s is at:
                shown = {"found": "reported" if row is None else "free", "address": self.address}
                line = row and next(
                    (r.line for r in self.lists.recorded if r.line and r.line.uplink.id == row.listed_uplink_id), None
                )
                if line:
                    shown |= {"found": "line", "line": SearchLine(carrier=line.uplink.carrier, kind=line.uplink.kind)}
            else:
                main = self.rank([s.name, rows.main], [s.description])
                # By an address nobody has too; a machine's finds the machine.
                free = [
                    (self.rank([r.address]), i, r.address) for i, r in enumerate(rows.rows)
                    if r.id is not None and r.holder is None and self.rank([r.address]) is not None
                ]
                if main is None and not free:
                    continue
                rank = min([r for r in (main, *(f[0] for f in free)) if r is not None])
                address = rows.main if main is not None else min(free)[2]
                shown = {"address": address} if address else {"description": s.description or None}
            found.append((rank, s.name.lower(), str(s.id), s, shown))
        found = sorted(found, key=lambda f: f[:3])[:self.limit]

        shown_networks = [n for f in found for n in holding.get(f[3].id, ())]
        twice = self._twice([n.id for n in shown_networks]) if shown_networks else {}
        cloud = self._names(NetworkAppliance.id, NetworkAppliance.name, (
            n.cloud_network_id for n in shown_networks if twice.get(n.id, (False, False))[1]
        )) if shown_networks else {}
        return [
            SearchHit(
                kind="site", id=s.id, name=s.name, emoji=s.icon_emoji or None, **shown,
                subnets=[
                    SearchSubnet(subnet=n.subnet, cloud_network=cloud.get(n.cloud_network_id)) for n in holding[s.id]
                ] if s.id in holding else None,
            )
            for _, _, _, s, shown in found
        ]

    def network(self) -> list[SearchHit]:
        around = prefixes(self.address) if self.address else []

        def reasons():
            yield self._mine(self._says(Network.id, Network.subnet, fold=func.lower), Network)
            yield self._mine(self._says(Network.id, Network.gateway, fold=func.lower), Network)
            yield self._mine(self._says(Network.id, cast(Network.vlan, String), fold=func.lower), Network)
            if around:
                yield self._mine(
                    select(Network.id.label("id"), literal(EQUAL, Integer).label("rank"))
                    .where(Network.subnet.in_(around)), Network,
                )

        rows = self._page(Network, Network.subnet, reasons)
        if not rows:
            return []
        places = self._places(rows)
        out = []
        for n in rows.values():
            holds = n.subnet in around
            out.append(SearchHit(
                kind="network", id=n.id, name=n.subnet, vlan=n.vlan, place=places.get(n.id),
                **({"found": "network", "address": self.address} if holds else {"gateway": n.gateway or None}),
            ))
        return out

    def _hosts_at(self, site_ids: Iterable[UUID], *where: Any, fits: Any = None) -> dict[UUID, int]:
        """The hosts at these sites, as the overview derives a host's site
        (`load_host_sites`): enough of them, by name, for a page of hits.
        `fits`, given the site of each, says which of them count."""
        # Whoever may be there: by a network, by a public address of an
        # interface with none, or, when no network says where it is itself, by
        # a node it runs on or by its cluster.
        member, peer = aliased(Host), aliased(Host)
        near = union(
            select(Interface.host_id).join(Network, Network.id == Interface.network_id)
            .where(ids_in(self.session, Network.site_id, site_ids)),
            self._mine(
                select(Interface.host_id).join(PublicAddress, PublicAddress.interface_id == Interface.id)
                .where(Interface.network_id.is_(None)), PublicAddress,
            ),
        ).subquery()
        some = select(near.c.host_id)
        clusters = select(member.cluster_id).where(member.id.in_(some), member.cluster_id.is_not(None))

        def silent(host_id: Any):
            return ~exists(
                select(Interface.id).join(Network, Network.id == Interface.network_id)
                .where(Interface.host_id == host_id, Network.site_id.is_not(None))
                .where(~exists(select(Overlay.id).where(Overlay.network_id == Network.id)))
                # Asked of each guest found: as a join PostgreSQL expects one
                # of them, and compares every guest with every host there.
                .offset(0)
            )

        maybe = union(
            some,
            select(HostParent.vm_host_id).where(HostParent.parent_host_id.in_(some), silent(HostParent.vm_host_id)),
            select(peer.id).where(peer.cluster_id.in_(clusters), silent(peer.id)),
        ).subquery()
        stmt = self._mine(select(Host.id), Host).where(Host.id.in_(select(maybe.c[0])), *where)
        stmt = stmt.order_by(folded(Host.hostname), Host.id)
        wanted, there = set(site_ids), []
        for block in (stmt.limit(_SITE_BLOCK), stmt.offset(_SITE_BLOCK)):
            ids = self.session.exec(block).all()
            sites = load_host_sites(self.session, ids)
            at = {i: sites[i] for i in ids if sites.get(i) in wanted}
            there += at if fits is None else fits(at)
            if len(there) >= self.limit or len(ids) < _SITE_BLOCK:
                break
        return dict.fromkeys(there[:self.limit], CONTAINS)

    def _host_ways(self):
        yield self._mine(self._says(Host.id, Host.hostname), Host)
        yield self._mine(self._about(Host.id, Host.description), Host)
        yield self._mine(
            self._about(HostLabel.host_id, Label.name).join(Label, Label.id == HostLabel.label_id), Label
        )
        yield self._told(
            self._mine(self._says(Interface.host_id, Interface.ip, fold=func.lower), Interface), Interface.network_id
        )
        yield self._mine(self._says(Interface.host_id, Interface.mac, fold=func.lower), Interface)
        yield self._mine(
            self._says(Interface.host_id, PublicAddress.address, fold=func.lower)
            .join(Interface, Interface.id == PublicAddress.interface_id), PublicAddress,
        )
        named = self.session.exec(
            self._mine(select(Site.id), Site).where(position_of(folded(Site.name), self.text) > 0)
        ).all()
        yield from self._known(Host, (self._hosts_at(named) if named else {}) | self._machine("host"))

    def host(self) -> list[SearchHit]:
        rows = self._page(Host, Host.hostname, self._host_ways)
        if not rows:
            return []
        interfaces: dict[UUID, list[Interface]] = {i: [] for i in rows}
        for i in self.session.exec(select(Interface).where(ids_in(self.session, Interface.host_id, rows))).all():
            interfaces[i.host_id].append(i)
        with_mac = {}
        for host_id, own in interfaces.items():
            own.sort(key=interface_sort_key)
            with_mac[host_id] = next((i for i in own if self.mac and i.mac == self.mac), None)
        hidden = self._hidden(i.network_id for own in interfaces.values() for i in own if i.ip)
        networks = self._rows(Network, {i.network_id for i in with_mac.values() if i and i.network_id})
        out = []
        for h in rows.values():
            shown = self._as_machine("host", h.id)
            if shown is None and (i := with_mac[h.id]):
                shown = {"mac": i.mac, "interface": interface_label(i, networks.get(i.network_id))}
            if shown is None:
                address = self._address(
                    [i.ip for i in interfaces[h.id] if i.network_id not in hidden], first=not h.description
                )
                shown = {"address": address} if address else {"description": h.description or None}
            out.append(SearchHit(kind="host", id=h.id, name=h.hostname, type=h.kind, **shown))
        return out

    def _address(self, addresses: Iterable[Optional[str]], *, first: bool = True) -> Optional[str]:
        """The address to show: the one that matches best, else the first."""
        known = [a for a in addresses if a]
        ranked = [(r, n, a) for n, a in enumerate(known) if self.text and (r := self.rank([a])) is not None]
        return min(ranked)[2] if ranked else known[0] if known and first else None

    def _listed(self) -> dict[UUID, int]:
        """The appliances with a public address, or a virtual network's
        range, that matches."""
        out = self._machine("appliance")

        def add(appliance_id: Optional[UUID], address: str) -> None:
            rank = self.rank([address])
            if appliance_id and rank is not None:
                out[appliance_id] = min(rank, out.get(appliance_id, rank))

        if not re.fullmatch(r"[0-9a-f:./]+", self.text):
            return out
        router_of = {
            r.line.uplink.id: r.line.appliance.id for r in self.lists.recorded if r.line and r.line.appliance
        }
        # Every list, not only the sites': a line may be at none.
        for row in self.lists.rows:
            add(router_of.get(row.listed_uplink_id), row.address)
            add(row.holder and row.holder.appliance_id, row.address)
        for i, ranges in self.session.exec(
            self._mine(select(NetworkAppliance.id, NetworkAppliance.ranges), NetworkAppliance)
            .where(NetworkAppliance.ranges.is_not(None))
        ).all():
            for subnet in ranges or ():
                add(i, subnet)
        return out

    def _appliance_ways(self):
        a = NetworkAppliance
        yield self._mine(self._says(a.id, a.name), a)
        yield self._mine(self._about(a.id, a.description), a)
        yield self._mine(self._about(a.id, a.model), a)
        yield self._mine(self._about(a.id, Site.name).join(Site, Site.id == a.site_id), a)
        yield self._told(
            self._mine(self._says(a.id, a.management_ip, fold=func.lower), a), a.management_network_id
        )
        yield self._mine(self._says(a.id, a.management_mac, fold=func.lower), a)
        own = ApplianceAddress
        yield self._told(self._mine(
            self._says(own.appliance_id, own.ip, fold=func.lower).join(a, a.id == own.appliance_id), a
        ), own.network_id)
        port = AppliancePort
        yield self._mine(
            self._says(port.appliance_id, port.mac, fold=func.lower).join(a, a.id == port.appliance_id), a
        )
        if self.appliance_kinds:
            yield self._mine(
                select(a.id.label("id"), literal(CONTAINS, Integer).label("rank"))
                .where(a.kind.in_(self.appliance_kinds)), a,
            )
        yield from self._known(a, self._listed())

    def appliance(self) -> list[SearchHit]:
        rows = self._page(NetworkAppliance, NetworkAppliance.name, self._appliance_ways)
        if not rows:
            return []
        addresses = {i: [(x.management_network_id, x.management_ip)] for i, x in rows.items()}
        for i, further in load_appliance_addresses(self.session, rows).items():
            addresses[i] += [(r.network_id, r.ip) for r in further]
        hidden = self._hidden(network_id for own in addresses.values() for network_id, _ in own)
        lines: dict[UUID, set[UUID]] = {i: set() for i in rows}
        for appliance_id, line_id in self.session.exec(
            select(AppliancePort.appliance_id, Uplink.id).join(Uplink, Uplink.port_id == AppliancePort.id)
            .where(ids_in(self.session, AppliancePort.appliance_id, rows))
        ).all():
            lines[appliance_id].add(line_id)
        out = []
        for x in rows.values():
            shown = self._as_machine("appliance", x.id)
            if shown is None:
                address = self._address([
                    *(ip for network_id, ip in addresses[x.id] if network_id not in hidden),
                    *(r.address for r in self.lists.of(lines[x.id], x.id)), *(x.ranges or ()),
                ])
                shown = {"address": address} if address else {"model": x.model or None}
            out.append(SearchHit(kind="appliance", id=x.id, name=x.name, type=x.kind, **shown))
        return out

    def vip(self) -> list[SearchHit]:
        def reasons():
            yield self._mine(self._says(Vip.id, Vip.hostname), Vip)
            yield self._mine(self._says(Vip.id, Vip.ip, fold=func.lower), Vip)
            yield self._mine(self._about(Vip.id, Vip.description), Vip)
            yield from self._known(Vip, self._machine("vip"))

        return [
            SearchHit(kind="vip", id=i, name=v.hostname, **(self._as_machine("vip", i) or {"address": v.ip}))
            for i, v in self._page(Vip, Vip.hostname, reasons).items()
        ]

    def _named(self, kind: Kind, model: Any) -> list[SearchHit]:
        rows = self._page(model, model.name, lambda: (
            self._mine(self._says(model.id, model.name), model),
            self._mine(self._about(model.id, model.description), model),
        ))
        return [SearchHit(kind=kind, id=i, name=x.name, description=x.description or None) for i, x in rows.items()]

    def cluster(self) -> list[SearchHit]:
        return self._named("cluster", Cluster)

    def in_line_device(self) -> list[SearchHit]:
        d = InLineDevice

        def reasons():
            yield self._mine(self._says(d.id, d.name), d)
            yield self._mine(self._about(d.id, d.description), d)
            yield self._mine(self._about(d.id, d.model), d)
            yield self._mine(self._about(d.id, Site.name).join(Site, Site.id == d.site_id), d)
            if self.in_line_kinds:
                yield self._mine(
                    select(d.id.label("id"), literal(CONTAINS, Integer).label("rank"))
                    .where(d.kind.in_(self.in_line_kinds)), d,
                )

        rows = self._page(d, d.name, reasons)
        sites = self._rows(Site, {x.site_id for x in rows.values() if not x.model}) if rows else {}
        return [SearchHit(
            kind="in-line-device", id=x.id, name=x.name, type=x.kind, model=x.model or None,
            site=sites[x.site_id].name if x.site_id in sites else None,
        ) for x in rows.values()]

    def label(self) -> list[SearchHit]:
        return self._named("label", Label)

    def wifi(self) -> list[SearchHit]:
        ids = self._first(Wifi, Wifi.ssid, lambda: (
            self._mine(self._says(Wifi.id, Wifi.ssid), Wifi),
            *(self._mine(self._about(Wifi.id, c), Wifi) for c in (Wifi.description, Wifi.security, Wifi.band)),
        ))
        if not ids:
            return []
        # Never the password: not matched, not even read.
        rows = {r[0]: r for r in self.session.exec(
            select(Wifi.id, Wifi.ssid, Wifi.description, Wifi.security, Wifi.band)
            .where(ids_in(self.session, Wifi.id, ids))
        ).all()}
        out = []
        for i, ssid, description, security, band in (rows[i] for i in ids if i in rows):
            radio = bool(security or band)
            out.append(SearchHit(
                kind="wifi", id=i, name=ssid, security=security or None, band=band or None,
                description=None if radio else description or None,
            ))
        return out


@router.get("/api/search", response_model=SearchAnswer, response_model_exclude_none=True, tags=["workspace"])
def search_records(
    q: Annotated[str, Query(max_length=Q_MAX)] = "",
    kinds: Annotated[Optional[list[Kind]], Query(max_length=len(KINDS))] = None,
    appliance_kinds: Annotated[Optional[list[ApplianceKind]], Query(max_length=20)] = None,
    in_line_kinds: Annotated[Optional[list[InLineKind]], Query(max_length=20)] = None,
    limit: Annotated[int, Query(ge=1, le=LIMIT_MAX)] = LIMIT_DEFAULT,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The records a text finds: by name, address, MAC (any notation), VLAN,
    description, label, site or model, in any case. A whole address also finds
    the networks and the sites that hold it, and who has it as a public one.
    `kinds` keeps some kinds (all when left out), and each gives its first
    `limit` hits: equal to the text, then starting with it, then containing
    it, then by name. It never says that there are more: a longer text finds
    fewer. No text = the first of each kind by name.

    `appliance_kinds` are kinds of appliance the text names in the caller's
    language ("switch", "Router"): all of theirs are hits too. `in_line_kinds`
    are the same for the in-line devices ("patch panel").

    The documentation pages are not searched here: their text is Markdown and
    a search reads it without the marks. `GET /api/pages` has them."""
    q = q.strip()
    if "\0" in q:  # no stored text has one, and PostgreSQL can't be asked
        return SearchAnswer(hits=[])
    asked = _Search(session, ctx, q, limit, appliance_kinds or [], in_line_kinds or [])
    return SearchAnswer(
        address=asked.address,
        hits=[hit for kind in KINDS if kinds is None or kind in kinds for hit in getattr(asked, kind.replace("-", "_"))()],
    )

"""GET /api/search/choices — what a form's picker offers (#752).

A picker asks for what it needs while one types: no form has the workspace's
hosts, interfaces or appliances in the browser. Each purpose says which records
are eligible, and it says it ONCE, here: the write routes stay the authority on
what may be saved, this is what is worth offering. Where a rule is already
written it is used (`load_router_line_sites`, `_hosts_at`, `upstream`,
`broadcasting`), never repeated.

The matching, the order and what is withheld are the search's (`_Search`), with
two differences. Every WORD of the text must be somewhere in the row ("nas-01
eth1"): with a few rows and no "more", it is how the tenth port of a host is
reached. And the ends that take the same plug come before the others, before
the cut. A row that isn't among the first is never counted nor mentioned.

`chosen` are ids the form already has: their rows come back apart, eligible or
not, matching or not, so that a saved value has its name. One the caller can't
see is not there, and nothing says so.
"""

import re
from functools import cached_property
from typing import Annotated, Any, Callable, Iterable, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import Integer, String, and_, case, cast, literal, or_, union_all
from sqlalchemy.orm import aliased
from sqlmodel import Session, func, select

from api_errors import api_error
from db_types import folded, ids_in, position_of
from dependencies import RequestContext, get_context, get_session
from models import (
    AP_UPLINK_PORT_NUMBER, CLOUD_ADDRESS_KINDS, CLOUD_APPLIANCE_KINDS, NETWORK_KIND_MESH, PORT_PLUGS, ApplianceLink, ApplianceParent, AppliancePort,
    Bond, Cluster, Host, HostLink, HostParent, Interface, InterfaceBridge, Network, NetworkAppliance, Overlay,
    PublicAddress, Site, Uplink, Vip, broadcasting, same_plug,
)
from routers._host_site import load_host_sites, load_router_line_sites
from routers._iface_label import interface_label
from routers._iface_order import interface_sort_key
from routers._port_name import load_unnumbered_indexes
from routers._scope import scoped_get
from routers._wireless_uplink import upstream
from routers.search import (
    _SITE_BLOCK, CONTAINS, EQUAL, LIMIT_MAX, Q_MAX, STARTS, SearchPlace, _Search,
)

router = APIRouter()

Purpose = Literal[
    "host", "node", "interface", "appliance", "uplink", "bridge", "bond", "mesh_peer", "address_holder", "record",
]
ChoiceKind = Literal["host", "interface", "appliance", "port", "vip", "bond"]

CHOICES_DEFAULT = 20
CHOSEN_MAX = 100


class ChoicePort(BaseModel):
    """What a port is named by (#519), in the reader's language."""
    number: int
    label: Optional[str] = None
    printed_number: Optional[int] = None
    number_prefix: Optional[str] = None
    media: Optional[str] = None
    unnumbered_index: Optional[int] = None


class ChoiceEnd(BaseModel):
    media: Optional[str] = None
    speed: Optional[str] = None


class ChoiceUplink(BaseModel):
    """How an access point reaches the network: over the air `through` others,
    the nearest first, and the cable at the end of them."""
    through: list[str] = []
    owner: Optional[str] = None
    owner_type: Optional[str] = None
    port: Optional[ChoicePort] = None
    interface: Optional[str] = None
    hidden: Optional[bool] = None


class Choice(BaseModel):
    """One record a form may choose, with what its row says; a field that has
    nothing to say is left out.

    `name`: a host's or a VIP's hostname, an interface's label, an appliance's
    or a bond's name; a port has `port` instead. `type`: a host's or an
    appliance's kind, a bond's mode. `owner`: the machine an interface, a port
    or a bond is on. `interface`, `interface_id`: a host's own one on the
    network asked about. `place`: only for a subnet the workspace has more
    than once. `other`: it doesn't take the plug of the end asked about.
    `hidden`: an address it has is on a network the caller can't see."""
    kind: ChoiceKind
    id: UUID
    name: str
    type: Optional[str] = None
    owner: Optional[str] = None
    owner_id: Optional[UUID] = None
    owner_type: Optional[str] = None
    role: Optional[str] = None
    description: Optional[str] = None
    model: Optional[str] = None
    cluster: Optional[str] = None
    cluster_id: Optional[UUID] = None
    interface: Optional[str] = None
    interface_id: Optional[UUID] = None
    address: Optional[str] = None
    addressing: Optional[str] = None
    subnet: Optional[str] = None
    place: Optional[SearchPlace] = None
    site: Optional[str] = None
    site_id: Optional[UUID] = None
    media: Optional[str] = None
    speed: Optional[str] = None
    other: Optional[bool] = None
    hidden: Optional[bool] = None
    port: Optional[ChoicePort] = None
    members: Optional[list[ChoiceEnd]] = None
    uplink: Optional[ChoiceUplink] = None


class ChoicesAnswer(BaseModel):
    """`choices`: what may be chosen, the first of them. `chosen`: the ids the
    caller named, in that order."""
    choices: list[Choice]
    chosen: list[Choice]


class _Context(BaseModel):
    """What a purpose is asked about: ids of the caller's scope."""
    host_id: Optional[UUID] = None
    interface_id: Optional[UUID] = None
    port_id: Optional[UUID] = None
    appliance_id: Optional[UUID] = None
    bond_id: Optional[UUID] = None
    site_id: Optional[UUID] = None
    network_id: Optional[UUID] = None


Found = list[tuple[ChoiceKind, list[UUID]]]


class _Choices(_Search):
    def __init__(self, session: Session, ctx: RequestContext, q: str, limit: int, about: _Context, everything: bool):
        super().__init__(session, ctx, q, limit, [], [])
        self.about, self.everything = about, everything
        self.words = [w for w in re.split(r"[\s·]+", self.text) if w]
        # The types of the end asked about: one, or a bond's members' in order.
        self.own: list[Optional[str]] = []

    # ------------------------------------------------------- what matches

    def _typed(self, stmt: Any, names: list, about: Iterable[Any] = ()) -> tuple[Any, list]:
        """The rows every word of the text is somewhere in, and how well they
        match: by `names` first. All are folded already."""
        if not self.words:
            return stmt, []
        values = [*names, *about]
        said = and_(*(or_(*(position_of(v, w) > 0 for v in values)) for w in self.words))
        same = [func.upper(v) == form.upper() for v in values for form in self.forms]
        best = case(
            (or_(*(v == self.text for v in names), *same), EQUAL),
            (or_(*(position_of(v, self.text) == 1 for v in names)), STARTS),
            else_=CONTAINS,
        )
        return stmt.where(or_(said, *same)), [best]

    def _ids(self, stmt: Any) -> list[UUID]:
        return list(self.session.exec(stmt.limit(self.limit)).all())

    def _get(self, model: Any, record_id: Optional[UUID], not_found: str) -> Any:
        """A record the purpose is asked about: a 404 outside the scope."""
        if record_id is None:
            raise api_error("choice_context_missing")
        return scoped_get(self.session, model, record_id, self.ctx, not_found)

    # ------------------------------------------------------------- places

    def _elsewhere(self, site_id: UUID) -> Any:
        """The hosts whose networks all say one other site: theirs by any
        reading of `derive_host_sites`, so there is no need to work it out.
        One with a public address on an interface with no network may have a
        second vote, and is not among them."""
        mesh = select(Overlay.network_id).where(Overlay.network_id.is_not(None))
        public = self._mine(
            select(Interface.host_id).join(PublicAddress, PublicAddress.interface_id == Interface.id)
            .where(Interface.network_id.is_(None)), PublicAddress,
        )
        return (
            self._mine(select(Interface.host_id).join(Network, Network.id == Interface.network_id), Interface)
            .where(Network.id.not_in(mesh), Interface.host_id.not_in(public))
            .group_by(Interface.host_id)
            .having(
                func.count(func.distinct(Network.site_id)) == 1,
                func.count(Network.site_id) == func.count(Network.id),
                func.max(case((Network.site_id == site_id, 1), else_=0)) == 0,
            )
        )

    def _here(self, stmt: Any, site_id: Optional[UUID]) -> list[UUID]:
        """The first interfaces of `stmt` that are at this site, or at none
        that is known (#376): their network's site, else their host's, which
        is derived and so worked out here, for the first ones and, when those
        are not enough, for the rest."""
        if site_id is None:
            return [i for i, _ in self.session.exec(stmt.limit(self.limit)).all()]
        stmt = stmt.where(or_(
            Network.site_id == site_id,
            and_(Network.site_id.is_(None), Interface.host_id.not_in(self._elsewhere(site_id))),
        ))
        there: list[UUID] = []
        for block in (stmt.limit(_SITE_BLOCK), stmt.offset(_SITE_BLOCK)):
            rows = self.session.exec(block).all()
            unknown = [i for i, at in rows if at is None]
            sites = load_router_line_sites(self.session, self._rows(Interface, unknown).values()) if unknown else {}
            there += [i for i, at in rows if at is not None or sites.get(i) in (None, site_id)]
            if len(there) >= self.limit or len(rows) < _SITE_BLOCK:
                break
        return there[:self.limit]

    # --------------------------------------------------------- interfaces

    def _interfaces(self, *first: Any) -> Any:
        """The scope's interfaces that match, with their network's site, in
        order: `first`, how well, then by host and in the host's own order."""
        stmt = self._mine(select(Interface.id, Network.site_id).select_from(Interface), Interface).join(Host, Host.id == Interface.host_id)
        stmt = stmt.outerjoin(Network, Network.id == Interface.network_id).outerjoin(Site, Site.id == Network.site_id)
        # Less an address on a network the caller can't see: see `_told`.
        ip = case((or_(Interface.network_id.is_(None), Network.id.is_not(None)), Interface.ip))
        stmt, rank = self._typed(
            stmt, [folded(Host.hostname), folded(Interface.name), func.lower(ip)],
            [func.lower(Interface.mac), func.lower(Network.subnet), literal("vlan ") + cast(Network.vlan, String),
             folded(Site.name), func.lower(Interface.media), func.lower(Interface.speed)],
        )
        return stmt.order_by(
            *first, *rank, folded(Host.hostname), Host.id, Interface.position.is_(None), Interface.position,
            folded(Interface.name), Interface.id,
        )

    def _plug(self, media: Any) -> tuple[list, list]:
        """The ends that take the same plug as this one: how to order by it,
        and the filter when only those are asked for."""
        family = same_plug(self.own[0])
        if family is None:
            return [], []
        other = and_(media.is_not(None), media.not_in(family))
        return ([case((other, 1), else_=0)], []) if self.everything else ([], [or_(media.is_(None), media.in_(family))])

    def _cable(self) -> Optional[UUID]:
        """The end a cable starts from: its type, and where it is."""
        if self.about.interface_id is None:
            port = self._get(AppliancePort, self.about.port_id, "port_not_found")
            self.own = [port.media]
            return self.session.get(NetworkAppliance, port.appliance_id).site_id
        own = self._get(Interface, self.about.interface_id, "interface_not_found")
        self.own = [own.media]
        return load_router_line_sites(self.session, [own])[own.id]

    def interface(self) -> Found:
        """The host interfaces a cable may end in: a physical host's, free,
        and at the same site (#376)."""
        site_id = self._cable()
        first, fits = self._plug(Interface.media)
        cabled = [
            select(ApplianceLink.peer_interface_id).where(ApplianceLink.peer_interface_id.is_not(None)),
            select(HostLink.interface_a_id), select(HostLink.interface_b_id),
        ]
        stmt = self._interfaces(*first).where(
            Host.kind == "physical", Interface.represents_bond_id.is_(None), Interface.wifi_id.is_(None),
            # A mesh's interface is a tunnel: no cable. So is one on a network
            # the caller can't see: on a site's, they wouldn't see it either.
            or_(Interface.network_id.is_(None), Network.kind != NETWORK_KIND_MESH),
            *(Interface.id.not_in(ends) for ends in cabled), *fits,
        )
        if self.about.interface_id is not None:
            own = self._rows(Interface, [self.about.interface_id])[self.about.interface_id]
            stmt = stmt.where(Interface.host_id != own.host_id)
        return [("interface", self._here(stmt, site_id))]

    def bridge(self) -> Found:
        """The interfaces that may be the bridge of this one: on its own host,
        or on the nodes its VM runs on. Of an appliance: on its nodes."""
        if self.about.appliance_id is not None:
            self._get(NetworkAppliance, self.about.appliance_id, "appliance_not_found")
            nodes = select(ApplianceParent.host_id).where(ApplianceParent.appliance_id == self.about.appliance_id)
            stmt = self._interfaces().where(Interface.host_id.in_(nodes), Interface.bond_id.is_(None))
            return [("interface", self._here(stmt, None))]
        own = self._get(Interface, self.about.interface_id, "interface_not_found")
        same = Interface.host_id == own.host_id
        nodes = select(HostParent.parent_host_id).where(HostParent.vm_host_id == own.host_id)
        attached = select(InterfaceBridge.bridge_interface_id).where(InterfaceBridge.vm_interface_id == own.id)
        taken = [i for i in (own.id, own.bridged_to_interface_id) if i is not None]
        stmt = self._interfaces(case((same, 0), else_=1)).where(or_(
            and_(same, Interface.bond_id.is_(None), Interface.id.not_in(taken)),
            and_(Interface.host_id.in_(nodes), Interface.id.not_in(attached)),
        ))
        return [("interface", self._here(stmt, None))]

    # --------------------------------------------------------- appliances

    def _appliances(self, *first: Any) -> Any:
        a = NetworkAppliance
        stmt, rank = self._typed(self._mine(select(a.id), a), [folded(a.name)], [folded(a.model), folded(a.description)])
        return stmt.order_by(*first, *rank, folded(a.name), a.id)

    def _near(self, site_id: Optional[UUID]) -> list:
        return [] if site_id is None else [NetworkAppliance.site_id == site_id]

    def appliance(self) -> Found:
        """The appliances a cable may end in: a box, at the same site."""
        site_id = self._cable()
        stmt = self._appliances().where(NetworkAppliance.virtual.is_(False), *self._near(site_id))
        if self.about.interface_id is None:
            own = self._rows(AppliancePort, [self.about.port_id])[self.about.port_id]
            stmt = stmt.where(NetworkAppliance.id != own.appliance_id)
        return [("appliance", self._ids(stmt))]

    @cached_property
    def _uplinks(self) -> dict[UUID, UUID]:
        a = NetworkAppliance
        return dict(self.session.exec(
            self._mine(select(a.id, a.wireless_uplink_id), a).where(a.wireless_uplink_id.is_not(None))
        ).all())

    def uplink(self) -> Found:
        """What an access point may go through over the air (#580)."""
        own = self._get(NetworkAppliance, self.about.appliance_id, "appliance_not_found")
        behind = [i for i in self._uplinks if own.id in upstream(i, self._uplinks)]
        return [("appliance", self._ids(self._appliances().where(
            broadcasting(), *self._near(own.site_id), ~ids_in(self.session, NetworkAppliance.id, [own.id, *behind]),
        )))]

    # -------------------------------------------------------------- hosts

    def _host_says(self) -> list:
        """For each word, whether it is in a host's own name or description."""
        return [
            or_(position_of(folded(Host.hostname), w) > 0, func.coalesce(position_of(folded(Host.description), w), 0) > 0)
            for w in self.words
        ]

    def _host_ways(self):
        """And by every word, each in what the host says or in the name of
        its site: the sites that say one are read, then the hosts there."""
        yield from super()._host_ways()
        if not self.words or self.words == [self.text]:
            return
        said = self._host_says()
        yield self._mine(select(Host.id.label("id"), literal(CONTAINS, Integer).label("rank")), Host).where(*said)
        named = [(position_of(folded(Site.name), w) > 0) for w in self.words]
        sites = {
            site_id: says for site_id, *says in self.session.exec(
                self._mine(select(Site.id, *(n.label(f"w{i}") for i, n in enumerate(named))), Site).where(or_(*named))
            )
        }
        if not sites:
            return

        def fits(at: dict[UUID, UUID]) -> list[UUID]:
            own = {
                host_id: says for host_id, *says in self.session.exec(
                    select(Host.id, *(s.label(f"w{i}") for i, s in enumerate(said))).where(ids_in(self.session, Host.id, at))
                )
            }
            return [i for i, site_id in at.items() if i in own and all(a or b for a, b in zip(own[i], sites[site_id]))]

        # What no site says, the host does.
        alone = [s for s, *says in zip(said, *sites.values()) if not any(says)]
        yield from self._known(Host, self._hosts_at(sites, *alone, fits=fits))

    def host(self) -> Found:
        return [("host", self._first(Host, Host.hostname, self._host_ways))]

    def node(self) -> Found:
        """The machines a VM, or a virtual appliance, may run on: physical
        and, once it has one (`host_id`), of the same cluster (#133)."""
        stmt = self._mine(select(Host.id), Host).outerjoin(Cluster, Cluster.id == Host.cluster_id)
        stmt, rank = self._typed(stmt, [folded(Host.hostname)], [folded(Host.description), folded(Cluster.name)])
        stmt = stmt.where(Host.kind == "physical")
        if self.about.host_id is not None:
            node = self._get(Host, self.about.host_id, "host_not_found")
            stmt = stmt.where(Host.cluster_id == node.cluster_id if node.cluster_id else Host.cluster_id.is_(None))
        return [("host", self._ids(stmt.order_by(*rank, folded(Host.hostname), Host.id)))]

    def mesh_peer(self) -> Found:
        """Who may route a site into a mesh: its hosts, its appliances."""
        site = self._get(Site, self.about.site_id, "site_not_found")
        appliances = self._appliances().where(
            NetworkAppliance.site_id == site.id, NetworkAppliance.kind.not_in(CLOUD_APPLIANCE_KINDS),
        )
        return [("host", list(self._hosts_at([site.id], *self._host_says()))), ("appliance", self._ids(appliances))]

    def record(self) -> Found:
        a = NetworkAppliance
        return [*self.host(), ("appliance", self._first(a, a.name, self._appliance_ways))]

    # -------------------------------------------------------------- bonds

    def _bond_media(self, *bond: UUID) -> Any:
        """The members of every bond, or of this one, in their order
        (`_members_of`), by place, and the plug each takes (`same_plug`)."""
        def members(model: Any, *tail: Any) -> Any:
            place = func.row_number().over(
                partition_by=model.bond_id, order_by=(model.bond_order.is_(None), model.bond_order, *tail),
            )
            plug = case(*((model.media.in_(types), i) for i, types in enumerate(PORT_PLUGS)), else_=-1)
            return self._mine(
                select(model.bond_id, place.label("place"), model.media, plug.label("plug")), model,
            ).where(model.bond_id.is_not(None), *(model.bond_id == b for b in bond))

        return union_all(
            members(AppliancePort, AppliancePort.number), members(Interface, Interface.name, Interface.ip),
        ).subquery()

    def bond(self) -> Found:
        """The bonds this one may be cabled to, member by member: a host's
        goes to an appliance's. The ones with a pair of two plugs come last."""
        own = self._get(Bond, self.about.bond_id, "bond_not_found")
        model = Interface if own.appliance_id is None else AppliancePort
        tail = (Interface.name, Interface.ip) if model is Interface else (AppliancePort.number,)
        self.own = list(self.session.exec(
            select(model.media).where(model.bond_id == own.id).order_by(model.bond_order.is_(None), model.bond_order, *tail)
        ).all())
        stmt = self._mine(select(Bond.id), Bond).where(Bond.id != own.id)
        stmt = stmt.outerjoin(Host, Host.id == Bond.host_id)
        stmt = stmt.outerjoin(NetworkAppliance, NetworkAppliance.id == Bond.appliance_id)
        if own.appliance_id is None:
            stmt = stmt.where(Bond.appliance_id.is_not(None))
        owner = func.coalesce(NetworkAppliance.name, Host.hostname)
        stmt, rank = self._typed(stmt, [folded(owner), folded(Bond.name)])
        near, far = self._bond_media(own.id), self._bond_media()
        two_plugs = select(far.c.bond_id).join(near, near.c.place == far.c.place).where(
            near.c.media.is_not(None), far.c.media.is_not(None), or_(near.c.plug != far.c.plug, near.c.plug == -1),
        )
        last = case((Bond.id.in_(two_plugs), 1), else_=0)
        return [("bond", self._ids(stmt.order_by(last, *rank, folded(owner), folded(Bond.name), Bond.id)))]

    # --------------------------------------------------- public addresses

    def _ports(self, *where: Any) -> Any:
        """The scope's ports with what each is named by. `ranked` is the name
        of an unnumbered one, with its rank when it shares its media on its
        appliance: the rule of `unnumbered_indexes` and `port_name`, in SQL.
        In the same read as the rest: a join to the ranks takes SQLite minutes."""
        a, p = NetworkAppliance, AppliancePort
        free = and_(p.printed_number.is_(None), or_(a.kind != "ap", p.number != AP_UPLINK_PORT_NUMBER))
        group = {"partition_by": (p.appliance_id, p.media, free)}
        rank = " " + cast(func.row_number().over(**group, order_by=p.number), String)
        ranked = case((
            and_(free, func.coalesce(p.label, "") == ""),
            func.coalesce(p.media, "Unnumbered port") + case((func.count().over(**group) > 1, rank), else_=""),
        ))
        return self._mine(select(
            p.id, p.number, p.label, p.media, p.role, p.printed_number, (p.number_prefix + cast(p.printed_number, String)).label("printed"),
            a.id.label("owner_id"), a.name.label("owner"), (ranked if self.words else literal(None, String)).label("ranked"),
        ), p).join(a, a.id == p.appliance_id).where(*where).subquery()

    def address_holder(self) -> Found:
        """Who may have a public address of a site: first what usually does,
        a router's port, a cloud component, a host with a line of its own;
        everything there when asked, and always in a cloud. With no site,
        nothing is narrowed."""
        site = None if self.about.site_id is None else self._get(Site, self.about.site_id, "site_not_found")
        near = self._near(site and site.id)
        whole = self.everything or site is None or site.cloud
        a = NetworkAppliance
        components = self._ids(self._appliances().where(a.kind.in_(CLOUD_ADDRESS_KINDS), *near))

        p = self._ports(*near, *([] if whole else [a.kind == "router"])).c
        names = [folded(p.label), folded(p.printed), func.lower(p.ranked)]
        stmt, rank = self._typed(
            select(p.id), [folded(p.owner), *names],
            [literal("port ") + cast(p.printed_number, String), func.lower(p.media), func.lower(p.role)],
        )
        # The one named in full, before those that only have its words: "21" is in "sw-21" too.
        full = or_(*(folded(p.owner) + " " + n == " ".join(self.words) for n in (*names, "port " + names[1])))
        first = [case((full, 0), else_=1)] if self.words else []
        ports = self._ids(stmt.order_by(
            *first, case((p.role == "wan", 0), else_=1), *rank, folded(p.owner), p.owner_id, p.number,
        ))

        stmt = self._interfaces().where(Interface.bond_id.is_(None))
        if not whole:
            own = aliased(Interface)
            stmt = stmt.where(Interface.host_id.in_(
                select(own.host_id).join(Uplink, Uplink.interface_id == own.id)
            ))
        interfaces = self._here(stmt, site and site.id)

        vips = []
        if whole:
            stmt = self._mine(select(Vip.id), Vip).outerjoin(Network, Network.id == Vip.network_id)
            stmt, rank = self._typed(stmt, [folded(Vip.hostname), func.lower(Vip.ip)])
            if site is not None:
                stmt = stmt.where(or_(Network.site_id.is_(None), Network.site_id == site.id))
            vips = self._ids(stmt.order_by(*rank, folded(Vip.hostname), Vip.id))
        machines: Found = [("port", ports), ("interface", interfaces)]
        if site is not None and site.cloud:
            machines.reverse()
        return [("appliance", components), *machines, ("vip", vips)]

    # ------------------------------------------------------- what a row says

    def _network_of(self, networks: dict, places: dict, sites: dict, network_id: Optional[UUID]) -> dict:
        net = networks.get(network_id)
        if net is None:
            return {"hidden": True} if network_id is not None else {}
        return {"subnet": net.subnet, "place": places.get(net.id), "site": sites.get(net.site_id)}

    def _around(self, network_ids: Iterable[Optional[UUID]], site_ids: Iterable[Optional[UUID]] = ()) -> tuple:
        """These networks, the places of the repeated ones, and the names of
        their sites and of `site_ids`."""
        networks = self._rows(Network, {i for i in network_ids if i is not None})
        places = self._places(networks)
        return networks, places, self._names(Site.id, Site.name, {*site_ids, *(n.site_id for n in networks.values())})

    def _interface_rows(self, ids: list[UUID]) -> dict[UUID, Choice]:
        rows = self._rows(Interface, ids)
        hosts = self._rows(Host, {i.host_id for i in rows.values()})
        at = load_router_line_sites(self.session, rows.values())
        around = self._around((i.network_id for i in rows.values()), at.values())
        networks, _, sites = around
        out = {}
        for i in rows.values():
            if (h := hosts.get(i.host_id)) is None:
                continue
            said = self._network_of(*around, i.network_id) | {"site": sites.get(at[i.id]), "site_id": at[i.id]}
            if not said.get("hidden"):
                said |= {"address": i.ip, "addressing": i.addressing}
            out[i.id] = Choice(
                kind="interface", id=i.id, name=interface_label(i, networks.get(i.network_id)), owner=h.hostname,
                owner_id=h.id, owner_type=h.kind, media=i.media, speed=i.speed, other=self._other([i.media]), **said,
            )
        return out

    def _other(self, media: list[Optional[str]]) -> Optional[bool]:
        """A pair of ends with two plugs (`mediaFit` in the SPA)."""
        pairs = ((same_plug(own), far) for own, far in zip(self.own, media))
        return any(family is not None and far is not None and far not in family for family, far in pairs) or None

    def _host_rows(self, ids: list[UUID]) -> dict[UUID, Choice]:
        rows = self._rows(Host, ids)
        own: dict[UUID, list[Interface]] = {i: [] for i in rows}
        for i in self.session.exec(select(Interface).where(ids_in(self.session, Interface.host_id, rows))).all():
            own[i.host_id].append(i)
        hidden = self._hidden(i.network_id for of in own.values() for i in of)
        shown: dict[UUID, Optional[Interface]] = {}
        for host_id, interfaces in own.items():
            interfaces.sort(key=interface_sort_key)
            seen = [i for i in interfaces if i.network_id not in hidden]
            address = self._address([i.ip for i in seen])
            shown[host_id] = next((i for i in seen if i.ip == address), None)
        asked = self.about.network_id
        at = load_host_sites(self.session, rows)
        around = self._around([asked, *(i.network_id for i in shown.values() if i)], at.values())
        clusters = self._names(Cluster.id, Cluster.name, (h.cluster_id for h in rows.values()))
        out = {}
        for h in rows.values():
            i = shown[h.id]
            said = self._network_of(*around, i.network_id) | {"address": i.ip, "addressing": i.addressing} if i else {}
            if asked is not None and (i := next((x for x in own[h.id] if x.network_id == asked), None)):
                said = {"interface": interface_label(i, around[0].get(asked)), "interface_id": i.id, "address": i.ip}
            out[h.id] = Choice(
                kind="host", id=h.id, name=h.hostname, type=h.kind, role=h.role, description=h.description or None,
                cluster=clusters.get(h.cluster_id), cluster_id=h.cluster_id,
                **(said | {"site": around[2].get(at.get(h.id)), "site_id": at.get(h.id)}),
            )
        return out

    def _appliance_rows(self, ids: list[UUID]) -> dict[UUID, Choice]:
        rows = self._rows(NetworkAppliance, ids)
        sites = self._names(Site.id, Site.name, (a.site_id for a in rows.values()))
        hidden = self._hidden(a.management_network_id for a in rows.values())
        uplinks = self._air(rows) if self.about.appliance_id is not None else {}
        return {
            a.id: Choice(
                kind="appliance", id=a.id, name=a.name, type=a.kind, model=a.model or None,
                description=a.description or None, site=sites.get(a.site_id), site_id=a.site_id,
                address=None if a.management_network_id in hidden else a.management_ip, uplink=uplinks.get(a.id),
            )
            for a in rows.values()
        }

    def _air(self, rows: dict[UUID, NetworkAppliance]) -> dict[UUID, ChoiceUplink]:
        """How each of these access points reaches a cable."""
        ways = {a.id: upstream(a.wireless_uplink_id, self._uplinks) for a in rows.values() if a.kind == "ap"}
        names = self._names(NetworkAppliance.id, NetworkAppliance.name, {i for way in ways.values() for i in way})
        roots = {i: way[-1] if way else i for i, way in ways.items()}
        port, far, link = AppliancePort, aliased(AppliancePort), ApplianceLink
        ends: dict[UUID, tuple[Optional[UUID], Optional[UUID]]] = {}
        for appliance_id, port_id, a, b, interface_id in self.session.exec(
            select(port.appliance_id, port.id, link.port_id, link.peer_port_id, link.peer_interface_id)
            .join(link, or_(link.port_id == port.id, link.peer_port_id == port.id))
            .where(ids_in(self.session, port.appliance_id, roots.values()), port.number == AP_UPLINK_PORT_NUMBER)
        ).all():
            ends[appliance_id] = (b if a == port_id else a, interface_id)
        ports = {
            p.id: (p, owner) for p, owner in self.session.exec(
                select(far, NetworkAppliance).join(NetworkAppliance, NetworkAppliance.id == far.appliance_id)
                .where(ids_in(self.session, far.id, [p for p, _ in ends.values() if p]))
            ).all()
        }
        ranks = load_unnumbered_indexes(self.session, {owner.id for _, owner in ports.values()})
        interfaces = self._rows(Interface, [i for _, i in ends.values() if i])
        hosts = self._names(Host.id, Host.hostname, (i.host_id for i in interfaces.values()))
        networks = self._rows(Network, {i.network_id for i in interfaces.values() if i.network_id})
        out = {}
        for i, way in ways.items():
            said: dict = {}
            port_id, interface_id = ends.get(roots[i], (None, None))
            if port_id in ports:
                p, owner = ports[port_id]
                said = {"owner": owner.name, "owner_type": owner.kind, "port": self._port(p, ranks)}
            elif interface_id in interfaces:
                x = interfaces[interface_id]
                said = {"owner": hosts.get(x.host_id), "interface": interface_label(x, networks.get(x.network_id))}
            elif port_id or interface_id:
                said = {"hidden": True}
            out[i] = ChoiceUplink(through=[names[x] for x in way if x in names], **said)
        return out

    @staticmethod
    def _port(p: AppliancePort, ranks: dict[UUID, int]) -> ChoicePort:
        return ChoicePort(
            number=p.number, label=p.label, printed_number=p.printed_number, number_prefix=p.number_prefix or None,
            media=p.media, unnumbered_index=ranks.get(p.id),
        )

    def _port_rows(self, ids: list[UUID]) -> dict[UUID, Choice]:
        rows = self._rows(AppliancePort, ids)
        owners = self._rows(NetworkAppliance, {p.appliance_id for p in rows.values()})
        ranks = load_unnumbered_indexes(self.session, owners)
        return {
            p.id: Choice(
                kind="port", id=p.id, name="", port=self._port(p, ranks), owner=a.name, owner_id=a.id,
                owner_type=a.kind, site_id=a.site_id, media=p.media, speed=p.speed,
            )
            for p in rows.values() if (a := owners.get(p.appliance_id))
        }

    def _vip_rows(self, ids: list[UUID]) -> dict[UUID, Choice]:
        rows = self._rows(Vip, ids)
        networks = self._rows(Network, {v.network_id for v in rows.values() if v.network_id})
        hidden = self._hidden(v.network_id for v in rows.values())
        return {
            v.id: Choice(
                kind="vip", id=v.id, name=v.hostname, address=None if v.network_id in hidden else v.ip,
                site_id=networks[v.network_id].site_id if v.network_id in networks else None,
            )
            for v in rows.values()
        }

    def _bond_rows(self, ids: list[UUID]) -> dict[UUID, Choice]:
        from routers.bonds import _members_of

        rows = self._rows(Bond, ids)
        hosts = self._names(Host.id, Host.hostname, (b.host_id for b in rows.values()))
        appliances = self._rows(NetworkAppliance, {b.appliance_id for b in rows.values() if b.appliance_id})
        members = _members_of(self.session, list(rows.values()))
        out = {}
        for b in rows.values():
            a = appliances.get(b.appliance_id)
            out[b.id] = Choice(
                kind="bond", id=b.id, name=b.name, type=b.mode, owner=a.name if a else hosts.get(b.host_id),
                owner_id=b.appliance_id or b.host_id, owner_type=a.kind if a else None,
                members=[ChoiceEnd(media=m.media, speed=m.speed) for m in members[b.id]],
                other=self._other([m.media for m in members[b.id]]),
            )
        return out

    def answer(self, purpose: Purpose, chosen: list[UUID], apart: bool) -> ChoicesAnswer:
        if self.about.network_id is not None:  # a host's row says its address there
            self._get(Network, self.about.network_id, "network_not_found")
        limit = self.limit
        if apart:
            self.limit += len(chosen)
        found: Found = getattr(self, purpose)()
        if apart:
            found = [(kind, [i for i in ids if i not in chosen][:limit]) for kind, ids in found]
        describe: dict[str, Callable[[list[UUID]], dict[UUID, Choice]]] = {
            "host": self._host_rows, "interface": self._interface_rows, "appliance": self._appliance_rows,
            "port": self._port_rows, "vip": self._vip_rows, "bond": self._bond_rows,
        }
        models = {
            "host": Host, "interface": Interface, "appliance": NetworkAppliance, "port": AppliancePort, "vip": Vip,
            "bond": Bond,
        }
        rows: dict[str, dict[UUID, Choice]] = {}
        named: dict[UUID, Choice] = {}
        for kind, ids in found:
            model = models[kind]
            mine = self.session.exec(
                self._mine(select(model.id), model).where(ids_in(self.session, model.id, chosen))
            ).all() if chosen else []
            rows[kind] = describe[kind]([*ids, *mine]) if ids or mine else {}
            named |= {i: rows[kind][i] for i in mine if i in rows[kind]}
        return ChoicesAnswer(
            choices=[rows[kind][i] for kind, ids in found for i in ids if i in rows[kind]],
            chosen=[named[i] for i in dict.fromkeys(chosen) if i in named],
        )


@router.get(
    "/api/search/choices", response_model=ChoicesAnswer, response_model_exclude_none=True, tags=["workspace"],
)
def search_choices(
    purpose: Annotated[Purpose, Query()],
    q: Annotated[str, Query(max_length=Q_MAX)] = "",
    chosen: Annotated[Optional[list[UUID]], Query(max_length=CHOSEN_MAX)] = None,
    everything: Annotated[bool, Query(alias="all")] = False,
    apart: bool = False,
    host_id: Optional[UUID] = None,
    interface_id: Optional[UUID] = None,
    port_id: Optional[UUID] = None,
    appliance_id: Optional[UUID] = None,
    bond_id: Optional[UUID] = None,
    site_id: Optional[UUID] = None,
    network_id: Optional[UUID] = None,
    limit: Annotated[int, Query(ge=1, le=LIMIT_MAX)] = CHOICES_DEFAULT,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """What a form may choose: the first `limit` records (of each kind) that
    are eligible for the `purpose` and have every word of `q`, and the records
    `chosen` names, whatever they are (with `apart`, only there and not among
    the first as well). It never says that there are more: a
    longer text finds fewer. Saving is judged by the route that saves.

    - `host`: any host. `record`: any host or appliance.
    - `node`: the machines a VM or a virtual appliance may run on; `host_id` =
      one it has already, and then only those of the same cluster.
    - `interface`, `appliance`: the far end of a cable from `interface_id` or
      `port_id`. Interfaces that don't take the same plug only with `all`,
      after the others.
    - `uplink`: what the access point `appliance_id` may go through by air.
    - `bridge`: the bridges for `interface_id`, or for the virtual appliance
      `appliance_id`.
    - `bond`: the other end of `bond_id`.
    - `mesh_peer`: the hosts and the appliances at `site_id`, each host with
      its interface on `network_id`.
    - `address_holder`: who may have a public address of `site_id`; `all` =
      everything there."""
    q = q.strip()
    if "\0" in q:  # no stored text has one, and PostgreSQL can't be asked
        return ChoicesAnswer(choices=[], chosen=[])
    about = _Context(
        host_id=host_id, interface_id=interface_id, port_id=port_id, appliance_id=appliance_id, bond_id=bond_id,
        site_id=site_id, network_id=network_id,
    )
    return _Choices(session, ctx, q, limit, about, everything).answer(purpose, chosen or [], apart)

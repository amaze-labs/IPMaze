"""Asking for one record reads only what is around it (#754), and answers what
the whole list answers for it: on workspaces made at random, for every record,
with and without an access kept to some sites. What it reads is counted, not
timed: it doesn't grow with the rest of the workspace. And it is read in more
than one go, so what goes between two of them is left out of the answer."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Optional
from uuid import UUID

import pytest
from sqlalchemy import delete, event
from sqlmodel import Session, select

import models as m
from api_errors import ApiError
from dependencies import RequestContext, RequestSession, engine
from routers._host_site import hosts_maybe_at, load_host_sites
from routers._public_addresses import load_recorded
from routers._scope import scoped_get
from routers import topology
from routers._topology_rows import TopologyRows
from routers.appliance_overview import read_appliances_overview
from routers.host_overview import read_hosts_overview
from routers.site_overview import SiteOverview, read_sites_overview
from routers.topology import get_topology
from site_access import SiteAccess, limit_session
from tests.test_site_reach_same import _MANY, Odd, connection, long_lists, references  # noqa: F401 (fixtures)
from tests.test_token_limits import without
from token_limits import Limits

SEEN = datetime(2026, 5, 1, tzinfo=timezone.utc)


class Full(Odd):
    """`Odd` says what points at what; here the rows also have the values the
    overviews and the topology are made of."""

    def __init__(self, connection, seed: int):
        self.subnets: dict[UUID, str] = {}
        super().__init__(connection, seed)
        self.seldom()

    def made(self, model: type, **values: Any) -> UUID:
        row = self.row(model, self.tenant)
        for name, value in {**{fk.parent.name: None for fk, _ in references(model)}, **values}.items():
            setattr(row, name, value)
        self.save(row)
        return row.id

    def seldom(self) -> None:
        """What chance alone hardly ever makes: access points one behind the
        other up to a cable, a tunnel between two gateways of ours, a mesh
        that joins two sites a third one has tunnels to, through a router, and
        a line of hosts at no site, cabled one to the next from a site's."""
        here, there, beyond = self.random.sample(self.sites, 3)

        def box(kind: str, site: UUID, **values: Any) -> UUID:
            return self.made(m.NetworkAppliance, kind=kind, integrated_ap=False, site_id=site, **values)

        switch, *aps = box("switch", there), box("ap", here)
        for _ in range(3):
            aps.append(box("ap", here, wireless_uplink_id=aps[-1]))
        ports = [self.made(m.AppliancePort, appliance_id=a, number=n) for a, n in ((aps[0], 0), (switch, 1), (switch, 2))]
        self.made(m.ApplianceLink, port_id=ports[0], peer_port_id=ports[1])
        for site, address in ((here, "198.51.100.40"), (there, "198.51.100.48/29")):
            self.made(m.PublicAddress, site_id=site, appliance_id=box("vpngw", site), address=address)
        self.made(m.SiteVpn, site_a_id=here, site_b_id=there, ip_a="198.51.100.40", ip_b="198.51.100.50")
        self.made(m.SiteVpn, site_a_id=here, site_b_id=beyond, ip_a="198.51.100.40", ip_b="203.0.113.9")
        mesh = self.made(m.Overlay)
        router = self.made(m.OverlayMember, overlay_id=mesh, appliance_id=box("router", there), is_router=True)
        self.made(m.OverlayRoute, overlay_id=mesh, router_member_id=router, site_id=beyond, subnet="10.0.0.0/16")

        nets = [self.made(m.Network, site_id=site, kind="site") for site in (here, there, beyond)]

        def plugs(*on: Optional[UUID]) -> list[UUID]:
            host = self.made(m.Host)
            return [self.made(m.Interface, host_id=host, network_id=net, ip=None) for net in on]

        # The last but one is on two sites' networks: at neither, and its cable
        # to the last one is at the first of the two.
        line = [plugs(nets[0]), plugs(None, None), plugs(None, None), plugs(None, nets[1], nets[2]), plugs(None)]
        for one, other in zip(line, line[1:]):
            self.made(m.HostLink, interface_a_id=one[1] if len(one) > 1 else one[0], interface_b_id=other[0])

    def public(self) -> str:
        return f"198.51.100.{self.random.randrange(32)}"

    def public_subnet(self) -> str:
        size = self.random.choice([28, 29, 30])
        step = 2 ** (32 - size)
        return f"198.51.100.{self.random.randrange(32 // step) * step}/{size}"

    def row(self, model: type, tenant: UUID) -> Any:
        r, row = self.random, super().row(model, tenant)

        def some(*values: Any) -> Any:
            return r.choice(values)

        if model is m.Site:
            row.current_public_ip = some(None, self.public())
            row.cloud = some(False, True)
        elif model is m.Network:
            if row.kind != m.NETWORK_KIND_MESH and r.random() < 0.3:
                row.subnet = self.public_subnet()
            self.subnets[row.id] = row.subnet
        elif model is m.NetworkAppliance:
            row.kind = some("switch", "router", "router", "ap", "ap", "vnet", "igw", "natgw", "vpngw", "lb")
            row.integrated_ap = row.kind == "router" and r.random() < 0.5
            row.virtual = row.kind in m.CLOUD_APPLIANCE_KINDS or (row.kind == "router" and r.random() < 0.3)
            row.poe_needed = some(None, "af") if row.kind == "ap" else None
        elif model is m.AppliancePort:
            row.number = some(0, row.number, row.number)
            row.printed_number = some(None, None, row.number)
            row.media, row.speed = some(None, "RJ45", "SFP", "SFP+"), some(None, "1G", "10G")
            row.role, row.bond_order = some("access", "wan", "uplink"), some(None, 0, 1)
            row.poe_standard = some(None, "af", "at")
            row.poe = row.poe_standard is not None
        elif model is m.ApplianceLink:
            if row.peer_port_id and row.peer_interface_id:  # one far end, as every route stores it
                setattr(row, some("peer_port_id", "peer_interface_id"), None)
        elif model is m.Host:
            row.kind, row.role = some("physical", "virtual"), some(*sorted(m.ALLOWED_HOST_ROLES))
        elif model is m.Interface:
            row.name = some(None, "eth0", "eth1", row.name)
            row.addressing = "static" if row.ip else some("dhcp", "none")
            row.media, row.speed, row.bond_order = some(None, "RJ45"), some(None, "1G"), some(None, 0, 1)
            row.poe_needed = some(None, None, "at")
            if row.ip and row.network_id in self.subnets:
                row.ip = f"{self.subnets[row.network_id].rpartition('.')[0]}.{r.randrange(1, 32)}"
        elif model is m.Uplink:
            row.role = some(*sorted(m.ALLOWED_UPLINK_ROLES))
        elif model is m.PublicAddress:
            row.address = some(self.public(), self.public(), self.public_subnet())
        elif model is m.SiteVpn:
            row.ip_a, row.ip_b = self.public(), self.public()
        elif model is m.InLineDevice:
            row.kind, row.positions = some(*m.ALLOWED_IN_LINE_KINDS), 200
        elif model is m.Overlay:
            row.topology = some("mesh", "hub_spoke")
        elif model is m.OverlayMember:
            row.kind, row.is_router, row.connected = "server", some(True, False), some(True, False)
            row.last_seen, row.overlay_ip = some(None, SEEN), some(None, "100.64.0.9")
        elif model is m.OverlayRoute:
            row.metric, row.enabled = some(10, 20), r.random() < 0.8
            row.subnet = some("10.0.0.0/16", "192.0.2.0/24", self.subnets.get(row.network_id, row.subnet))
        return row

    def more(self, times: int) -> None:
        """As much again, `times` times, that nothing of the first points at
        and that points at nothing of it."""
        ids = self.ids
        for _ in range(times):
            self.ids = {key: [] for key in ids}
            for model, many in _MANY:
                for tenant, count in ((self.tenants[1], 2), (self.tenant, many)):
                    for _ in range(count):
                        self.save(self.row(model, tenant))
        self.ids = ids

    def ctx(self, limits: Optional[Limits] = None) -> RequestContext:
        return RequestContext(user_id=None, username="t", tenant_id=self.tenant, role="viewer", limits=limits)

    def session(self, sites: Optional[frozenset]) -> RequestSession:
        s = RequestSession(self.connection, join_transaction_mode="create_savepoint")
        if sites is not None:
            limit_session(s, self.tenant, SiteAccess(sites))
        return s

    def asked(self, model: type) -> list[UUID]:
        """Every id of the kind, the other workspace's too, and nobody's."""
        return [*self.ids[model, self.tenant], *self.ids[model, self.tenants[1]], self.id()]


def answer(call: Callable[..., Any], *args: Any) -> Any:
    try:
        return call(*args)
    except ApiError as e:
        return e.code


def rows_of_the_list(odd: Full, s: Session, read: Callable[..., list], missing: str, model: type) -> None:
    """Each record alone is its row of the list, or the error."""
    rows = {row.site_id if isinstance(row, SiteOverview) else row.id: row for row in read(None, s, odd.ctx())}
    for i in odd.asked(model):
        assert answer(read, i, s, odd.ctx()) == ([rows[i]] if i in rows else missing), i


@pytest.fixture
def reads():
    """The statements and the rows of a call."""
    done = [0, 0]

    def statement(*_):
        done[0] += 1

    def rows(state):
        if state.is_select:
            found = state.invoke_statement().freeze()
            done[1] += len(found.data)
            return found()

    def of(call, *args) -> tuple[int, int]:
        done[:] = 0, 0
        answer(call, *args)
        return done[0], done[1]

    event.listen(engine, "before_cursor_execute", statement)
    event.listen(Session, "do_orm_execute", rows)
    yield of
    event.remove(engine, "before_cursor_execute", statement)
    event.remove(Session, "do_orm_execute", rows)


def does_not_grow(odd: Full, reads, asked: list[tuple]) -> None:
    """The same rows and trips for each of these, once there is four times as
    much; and the same answer."""
    def costs():
        out = []
        for sites in (None, frozenset(odd.sites[:2])):
            for call, *args in asked:
                with odd.session(sites) as s:
                    out.append((call.__name__, args, reads(call, *args, s, odd.ctx()), answer(call, *args, s, odd.ctx())))
        return out

    before = costs()
    assert any(rows > 20 for _, _, (_, rows), _ in before)  # it does count
    odd.more(3)
    for was, now in zip(before, costs(), strict=True):
        assert was == now


@pytest.mark.parametrize("seed", range(40, 80))
def test_no_host_of_a_site_is_missed(connection, seed):  # noqa: F811
    """`hosts_maybe_at` has every host whose derived Site is one of these."""
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            at = load_host_sites(s, odd.ids[m.Host, odd.tenant])
            for site in odd.sites:
                assert {h for h, where in at.items() if where == site} <= hosts_maybe_at(s, [site])


@pytest.mark.parametrize("seed", range(10))
def test_hosts(connection, seed):  # noqa: F811
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            rows_of_the_list(odd, s, lambda i, *rest: read_hosts_overview(i, None, None, None, *rest), "host_not_found", m.Host)
            every = read_hosts_overview(None, None, None, None, s, odd.ctx())
            for net in odd.asked(m.Network):
                on_it = set(s.exec(select(m.Interface.host_id).join(m.Network, m.Network.id == m.Interface.network_id).where(m.Network.id == net)).all())
                there = [row for row in every if row.id in on_it]
                assert read_hosts_overview(None, net, None, None, s, odd.ctx()) == there, net
                for row in every[:3]:
                    assert read_hosts_overview(row.id, net, None, None, s, odd.ctx()) == [r for r in there if r.id == row.id]


def around(every: list, host: Any) -> list:
    """The rows a host's page shows, picked out of the whole list."""
    rows = {row.id: row for row in every}
    networks = {i.network.id for i in host.interfaces if i.network}
    shown = {host.id, *host.guest_ids, *host.parent_host_ids}
    for guest in host.guest_ids:
        shown.update(rows[guest].parent_host_ids)
    return [
        row for row in every
        if row.id in shown or any(i.network and i.network.id in networks for i in row.interfaces)
    ]


@pytest.mark.parametrize("seed", range(10))
def test_around_a_host(connection, seed):  # noqa: F811
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            every = read_hosts_overview(None, None, None, None, s, odd.ctx())
            rows = {row.id: row for row in every}
            for i in odd.asked(m.Host):
                want = around(every, rows[i]) if i in rows else "host_not_found"
                assert answer(read_hosts_overview, None, None, i, None, s, odd.ctx()) == want, i
            for row in every[:3]:
                near = around(every, row)
                for other in every[:3]:
                    assert read_hosts_overview(other.id, None, row.id, None, s, odd.ctx()) == [r for r in near if r.id == other.id]
                for net in odd.ids[m.Network, odd.tenant][:3]:
                    on_it = read_hosts_overview(None, net, None, None, s, odd.ctx())
                    assert read_hosts_overview(None, net, row.id, None, s, odd.ctx()) == [r for r in near if r in on_it]


def around_a_site(odd: Full, s: Session, site_id: UUID, hosts: list, appliances: list) -> tuple[list, list]:
    """The hosts and the appliances a site's drawings show, picked out of the
    whole lists. The cables are read from their tables: an interface or a port
    may have two here, which the API refuses, and a row shows one."""
    rows = {h.id: h for h in hosts}
    site_of = {n.id: n.site_id for n in s.exec(select(m.Network)).all() if n.tenant_id == odd.tenant}
    here = [a for a in appliances if a.site_id == site_id]
    here_ids = {a.id for a in here}

    def nets(a) -> set:
        return {x.network.id for x in a.addresses} | ({a.management_network.id} if a.management_network else set())

    def at_site(ids) -> set:
        return {i for i in ids if site_of[i] == site_id}

    onward = {n for a in here if a.kind == "router" and a.virtual for n in nets(a) if site_of[n] != site_id}
    wires = s.exec(select(m.ApplianceLink)).all()
    box_of, ports = {p.id: a.id for a in appliances for p in a.ports}, {p.id for a in here for p in a.ports}
    drawn = set(here_ids)
    for x in wires:
        if ports & {x.port_id, x.peer_port_id}:
            drawn |= {box_of.get(x.port_id), box_of.get(x.peer_port_id)}
    for a in here:
        drawn |= {x.id for x in a.pair} | {x.id for x in a.wireless_path[:1]} | {x.id for x in a.wireless_aps}
    for a in appliances:
        routes = a.kind in ("router", "vnet") and a.site_id in {site_of[n] for n in onward}
        if at_site(nets(a)) or nets(a) & onward or routes:
            drawn.add(a.id)
    public = [x.row for x in load_recorded(s, odd.ctx()) if x.site_id == site_id]
    with_address = {x.appliance_id for x in public} | {x.port_id for x in public}
    drawn |= {a.id for a in appliances if with_address & {a.id, *(p.id for p in a.ports)}}
    drawn &= {a.id for a in appliances}

    host_of, ends = {i.id: h for h in hosts for i in h.interfaces}, {i.id: i for h in hosts for i in h.interfaces}
    links = [(x.interface_a_id, x.interface_b_id) for x in s.exec(select(m.HostLink)).all()]
    cables = [(x, y) for a, b in links for x, y in ((a, b), (b, a)) if x in ends and y in ends]
    cabled = {x.peer_interface_id for x in wires if x.port_id in ports}
    shown = {h.id for h in hosts if h.site_id == site_id}
    for h in hosts:
        for i in h.interfaces:
            net = i.network.id if i.network else None
            if (net and site_of[net] == site_id) or (i.uplink and net in onward) or i.id in cabled:
                shown.add(h.id)

    def far_ends(ids, only=lambda i: True) -> set:
        return {host_of[y].id for x, y in cables if host_of[x].id in ids and only(ends[x]) and only(ends[y])}

    at_no_site = lambda i: i.network is None or site_of[i.network.id] is None  # noqa: E731
    more = far_ends(shown) - shown
    while more:
        shown |= more
        more = far_ends({h for h in more if rows[h].site_id is None}, at_no_site) - shown

    shown |= {host_of[x.interface_id].id for x in public if x.interface_id in host_of}

    def nodes(ids) -> set:
        return {n for i in ids for n in rows[i].parent_host_ids}

    shown |= {n for a in appliances if a.id in drawn for n in a.parent_host_ids}
    shown |= nodes(shown)
    shown |= {g for h in shown for g in rows[h].guest_ids if any(i.uplink for i in rows[g].interfaces)}
    shown |= nodes(shown)
    return [h for h in hosts if h.id in shown], [a for a in appliances if a.id in drawn]


@pytest.mark.parametrize("seed", range(20))
def test_around_a_site(connection, seed):  # noqa: F811
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            hosts = read_hosts_overview(None, None, None, None, s, odd.ctx())
            appliances = read_appliances_overview(None, None, s, odd.ctx())
            seen = {row.id for row in s.exec(select(m.Site)).all() if row.tenant_id == odd.tenant}
            for i in odd.asked(m.Site):
                near, boxes = around_a_site(odd, s, i, hosts, appliances) if i in seen else ("site_not_found",) * 2
                assert answer(read_hosts_overview, None, None, None, i, s, odd.ctx()) == near, i
                assert answer(read_appliances_overview, None, i, s, odd.ctx()) == boxes, i
                if i not in seen:
                    continue
                for row in hosts[:3]:
                    assert read_hosts_overview(row.id, None, None, i, s, odd.ctx()) == [r for r in near if r.id == row.id]
                for row in appliances[:3]:
                    assert read_appliances_overview(row.id, i, s, odd.ctx()) == [r for r in boxes if r.id == row.id]


def test_one_host_reads_what_is_around_it(connection, reads):  # noqa: F811
    odd = Full(connection, 1)
    does_not_grow(odd, reads, [
        *((read_hosts_overview, i, None, None, None) for i in odd.asked(m.Host)),
        *((read_hosts_overview, None, i, None, None) for i in odd.asked(m.Network)),
        *((read_hosts_overview, None, None, i, None) for i in odd.asked(m.Host)),
        *((read_hosts_overview, None, None, None, i) for i in odd.asked(m.Site)),
    ])


@pytest.mark.parametrize("seed", range(10))
def test_appliances(connection, seed):  # noqa: F811
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            rows_of_the_list(odd, s, lambda i, *rest: read_appliances_overview(i, None, *rest), "appliance_not_found", m.NetworkAppliance)


def test_one_appliance_reads_what_is_around_it(connection, reads):  # noqa: F811
    odd = Full(connection, 1)
    does_not_grow(odd, reads, [
        *((read_appliances_overview, i, None) for i in odd.asked(m.NetworkAppliance)),
        *((read_appliances_overview, None, i) for i in odd.asked(m.Site)),
    ])


def test_a_site_reads_its_own_wifi_clients(connection, reads):  # noqa: F811
    """Not the ones of a site that only has the far end of a cable (#754)."""
    odd = Full(connection, 1)
    here, there = odd.sites[:2]
    wifi, net = odd.made(m.Wifi), odd.made(m.Network, site_id=there, kind="site")
    ap, switch = (
        odd.made(m.NetworkAppliance, kind=kind, integrated_ap=False, site_id=site)
        for kind, site in (("ap", here), ("switch", there))
    )
    odd.save(m.ApplianceWifi(appliance_id=ap, wifi_id=wifi))
    ports = [odd.made(m.AppliancePort, appliance_id=box, number=90) for box in (ap, switch)]
    odd.made(m.ApplianceLink, port_id=ports[0], peer_port_id=ports[1])

    def cost():
        with odd.session(None) as s:
            return reads(read_appliances_overview, None, here, s, odd.ctx())

    before = cost()
    for _ in range(30):
        odd.made(m.Interface, host_id=odd.made(m.Host), network_id=net, wifi_id=wifi, ip=None)
    assert cost() == before


@pytest.mark.parametrize("seed", range(20))
def test_sites(connection, seed):  # noqa: F811
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            rows_of_the_list(odd, s, read_sites_overview, "site_not_found", m.Site)


def test_one_site_reads_what_is_around_it(connection, reads):  # noqa: F811
    odd = Full(connection, 1)
    does_not_grow(odd, reads, [(read_sites_overview, i) for i in odd.asked(m.Site)])


class Everything(TopologyRows):
    """The whole scope for a graph with a filter, in the order the rows were
    recorded in: what one read gives depends on the index SQLite picks, which
    changes from a database to the next."""

    def __init__(self, session: Any, ctx: RequestContext, site_id: Optional[UUID], network_id: Optional[UUID]):
        if site_id is not None:
            scoped_get(session, m.Site, site_id, ctx, "site_not_found")
        else:
            scoped_get(session, m.Network, network_id, ctx, "network_not_found")
        super().__init__(session, ctx, whole=True)

    def listed(self, name: str) -> list[Any]:
        return sorted(getattr(self, name).values(), key=lambda row: (row.created_at, str(row.id)))


def same_graphs(odd: Full, s: Session, ctx: RequestContext, monkeypatch) -> None:
    """The route picks what is in a graph: here it does from what is around
    the site or the network, and from everything."""
    asked = [*((i, None) for i in odd.asked(m.Site)), *((None, i) for i in odd.asked(m.Network))]
    around = [answer(get_topology, *one, s, ctx) for one in asked]
    with monkeypatch.context() as plain:
        plain.setattr(topology, "load_rows", Everything)
        for one, found in zip(asked, around, strict=True):
            assert found == answer(get_topology, *one, s, ctx), one


@pytest.mark.parametrize("seed", range(8))
def test_topology(connection, seed, monkeypatch):  # noqa: F811
    odd = Full(connection, seed)
    for sites in (None, *odd.some_sites()):
        with odd.session(sites) as s:
            same_graphs(odd, s, odd.ctx(), monkeypatch)


# What a graph with a filter leaves out for a token that doesn't read it.
_LINKS = ("overlays.members", "overlays.routes", "overlays.site_vpns", "networks.cloud_network_id")


@pytest.mark.parametrize("seed", range(3))
def test_topology_of_a_limited_token(connection, seed, monkeypatch):  # noqa: F811
    odd = Full(connection, seed)
    with odd.session(None) as s:
        for hidden in (*((one,) for one in _LINKS), _LINKS):
            same_graphs(odd, s, odd.ctx(without(*hidden)), monkeypatch)


@pytest.mark.parametrize("model", [m.Site, m.Network])
def test_one_graph_reads_what_is_around_it(connection, reads, model):  # noqa: F811
    odd = Full(connection, 8)
    does_not_grow(odd, reads, [
        (get_topology, *((i, None) if model is m.Site else (None, i))) for i in odd.asked(model)
    ])


@pytest.mark.parametrize("model", [m.Site, m.Network])
def test_a_graph_that_is_refused_reads_one_record(connection, reads, model):  # noqa: F811
    """Another workspace's, one at a site they don't see, and nobody's: the
    record is looked for, and nothing around it."""
    odd = Full(connection, 8)
    refused = 0
    for sites in (None, frozenset(odd.sites[:1])):
        with odd.session(sites) as s:
            for i in odd.asked(model):
                one = (i, None) if model is m.Site else (None, i)
                if isinstance(answer(get_topology, *one, s, odd.ctx()), str):
                    refused += 1
                    s.expunge_all()
                    assert reads(get_topology, *one, s, odd.ctx()) == (1, 0), i
    assert refused > 5


_ONE = {
    "host": (m.Host, read_hosts_overview, lambda i: (i, None, None, None)),
    "hosts of a network": (m.Network, read_hosts_overview, lambda i: (None, i, None, None)),
    "around a host": (m.Host, read_hosts_overview, lambda i: (None, None, i, None)),
    "hosts around a site": (m.Site, read_hosts_overview, lambda i: (None, None, None, i)),
    "appliance": (m.NetworkAppliance, read_appliances_overview, lambda i: (i, None)),
    "appliances around a site": (m.Site, read_appliances_overview, lambda i: (None, i)),
    "site": (m.Site, read_sites_overview, lambda i: (i,)),
    "graph of a site": (m.Site, get_topology, lambda i: (i, None)),
    "graph of a network": (m.Network, get_topology, lambda i: (None, i)),
}


@pytest.mark.parametrize("what", _ONE)
def test_what_goes_between_two_reads_is_left_out(connection, what):  # noqa: F811
    """A request reads the rows that point at a record and the record apart:
    for each of its reads, all the rows of that kind but the one asked for are
    deleted just before it. The answer has less in it, and is an answer."""
    model, call, args = _ONE[what]
    odd = Full(connection, 1)

    def deleting_before(nth: int, kept: UUID) -> int:
        """How many reads there were."""
        done = 0

        def one_read(state):
            nonlocal done
            if state.is_select:
                if done == nth:
                    kind = state.statement.column_descriptions[0]["entity"]
                    connection.execute(delete(kind).where(kind.id != kept) if hasattr(kind, "id") else delete(kind))
                done += 1

        undone = connection.begin_nested()
        event.listen(Session, "do_orm_execute", one_read)
        try:
            with odd.session(None) as s:
                call(*args(kept), s, odd.ctx())
        finally:
            event.remove(Session, "do_orm_execute", one_read)
            undone.rollback()
        return done

    for i in odd.ids[model, odd.tenant][:6]:
        nth = 1  # the first looks for the record itself
        while nth < deleting_before(nth, i):
            nth += 1

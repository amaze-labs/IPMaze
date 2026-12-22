"""Overlay model, CRUD, topology and transfer.

The overlay tables are provider-agnostic on purpose (spec D8): the tests
below use `netbird` / `wireguard` as *fixture data only*. Any test that
would only pass for a particular provider string is a bug in the design.
"""

import pytest
from pydantic import ValidationError

from models import OverlayBase, OverlayMemberBase, OverlayRouteBase


# ---------------------------------------------------------------------
# Model-level validation (no HTTP, no database)
# ---------------------------------------------------------------------

def test_overlay_topology_must_be_known():
    assert OverlayBase(name="m", provider="netbird", topology="mesh").topology == "mesh"
    assert OverlayBase(name="m", provider="ipsec", topology="hub_spoke").topology == "hub_spoke"
    with pytest.raises(ValidationError):
        OverlayBase(name="m", provider="netbird", topology="star")


def test_overlay_topology_defaults_to_mesh():
    assert OverlayBase(name="m", provider="wireguard").topology == "mesh"


def test_overlay_provider_is_free_form():
    """D8: a provider nobody has written an integration for is still valid."""
    o = OverlayBase(name="m", provider="something-nobody-planned-for")
    assert o.provider == "something-nobody-planned-for"


def test_overlay_subnet_is_normalised_when_present():
    assert OverlayBase(name="m", provider="p", subnet="100.64.0.5/10").subnet == "100.64.0.0/10"
    assert OverlayBase(name="m", provider="p").subnet is None
    with pytest.raises(ValidationError):
        OverlayBase(name="m", provider="p", subnet="not-a-cidr")


def test_member_kind_must_be_known_and_defaults_to_unknown():
    assert OverlayMemberBase(name="nas").kind == "unknown"
    assert OverlayMemberBase(name="nas", kind="server").kind == "server"
    assert OverlayMemberBase(name="phone", kind="user_device").kind == "user_device"
    with pytest.raises(ValidationError):
        OverlayMemberBase(name="phone", kind="handset")


def test_member_overlay_ip_is_normalised():
    assert OverlayMemberBase(name="nas", overlay_ip="100.64.0.1").overlay_ip == "100.64.0.1"
    with pytest.raises(ValidationError):
        OverlayMemberBase(name="nas", overlay_ip="999.1.1.1")


def test_route_subnet_is_normalised():
    r = OverlayRouteBase(subnet="10.10.5.7/16")
    assert r.subnet == "10.10.0.0/16"
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="nonsense")


def test_route_metric_bounds():
    assert OverlayRouteBase(subnet="10.10.0.0/16").metric == 9999
    assert OverlayRouteBase(subnet="10.10.0.0/16", metric=1).metric == 1
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="10.10.0.0/16", metric=0)
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="10.10.0.0/16", metric=10000)


# ---------------------------------------------------------------------
# Overlay CRUD
# ---------------------------------------------------------------------

def _overlay(api, **kw):
    body = {"name": "mesh", "provider": "netbird", **kw}
    r = api.c.post("/api/overlays", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_create_overlay_returns_201_and_defaults(api):
    o = _overlay(api, name="home-mesh", provider="wireguard")
    assert o["name"] == "home-mesh"
    assert o["provider"] == "wireguard"
    assert o["topology"] == "mesh"
    assert o["network_id"] is None
    assert o["external_source"] is None


def test_overlay_accepts_an_unknown_provider(api):
    """D8: core must not gatekeep which technologies exist."""
    o = _overlay(api, provider="a-vpn-invented-tomorrow")
    assert o["provider"] == "a-vpn-invented-tomorrow"


def test_overlay_rejects_unknown_topology(api):
    r = api.c.post(
        "/api/overlays",
        json={"name": "m", "provider": "p", "topology": "star"},
    )
    assert r.status_code == 422, r.text


def test_overlay_links_a_network(api):
    o = _overlay(api, subnet="100.64.0.0/10")
    net = api.c.get(f"/api/networks/{o['network_id']}").json()
    assert net["kind"] == "mesh" and net["subnet"] == "100.64.0.0/10"


def test_overlay_list_update_delete(api):
    o = _overlay(api, name="m1")
    _overlay(api, name="m2", provider="tailscale")

    r = api.c.get("/api/overlays")
    assert r.status_code == 200
    assert {x["name"] for x in r.json()} == {"m1", "m2"}

    r = api.c.get("/api/overlays?provider=tailscale")
    assert [x["name"] for x in r.json()] == ["m2"]

    r = api.c.put(f"/api/overlays/{o['id']}", json={"description": "lab"})
    assert r.status_code == 200
    assert r.json()["description"] == "lab"
    assert r.json()["name"] == "m1"

    r = api.c.delete(f"/api/overlays/{o['id']}")
    assert r.status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}").status_code == 404


def test_overlay_name_is_unique_per_owner(api):
    _overlay(api, name="dup")
    r = api.c.post("/api/overlays", json={"name": "dup", "provider": "p"})
    assert r.status_code == 409, r.text


def test_overlay_is_invisible_to_another_user(make_client, api):
    from tests.conftest import login, register

    o = _overlay(api, name="alices-mesh")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")

    assert bob.get("/api/overlays").json() == []
    # 404, never 403 — a 403 would confirm the UUID exists.
    assert bob.get(f"/api/overlays/{o['id']}").status_code == 404
    assert bob.put(f"/api/overlays/{o['id']}", json={"name": "x"}).status_code == 404
    assert bob.delete(f"/api/overlays/{o['id']}").status_code == 404


def test_overlay_cannot_link_another_users_network(make_client, api):
    from tests.conftest import login, register

    site = api.site()
    net = api.network(site["id"], subnet="10.9.0.0/24")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    r = bob.post(
        "/api/overlays",
        json={"name": "m", "provider": "p", "network_id": net["id"]},
    )
    assert r.status_code == 404, r.text


def test_deleting_an_overlay_deletes_its_mesh_network(api):
    o = _overlay(api, subnet="100.64.0.0/10")

    assert api.c.delete(f"/api/overlays/{o['id']}").status_code == 200
    assert api.c.get(f"/api/networks/{o['network_id']}").status_code == 404


# ---------------------------------------------------------------------
# Members
# ---------------------------------------------------------------------

def _member(api, overlay_id, **kw):
    body = {"name": "nas", **kw}
    r = api.c.post(f"/api/overlays/{overlay_id}/members", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_member_with_a_host(api):
    o = _overlay(api)
    host = api.host("nas")
    m = _member(api, o["id"], name="nas", kind="server", host_id=host["id"])
    assert m["host_id"] == host["id"]
    assert m["kind"] == "server"
    assert m["connected"] is False
    assert m["is_router"] is False


def test_member_without_a_host_is_allowed(api):
    """D12: a personal device joins the overlay without entering inventory."""
    o = _overlay(api)
    m = _member(api, o["id"], name="phone-a", kind="user_device")
    assert m["host_id"] is None
    assert m["kind"] == "user_device"


def test_several_hostless_members_coexist(api):
    """The uniqueness index is partial — it must not collapse them."""
    o = _overlay(api)
    _member(api, o["id"], name="laptop", kind="user_device")
    _member(api, o["id"], name="phone", kind="user_device")
    r = api.c.get(f"/api/overlays/{o['id']}/members")
    assert len(r.json()) == 2


def test_a_host_joins_an_overlay_once(api):
    o = _overlay(api)
    host = api.host("nas")
    _member(api, o["id"], host_id=host["id"])
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "nas-again", "host_id": host["id"]},
    )
    assert r.status_code == 409, r.text


def test_member_kind_is_validated(api):
    o = _overlay(api)
    r = api.c.post(
        f"/api/overlays/{o['id']}/members", json={"name": "x", "kind": "handset"}
    )
    assert r.status_code == 422, r.text


def test_router_member_requires_a_host(api):
    """A router advertises a Site's subnets, so it is infrastructure."""
    o = _overlay(api)
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "roaming", "is_router": True},
    )
    assert r.status_code == 422, r.text
    assert "host" in r.json()["detail"].lower()


def test_overlay_ip_rejected_when_the_overlay_owns_a_network(api):
    """D6: with a Network, a host member's address belongs on its Interface
    there. A hostless member keeps it in overlay_ip (#401)."""
    o = _overlay(api, subnet="100.64.0.0/10")
    host = api.host("nas")
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "nas", "host_id": host["id"], "overlay_ip": "100.64.0.1"},
    )
    assert r.status_code == 422, r.text

    o2 = _overlay(api, name="no-network")
    m = _member(api, o2["id"], overlay_ip="100.64.0.1")
    assert m["overlay_ip"] == "100.64.0.1"


def test_member_list_filters_by_kind(api):
    o = _overlay(api)
    host = api.host("nas")
    _member(api, o["id"], name="nas", kind="server", host_id=host["id"])
    _member(api, o["id"], name="phone", kind="user_device")

    r = api.c.get(f"/api/overlays/{o['id']}/members?kind=user_device")
    assert [m["name"] for m in r.json()] == ["phone"]


def test_member_update_and_delete(api):
    o = _overlay(api)
    m = _member(api, o["id"], name="nas")
    r = api.c.put(
        f"/api/overlays/{o['id']}/members/{m['id']}",
        json={"connected": True, "client_version": "0.30.1"},
    )
    assert r.status_code == 200
    assert r.json()["connected"] is True
    assert r.json()["client_version"] == "0.30.1"

    assert api.c.delete(f"/api/overlays/{o['id']}/members/{m['id']}").status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/members").json() == []


def test_member_cannot_reference_another_users_host(make_client, api):
    from tests.conftest import login, register

    host = api.host("alices-nas")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    r = bob.post("/api/overlays", json={"name": "bobs", "provider": "p"})
    bob_overlay = r.json()

    r = bob.post(
        f"/api/overlays/{bob_overlay['id']}/members",
        json={"name": "x", "host_id": host["id"]},
    )
    assert r.status_code == 404, r.text


def test_members_of_another_users_overlay_are_404(make_client, api):
    from tests.conftest import login, register

    o = _overlay(api)
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    assert bob.get(f"/api/overlays/{o['id']}/members").status_code == 404


def test_deleting_the_host_removes_the_member(api):
    o = _overlay(api)
    host = api.host("nas")
    _member(api, o["id"], host_id=host["id"])

    assert api.c.delete(f"/api/hosts/{host['id']}").status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/members").json() == []


# ---------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------

SEEN = {"connected": True, "last_seen": "2026-01-01T00:00:00Z"}


def _router_member(api, overlay_id, hostname="gw", name=None):
    host = api.host(hostname)
    return _member(
        api, overlay_id, name=name or hostname, kind="server",
        host_id=host["id"], is_router=True,
    )


def _route(api, overlay_id, site_id, member_id, subnet="10.10.0.0/16", **kw):
    body = {
        "subnet": subnet,
        "site_id": site_id,
        "router_member_id": member_id,
        **kw,
    }
    r = api.c.post(f"/api/overlays/{overlay_id}/routes", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_route_for_a_supernet_has_no_network(api):
    """The alpha case: /16 advertised, only /24s modelled in IPMaze."""
    site = api.site("alpha")
    api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    route = _route(api, o["id"], site["id"], m["id"], subnet="10.10.0.0/16")
    assert route["subnet"] == "10.10.0.0/16"
    assert route["network_id"] is None
    assert route["metric"] == 9999
    assert route["enabled"] is True


def test_route_links_an_exactly_matching_network(api):
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    route = _route(
        api, o["id"], site["id"], m["id"],
        subnet="10.10.100.0/24", network_id=net["id"],
    )
    assert route["network_id"] == net["id"]


def test_route_rejects_a_network_whose_subnet_differs(api):
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m["id"],
            "network_id": net["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_route_rejects_a_network_at_another_site(api):
    site_a = api.site("alpha")
    site_b = api.site("bravo")
    net_b = api.network(site_b["id"], subnet="10.20.0.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.20.0.0/24",
            "site_id": site_a["id"],
            "router_member_id": m["id"],
            "network_id": net_b["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_route_requires_a_router_member(api):
    site = api.site()
    o = _overlay(api)
    host = api.host("nas")
    plain = _member(api, o["id"], name="nas", host_id=host["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": plain["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_route_rejects_a_member_from_another_overlay(api):
    site = api.site()
    o1 = _overlay(api, name="o1")
    o2 = _overlay(api, name="o2")
    m2 = _router_member(api, o2["id"])

    r = api.c.post(
        f"/api/overlays/{o1['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m2["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_two_routers_may_advertise_the_same_subnet(api):
    """Redundancy is N rows, not a flag (D7)."""
    site = api.site("alpha")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")

    _route(api, o["id"], site["id"], m1["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], metric=200)

    r = api.c.get(f"/api/overlays/{o['id']}/routes")
    assert len(r.json()) == 2


def test_the_same_router_cannot_advertise_a_subnet_twice(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m["id"],
        },
    )
    assert r.status_code == 409, r.text


def test_route_list_filters_by_site(api):
    site_a = api.site("alpha")
    site_b = api.site("bravo")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site_a["id"], m["id"], subnet="10.10.0.0/16")
    _route(api, o["id"], site_b["id"], m["id"], subnet="10.20.0.0/16")

    r = api.c.get(f"/api/overlays/{o['id']}/routes?site_id={site_a['id']}")
    assert [x["subnet"] for x in r.json()] == ["10.10.0.0/16"]


def test_route_update_and_delete(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    route = _route(api, o["id"], site["id"], m["id"])

    r = api.c.put(
        f"/api/overlays/{o['id']}/routes/{route['id']}",
        json={"metric": 50, "enabled": False},
    )
    assert r.status_code == 200
    assert r.json()["metric"] == 50
    assert r.json()["enabled"] is False

    assert api.c.delete(
        f"/api/overlays/{o['id']}/routes/{route['id']}"
    ).status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/routes").json() == []


def test_deleting_the_router_member_removes_its_routes(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"])

    assert api.c.delete(
        f"/api/overlays/{o['id']}/members/{m['id']}"
    ).status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/routes").json() == []


def test_deleting_the_linked_network_keeps_the_route(api):
    site = api.site()
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    route = _route(
        api, o["id"], site["id"], m["id"],
        subnet="10.10.100.0/24", network_id=net["id"],
    )

    assert api.c.delete(f"/api/networks/{net['id']}").status_code == 200
    r = api.c.get(f"/api/overlays/{o['id']}/routes")
    assert len(r.json()) == 1
    assert r.json()[0]["network_id"] is None


def test_route_cannot_reference_another_users_site(make_client, api):
    from tests.conftest import login, register

    site = api.site("alices-site")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    o = bob.post("/api/overlays", json={"name": "bobs", "provider": "p"}).json()
    host = bob.post("/api/hosts", json={"hostname": "bobs-gw"}).json()
    m = bob.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "gw", "host_id": host["id"], "is_router": True},
    ).json()

    r = bob.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m["id"],
        },
    )
    assert r.status_code == 404, r.text


# ---------------------------------------------------------------------
# Host site derivation (D11)
# ---------------------------------------------------------------------

def _topo(api, **params):
    r = api.c.get("/api/topology", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _node(topo, node_id):
    return next(n for n in topo["nodes"] if n["id"] == node_id)


def test_an_overlay_network_does_not_blank_a_hosts_site(api):
    """The regression this fix exists for: a server keeps its Site after
    joining an overlay whose Network lives somewhere else."""
    alpha = api.site("alpha")
    lan = api.network(alpha["id"], subnet="10.10.100.0/24")

    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.10.100.5")
    mesh_net = {"id": _overlay(api, subnet="100.64.0.0/10")["network_id"]}
    api.interface(host["id"], "wt0", network_id=mesh_net["id"], ip="100.64.0.1")

    topo = _topo(api)
    assert _node(topo, f"host:{host['id']}")["site_id"] == alpha["id"]


def test_two_real_site_networks_still_make_the_site_ambiguous(api):
    """The existing ambiguity rule is untouched — only overlay networks
    are excused."""
    a = api.site("alpha")
    b = api.site("bravo")
    net_a = api.network(a["id"], subnet="10.10.100.0/24")
    net_b = api.network(b["id"], subnet="10.20.100.0/24")

    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=net_a["id"], ip="10.10.100.5")
    api.interface(host["id"], "eth1", network_id=net_b["id"], ip="10.20.100.5")

    topo = _topo(api)
    assert _node(topo, f"host:{host['id']}")["site_id"] is None


def test_the_overlay_network_node_is_flagged(api):
    site = api.site()
    lan = api.network(site["id"], subnet="10.10.100.0/24")
    mesh_net = {"id": _overlay(api, subnet="100.64.0.0/10")["network_id"]}

    topo = _topo(api)
    assert _node(topo, f"network:{mesh_net['id']}")["data"]["overlay"] is True
    assert _node(topo, f"network:{lan['id']}")["data"]["overlay"] is False


# ---------------------------------------------------------------------
# Topology: overlay node + member edges
# ---------------------------------------------------------------------

def _edges(topo, kind):
    return [e for e in topo["edges"] if e["kind"] == kind]


def test_overlay_node_and_member_edge(api):
    site = api.site("alpha")
    lan = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api, name="mesh", provider="netbird")
    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.10.100.5")
    m = _member(
        api, o["id"], name="nas", kind="server",
        host_id=host["id"], overlay_ip="100.64.0.1", connected=True,
    )

    topo = _topo(api)
    node = _node(topo, f"overlay:{o['id']}")
    assert node["type"] == "overlay"
    assert node["label"] == "mesh"
    assert node["site_id"] is None
    assert node["data"]["provider"] == "netbird"
    assert node["data"]["topology"] == "mesh"
    assert node["data"]["member_count"] == 1

    edges = _edges(topo, "overlay-member")
    assert len(edges) == 1
    assert edges[0]["source"] == f"host:{host['id']}"
    assert edges[0]["target"] == f"overlay:{o['id']}"
    assert edges[0]["layer"] == "logical"
    assert edges[0]["data"]["name"] == "nas"
    assert edges[0]["data"]["kind"] == "server"
    assert edges[0]["data"]["overlay_ip"] == "100.64.0.1"
    assert edges[0]["data"]["connected"] is True
    assert edges[0]["data"]["is_router"] is False
    assert m["id"] == edges[0]["data"]["member_id"]


def test_hostless_member_produces_no_host_node(api):
    """D12: a phone is a node in the mesh, not a phantom host."""
    o = _overlay(api)
    _member(api, o["id"], name="phone-a", kind="user_device")

    topo = _topo(api)
    assert [n for n in topo["nodes"] if n["type"] == "host"] == []
    edges = _edges(topo, "overlay-member")
    assert len(edges) == 1
    assert edges[0]["source"] == f"overlay:{o['id']}"
    assert edges[0]["data"]["kind"] == "user_device"
    assert edges[0]["data"]["name"] == "phone-a"


def test_member_address_comes_from_the_interface_when_there_is_a_network(api):
    """D6: one field in the graph, whichever way the address is stored."""
    o = _overlay(api, subnet="100.64.0.0/10")
    mesh_net = {"id": o["network_id"]}
    host = api.host("nas")
    api.interface(host["id"], "wt0", network_id=mesh_net["id"], ip="100.64.0.7")
    _member(api, o["id"], name="nas", host_id=host["id"])

    topo = _topo(api)
    assert _edges(topo, "overlay-member")[0]["data"]["overlay_ip"] == "100.64.0.7"


# ---------------------------------------------------------------------
# Topology: route edges, containment and redundancy
# ---------------------------------------------------------------------

def test_a_supernet_route_fans_out_to_the_networks_inside_it(api):
    """The alpha case end to end: /16 advertised, /24s drawn."""
    site = api.site("alpha")
    n1 = api.network(site["id"], subnet="10.10.100.0/24")
    n2 = api.network(site["id"], subnet="10.10.200.0/24")
    api.network(site["id"], subnet="192.168.5.0/24")  # outside the /16
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"], subnet="10.10.0.0/16")

    topo = _topo(api)
    edges = _edges(topo, "overlay-route")
    assert {e["target"] for e in edges} == {
        f"network:{n1['id']}", f"network:{n2['id']}"
    }
    assert all(e["source"] == f"overlay:{o['id']}" for e in edges)
    assert all(e["data"]["exact"] is False for e in edges)
    assert all(e["data"]["subnet"] == "10.10.0.0/16" for e in edges)


def test_an_exact_route_is_marked_exact(api):
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(
        api, o["id"], site["id"], m["id"],
        subnet="10.10.100.0/24", network_id=net["id"],
    )

    topo = _topo(api)
    edges = _edges(topo, "overlay-route")
    assert len(edges) == 1
    assert edges[0]["data"]["exact"] is True
    assert edges[0]["data"]["redundant"] is False


def test_two_routers_collapse_into_one_edge(api):
    """D7: redundancy is one edge carrying both routers, not two edges."""
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m1['id']}", json=SEEN
    )
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m2['id']}", json=SEEN
    )
    _route(api, o["id"], site["id"], m1["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=200)

    topo = _topo(api)
    edges = _edges(topo, "overlay-route")
    assert len(edges) == 1
    data = edges[0]["data"]
    assert data["redundant"] is True
    assert data["state"] == "up"
    assert [r["metric"] for r in data["routers"]] == [100, 200]
    assert data["active_router_member_id"] == m1["id"]


def test_a_disconnected_router_degrades_the_set(api):
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m2['id']}", json=SEEN
    )
    _route(api, o["id"], site["id"], m1["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=200)

    data = _edges(_topo(api), "overlay-route")[0]["data"]
    assert data["state"] == "degraded"
    # m1 has the better metric but is disconnected — m2 carries the traffic.
    assert data["active_router_member_id"] == m2["id"]


def test_a_set_with_nothing_usable_is_down(api):
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m['id']}",
        json={"connected": False, "last_seen": "2026-01-01T00:00:00Z"},
    )
    _route(api, o["id"], site["id"], m["id"], subnet="10.10.100.0/24",
           network_id=net["id"])

    data = _edges(_topo(api), "overlay-route")[0]["data"]
    assert data["state"] == "down"
    assert data["active_router_member_id"] is None


def test_a_set_nobody_reports_on_is_untracked(api):
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"], subnet="10.10.100.0/24",
           network_id=net["id"])

    data = _edges(_topo(api), "overlay-route")[0]["data"]
    assert data["state"] is None
    assert data["active_router_member_id"] is None


def test_the_same_cidr_at_two_sites_stays_two_sets(api):
    """Site is part of the group key, so one advertised CIDR reaching two
    sites is two independent sets — and each fans out only to its OWN
    site's networks.

    (A Network cannot be duplicated across sites: uq_network_personal_subnet
    is unique on (user_id, subnet). So the two ends hold different networks
    inside the same advertised supernet, which is the realistic shape.)"""
    a = api.site("alpha")
    b = api.site("bravo")
    net_a = api.network(a["id"], subnet="10.1.0.0/24")
    net_b = api.network(b["id"], subnet="10.2.0.0/24")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw-a")
    m2 = _router_member(api, o["id"], hostname="gw-b")
    _route(api, o["id"], a["id"], m1["id"], subnet="10.0.0.0/8")
    _route(api, o["id"], b["id"], m2["id"], subnet="10.0.0.0/8")

    edges = _edges(_topo(api), "overlay-route")
    assert len(edges) == 2
    assert all(e["data"]["redundant"] is False for e in edges)
    assert all(e["data"]["subnet"] == "10.0.0.0/8" for e in edges)
    # Each set reached its own site's network, never the other's.
    by_target = {e["target"]: e["data"]["site_id"] for e in edges}
    assert by_target[f"network:{net_a['id']}"] == a["id"]
    assert by_target[f"network:{net_b['id']}"] == b["id"]


def test_a_route_matching_nothing_draws_no_network_edge(api):
    site = api.site("alpha")
    api.network(site["id"], subnet="192.168.5.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"], subnet="172.16.0.0/12")

    assert _edges(_topo(api), "overlay-route") == []


# ---------------------------------------------------------------------
# Topology: the site-to-site flow
# ---------------------------------------------------------------------

def _site_pairs(topo):
    return {
        frozenset((e["source"], e["target"]))
        for e in topo["edges"] if e["kind"] == "overlay"
    }


def _routed_site(api, overlay_id, site_name, subnet, ip, hostname):
    """A site with a LAN, a router member on it, and a route for it."""
    site = api.site(site_name)
    net = api.network(site["id"], subnet=subnet)
    host = api.host(hostname)
    api.interface(host["id"], "eth0", network_id=net["id"], ip=ip)
    m = _member(
        api, overlay_id, name=hostname, kind="server",
        host_id=host["id"], is_router=True, connected=True,
        last_seen="2026-01-01T00:00:00Z",
    )
    _route(api, overlay_id, site["id"], m["id"], subnet=subnet,
           network_id=net["id"])
    return site, m


def _plain_site(api, overlay_id, site_name, subnet, ip, hostname):
    """A site whose member is NOT a router — a spoke."""
    site = api.site(site_name)
    net = api.network(site["id"], subnet=subnet)
    host = api.host(hostname)
    api.interface(host["id"], "eth0", network_id=net["id"], ip=ip)
    _member(
        api, overlay_id, name=hostname, kind="server",
        host_id=host["id"], connected=True,
    )
    return site


def test_mesh_joins_every_pair_of_participating_sites(api):
    o = _overlay(api, topology="mesh")
    a, _ = _routed_site(api, o["id"], "alpha", "10.10.0.0/24", "10.10.0.1", "gw-a")
    b, _ = _routed_site(api, o["id"], "bravo", "10.20.0.0/24", "10.20.0.1", "gw-b")
    c, _ = _routed_site(api, o["id"], "charlie", "10.30.0.0/24", "10.30.0.1", "gw-c")

    pairs = _site_pairs(_topo(api))
    assert len(pairs) == 3
    assert frozenset((f"site:{a['id']}", f"site:{b['id']}")) in pairs
    assert frozenset((f"site:{b['id']}", f"site:{c['id']}")) in pairs
    assert frozenset((f"site:{a['id']}", f"site:{c['id']}")) in pairs


def test_hub_spoke_does_not_join_two_spokes(api):
    o = _overlay(api, topology="hub_spoke")
    hub, _ = _routed_site(api, o["id"], "hq", "10.10.0.0/24", "10.10.0.1", "hub-gw")
    s1 = _plain_site(api, o["id"], "branch-a", "10.20.0.0/24", "10.20.0.1", "pc-a")
    s2 = _plain_site(api, o["id"], "branch-b", "10.30.0.0/24", "10.30.0.1", "pc-b")

    pairs = _site_pairs(_topo(api))
    assert frozenset((f"site:{hub['id']}", f"site:{s1['id']}")) in pairs
    assert frozenset((f"site:{hub['id']}", f"site:{s2['id']}")) in pairs
    assert frozenset((f"site:{s1['id']}", f"site:{s2['id']}")) not in pairs
    assert len(pairs) == 2


def test_the_same_fixture_gives_more_edges_in_mesh_than_hub_spoke(api):
    """`topology` is what drives it, not the data."""
    o = _overlay(api, name="as-mesh", topology="mesh")
    _routed_site(api, o["id"], "hq", "10.10.0.0/24", "10.10.0.1", "hub-gw")
    _plain_site(api, o["id"], "branch-a", "10.20.0.0/24", "10.20.0.1", "pc-a")
    _plain_site(api, o["id"], "branch-b", "10.30.0.0/24", "10.30.0.1", "pc-b")

    assert len(_site_pairs(_topo(api))) == 3


def test_hub_spoke_with_no_router_has_no_site_edges(api):
    o = _overlay(api, topology="hub_spoke")
    _plain_site(api, o["id"], "a", "10.10.0.0/24", "10.10.0.1", "pc-a")
    _plain_site(api, o["id"], "b", "10.20.0.0/24", "10.20.0.1", "pc-b")

    assert _site_pairs(_topo(api)) == set()


def test_site_edge_carries_each_end_subnets(api):
    o = _overlay(api, topology="mesh")
    a, _ = _routed_site(api, o["id"], "alpha", "10.10.0.0/24", "10.10.0.1", "gw-a")
    b, _ = _routed_site(api, o["id"], "bravo", "10.20.0.0/24", "10.20.0.1", "gw-b")

    edge = [e for e in _topo(api)["edges"] if e["kind"] == "overlay"][0]
    assert edge["layer"] == "site"
    assert edge["data"]["overlay_name"] == "mesh"
    assert edge["data"]["topology"] == "mesh"
    by_site = {
        edge["source"]: edge["data"]["subnets_at_source"],
        edge["target"]: edge["data"]["subnets_at_target"],
    }
    assert by_site[f"site:{a['id']}"][0]["subnet"] == "10.10.0.0/24"
    assert by_site[f"site:{a['id']}"][0]["state"] == "up"
    assert by_site[f"site:{a['id']}"][0]["router_count"] == 1
    assert by_site[f"site:{b['id']}"][0]["subnet"] == "10.20.0.0/24"


def test_a_hostless_member_contributes_no_site(api):
    o = _overlay(api, topology="mesh")
    _routed_site(api, o["id"], "alpha", "10.10.0.0/24", "10.10.0.1", "gw-a")
    _member(api, o["id"], name="phone-a", kind="user_device")

    assert _site_pairs(_topo(api)) == set()


def test_site_focus_keeps_the_peer_site(api):
    o = _overlay(api, topology="mesh")
    a, _ = _routed_site(api, o["id"], "alpha", "10.10.0.0/24", "10.10.0.1", "gw-a")
    b, _ = _routed_site(api, o["id"], "bravo", "10.20.0.0/24", "10.20.0.1", "gw-b")

    topo = _topo(api, site_id=a["id"])
    assert _site_pairs(topo) == {
        frozenset((f"site:{a['id']}", f"site:{b['id']}"))
    }


# ---------------------------------------------------------------------
# Export / import
# ---------------------------------------------------------------------

def _populated_overlay(api):
    """An overlay worth round-tripping: a linked network, a redundancy
    set, a hostless user device."""
    site = api.site("alpha")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api, name="mesh", provider="netbird", subnet="100.64.0.0/10")
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")
    api.interface(m1["host_id"], "wt0", network_id=o["network_id"], ip="100.64.0.11")
    _member(api, o["id"], name="phone-a", kind="user_device")
    _route(api, o["id"], site["id"], m1["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=100, name="lan")
    _route(api, o["id"], site["id"], m2["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=200, name="lan")
    return o


def test_export_includes_overlays_with_refs_not_uuids(api):
    _populated_overlay(api)

    doc = api.c.get("/api/export").json()
    assert len(doc["overlays"]) == 1
    ov = doc["overlays"][0]
    assert ov["_ref"] == "o_0"
    assert ov["name"] == "mesh"
    assert ov["provider"] == "netbird"
    assert ov["topology"] == "mesh"
    assert ov["subnet"] == "100.64.0.0/10"
    net = next(n for n in doc["networks"] if n["_ref"] == ov["network_ref"])
    assert net["kind"] == "mesh" and net["site_ref"] is None
    assert net["subnet"] == "100.64.0.0/10"
    assert "id" not in ov and "user_id" not in ov

    members = doc["overlay_members"]
    assert len(members) == 3
    assert {m["_ref"] for m in members} == {"om_0", "om_1", "om_2"}
    phone = next(m for m in members if m["kind"] == "user_device")
    assert phone["host_ref"] is None
    assert phone["name"] == "phone-a"

    routes = doc["overlay_routes"]
    assert len(routes) == 2
    assert {r["metric"] for r in routes} == {100, 200}
    assert all(r["overlay_ref"] == "o_0" for r in routes)
    assert all(r["site_ref"] == "s_0" for r in routes)
    assert all(r["network_ref"] is not None for r in routes)
    assert {r["name"] for r in routes} == {"lan"}
    assert {r["router_member_ref"] for r in routes} <= {"om_0", "om_1", "om_2"}


def test_overlay_round_trips_through_import(make_client, api):
    from tests.conftest import login, register

    _populated_overlay(api)
    doc = api.c.get("/api/export").json()

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    r = bob.post("/api/import", json=doc)
    assert r.status_code == 200, r.text

    overlays = bob.get("/api/overlays").json()
    assert len(overlays) == 1
    o = overlays[0]
    assert o["name"] == "mesh"
    assert o["provider"] == "netbird"
    # Not exported, so not restored: the copy is the importer's own.
    assert o["external_source"] is None
    # The mesh's range comes back as the mesh network it owns (#343), with
    # the router's interface on it.
    assert o["subnet"] == "100.64.0.0/10"
    mesh = bob.get(f"/api/networks/{o['network_id']}").json()
    assert mesh["kind"] == "mesh" and mesh["site_id"] is None
    assert mesh["subnet"] == "100.64.0.0/10"
    wt0 = [i for i in bob.get("/api/interfaces").json() if i["network_id"] == mesh["id"]]
    assert [(i["name"], i["ip"]) for i in wt0] == [("wt0", "100.64.0.11")]

    members = bob.get(f"/api/overlays/{o['id']}/members").json()
    assert len(members) == 3
    assert sum(1 for m in members if m["host_id"] is None) == 1
    assert sum(1 for m in members if m["is_router"]) == 2

    routes = bob.get(f"/api/overlays/{o['id']}/routes").json()
    assert len(routes) == 2
    assert {r["metric"] for r in routes} == {100, 200}
    assert all(r["network_id"] is not None for r in routes)
    assert {r["name"] for r in routes} == {"lan"}

    # The redundancy set survived as a set: still one collapsed edge.
    topo = bob.get("/api/topology").json()
    route_edges = [e for e in topo["edges"] if e["kind"] == "overlay-route"]
    assert len(route_edges) == 1
    assert route_edges[0]["data"]["redundant"] is True


def test_import_rejects_a_dangling_overlay_ref(user_client):
    doc = {
        "$schema": "ipmaze-export-v1",
        "overlays": [
            {"_ref": "o_0", "name": "m", "provider": "p", "topology": "mesh"}
        ],
        "overlay_members": [
            {
                "_ref": "om_0",
                "overlay_ref": "o_NOPE",
                "name": "x",
                "kind": "unknown",
            }
        ],
    }
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    assert "o_NOPE" in r.json()["detail"]


# ---------------------------------------------------------------------
# Tenant scope and service-account ownership
# ---------------------------------------------------------------------

def test_tenant_scope_and_service_account_ownership(api, make_client):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    hdrs = {"X-Tenant-ID": tenant["id"]}

    # A tenant-scope overlay created by the human admin.
    r = api.c.post(
        "/api/overlays", json={"name": "human-mesh", "provider": "p"}, headers=hdrs
    )
    assert r.status_code == 201, r.text
    assert r.json()["tenant_id"] == tenant["id"]
    assert r.json()["user_id"] is not None

    # A service account creates rows attributed to the TOKEN, not a user.
    tok = api.c.post(
        f"/api/tenants/{tenant['id']}/tokens",
        json={"name": "agent", "role": "manager"},
    ).json()
    svc = make_client()
    auth = {"Authorization": f"Bearer {tok['token']}"}

    r = svc.post(
        "/api/overlays", json={"name": "agent-mesh", "provider": "p"}, headers=auth
    )
    assert r.status_code == 201, r.text
    row = r.json()
    assert row["tenant_id"] == tenant["id"]
    assert row["user_id"] is None
    assert row["created_by_token_id"] == tok["id"]

    # Every member of the tenant sees every row in it, whoever made it.
    assert {o["name"] for o in api.c.get("/api/overlays", headers=hdrs).json()} == {
        "human-mesh", "agent-mesh"
    }
    assert {o["name"] for o in svc.get("/api/overlays", headers=auth).json()} == {
        "human-mesh", "agent-mesh"
    }

    # Personal scope never mixes with tenant scope.
    assert api.c.get("/api/overlays").json() == []


def test_a_viewer_token_cannot_write_overlays(api, make_client):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    tok = api.c.post(
        f"/api/tenants/{tenant['id']}/tokens",
        json={"name": "ro", "role": "viewer"},
    ).json()
    svc = make_client()
    auth = {"Authorization": f"Bearer {tok['token']}"}

    r = svc.post("/api/overlays", json={"name": "m", "provider": "p"}, headers=auth)
    assert r.status_code == 403, r.text
    assert svc.get("/api/overlays", headers=auth).status_code == 200


# ---------------------------------------------------------------------
# The hand-built overlay (D10): no integration, no Network, no liveness
# ---------------------------------------------------------------------

def test_a_hand_built_overlay_produces_the_whole_view(api):
    """An operator running WireGuard from hand-written configs gets the
    same site-to-site view an integration would produce."""
    a = api.site("alpha")
    b = api.site("bravo")
    lan_a = api.network(a["id"], subnet="10.10.100.0/24")
    lan_b = api.network(b["id"], subnet="10.20.100.0/24")

    gw_a = api.host("gw-a")
    gw_b = api.host("gw-b")
    api.interface(gw_a["id"], "eth0", network_id=lan_a["id"], ip="10.10.100.1")
    api.interface(gw_b["id"], "eth0", network_id=lan_b["id"], ip="10.20.100.1")

    o = _overlay(api, name="wg", provider="wireguard")
    assert o["network_id"] is None
    assert o["external_source"] is None

    m_a = _member(
        api, o["id"], name="gw-a", kind="server",
        host_id=gw_a["id"], is_router=True, overlay_ip="10.99.0.1",
    )
    m_b = _member(
        api, o["id"], name="gw-b", kind="server",
        host_id=gw_b["id"], is_router=True, overlay_ip="10.99.0.2",
    )
    _member(api, o["id"], name="thinkpad", kind="user_device")

    _route(api, o["id"], a["id"], m_a["id"], subnet="10.10.100.0/24",
           network_id=lan_a["id"])
    _route(api, o["id"], b["id"], m_b["id"], subnet="10.20.100.0/24",
           network_id=lan_b["id"])

    topo = _topo(api)

    # Member edges exist, with the addresses the operator typed.
    member_edges = _edges(topo, "overlay-member")
    assert len(member_edges) == 3
    assert {e["data"]["overlay_ip"] for e in member_edges} == {
        "10.99.0.1", "10.99.0.2", None
    }

    # Nobody reports on this mesh, so no path has a state (untracked, not
    # down) — and the routes and site edges are there all the same.
    route_edges = _edges(topo, "overlay-route")
    assert len(route_edges) == 2
    assert all(e["data"]["state"] is None for e in route_edges)

    assert _site_pairs(topo) == {
        frozenset((f"site:{a['id']}", f"site:{b['id']}"))
    }

    # Both gateways keep their real Site — no overlay Network to confuse
    # the derivation.
    assert _node(topo, f"host:{gw_a['id']}")["site_id"] == a["id"]
    assert _node(topo, f"host:{gw_b['id']}")["site_id"] == b["id"]


def test_route_set_without_any_report_is_untracked():
    from types import SimpleNamespace
    from uuid import uuid4
    from routers._overlay_state import route_set_state

    a = SimpleNamespace(id=uuid4(), connected=False, last_seen=None)
    b = SimpleNamespace(id=uuid4(), connected=False, last_seen=None)
    members = {a.id: a, b.id: b}
    rows = [
        SimpleNamespace(router_member_id=a.id, enabled=True),
        SimpleNamespace(router_member_id=b.id, enabled=True),
    ]
    assert route_set_state(rows, members) is None


def test_route_set_with_a_report_is_down():
    from datetime import datetime
    from types import SimpleNamespace
    from uuid import uuid4
    from routers._overlay_state import route_set_state

    a = SimpleNamespace(id=uuid4(), connected=False, last_seen=datetime(2026, 1, 1))
    rows = [SimpleNamespace(router_member_id=a.id, enabled=True)]
    assert route_set_state(rows, {a.id: a}) == "down"


def test_worst_state():
    from routers._overlay_state import worst_state

    assert worst_state([None, "up", "degraded"]) == "degraded"
    assert worst_state(["up", "down", "degraded"]) == "down"
    assert worst_state([None, None]) is None
    assert worst_state([]) is None


# ---------------------------------------------------------------------
#  Edits that end what a row says (#555), appliance-only sites (#556)
# ---------------------------------------------------------------------

@pytest.mark.parametrize("change", ["subnet", "site"])
def test_a_network_edit_ends_the_exact_match_of_a_route(api, change):
    a, b = api.site("a"), api.site("b")
    net = api.network(a["id"], "10.10.0.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    r = _route(api, o["id"], a["id"], m["id"], "10.10.0.0/24", network_id=net["id"])
    # An edit that keeps the match keeps the link.
    assert api.c.put(f"/api/networks/{net['id']}", json={"description": "x", "subnet": "10.10.0.0/24"}).status_code == 200
    url = f"/api/overlays/{o['id']}/routes"
    assert api.c.get(url).json()[0]["network_id"] == net["id"]

    body = {"subnet": "10.10.0.0/23"} if change == "subnet" else {"site_id": b["id"]}
    assert api.c.put(f"/api/networks/{net['id']}", json=body).status_code == 200
    assert api.c.get(url).json()[0]["network_id"] is None
    res = api.c.put(f"{url}/{r['id']}", json={"enabled": False})
    assert res.status_code == 200, res.text


def test_a_member_with_routes_stays_a_router(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    r = _route(api, o["id"], site["id"], m["id"])
    url = f"/api/overlays/{o['id']}"
    res = api.c.put(f"{url}/members/{m['id']}", json={"is_router": False})
    assert res.status_code == 409 and res.json()["code"] == "member_has_routes", res.text
    assert api.c.put(f"{url}/members/{m['id']}", json={"connected": True}).status_code == 200
    assert api.c.delete(f"{url}/routes/{r['id']}").status_code == 200
    assert api.c.put(f"{url}/members/{m['id']}", json={"is_router": False}).status_code == 200


def test_an_overlay_shows_at_the_site_of_its_appliance(api):
    a, b = api.site("a"), api.site("b")
    gws = [api.appliance(s["id"], n, kind="router") for s, n in ((a, "gw-a"), (b, "gw-b"))]
    o = _overlay(api)
    for gw in gws:
        _member(api, o["id"], name=gw["name"], appliance_id=gw["id"], is_router=True)
    alone = _overlay(api, name="elsewhere")
    _member(api, alone["id"], name="gw-b", appliance_id=gws[1]["id"])

    topo = _topo(api, site_id=a["id"])
    assert _node(topo, f"overlay:{o['id']}")
    ids = {n["id"] for n in topo["nodes"]}
    assert f"overlay:{alone['id']}" not in ids
    # Both ends of the site pair are there, as with host members.
    assert f"site:{b['id']}" in ids
    assert _site_pairs(topo) == _site_pairs(_topo(api))


def test_an_interface_without_a_network_says_null(api):
    api.interface(api.host("srv")["id"], "eth0")
    node = next(n for n in _topo(api)["nodes"] if n["type"] == "host")
    assert node["data"]["interfaces"][0]["network_id"] is None

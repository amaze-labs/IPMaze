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
    site = api.site()
    net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=net["id"], subnet="100.64.0.0/10")
    assert o["network_id"] == net["id"]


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


def test_deleting_an_overlay_leaves_its_network(api):
    site = api.site()
    net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=net["id"])

    assert api.c.delete(f"/api/overlays/{o['id']}").status_code == 200
    assert api.c.get(f"/api/networks/{net['id']}").status_code == 200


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
    m = _member(api, o["id"], name="andrea-iphone", kind="user_device")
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
    """D6: with a Network, the address belongs on an Interface there."""
    site = api.site()
    net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=net["id"])
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "nas", "overlay_ip": "100.64.0.1"},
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

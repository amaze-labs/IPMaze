"""Mesh networks (#343): a network's kind, and an overlay route's name."""

from __future__ import annotations

from uuid import uuid4

import pytest
from pydantic import ValidationError

from models import NetworkCreate, OverlayRouteBase


def _codes(exc: ValidationError) -> list[str]:
    return [e["type"] for e in exc.errors()]


def test_kind_defaults_to_site():
    assert NetworkCreate(name="lan", subnet="10.20.0.0/24", site_id=uuid4()).kind == "site"


def test_unknown_kind_is_rejected():
    with pytest.raises(ValidationError) as exc:
        NetworkCreate(subnet="10.20.0.0/24", site_id=uuid4(), kind="vpn")
    assert _codes(exc.value) == ["network_kind_invalid"]


def test_site_network_needs_a_site():
    with pytest.raises(ValidationError) as exc:
        NetworkCreate(name="lan", subnet="10.20.0.0/24")
    assert _codes(exc.value) == ["site_network_needs_site"]


def test_mesh_network_without_site_is_accepted():
    net = NetworkCreate(subnet="100.64.0.0/10", kind="mesh")
    assert net.kind == "mesh" and net.site_id is None


@pytest.mark.parametrize(
    "fields",
    [
        {"site_id": uuid4()},
        {"gateway": "100.64.0.1"},
        {"dhcp_start": "100.64.0.10", "dhcp_end": "100.64.0.20"},
        {"dhcp_dns": ["1.1.1.1"]},
        {"vlan": 10},
        {"wifi_id": uuid4()},
    ],
)
def test_mesh_network_has_no_site_gateway_dhcp_vlan_wifi(fields):
    with pytest.raises(ValidationError) as exc:
        NetworkCreate(subnet="100.64.0.0/10", kind="mesh", **fields)
    assert _codes(exc.value) == ["mesh_network_fields"]


def test_route_name_is_optional():
    assert OverlayRouteBase(subnet="10.20.0.0/24").name is None
    assert OverlayRouteBase(subnet="10.20.0.0/24", name="k3s api").name == "k3s api"


# ---- API: a mesh network keeps to its own rules (#343) ---------------------

def _mesh(api, subnet="100.64.0.0/10", name="vpn-a", headers=None):
    r = api.c.post(
        "/api/overlays",
        json={"name": name, "provider": "wireguard", "subnet": subnet},
        headers=headers or {},
    )
    assert r.status_code == 201, r.text
    return r.json()["network_id"]


def _code_of(r):
    body = r.json()
    return body["code"] if "code" in body else body["detail"][0]["type"]


def test_post_network_kind_mesh_is_refused(api):
    r = api.c.post("/api/networks", json={"subnet": "100.64.0.0/10", "kind": "mesh"})
    assert r.status_code == 422
    assert _code_of(r) == "mesh_network_via_overlay"


def test_post_site_network_without_site_is_422(api):
    r = api.c.post("/api/networks", json={"subnet": "10.20.0.0/24"})
    assert r.status_code == 422
    assert _code_of(r) == "site_network_needs_site"


def test_put_mesh_network_only_takes_description(api):
    nid = _mesh(api)
    r = api.c.put(f"/api/networks/{nid}", json={"description": "my range"})
    assert r.status_code == 200, r.text
    assert r.json()["description"] == "my range"
    for body in ({"subnet": "100.64.0.0/16"}, {"description": "x", "subnet": "100.64.0.0/10"}, {"vlan": None}):
        r = api.c.put(f"/api/networks/{nid}", json=body)
        assert r.status_code == 422, body
        assert _code_of(r) == "mesh_network_locked"


def test_put_site_network_cannot_unset_site_or_change_kind(api):
    site = api.site("site-a")
    net = api.network(site["id"], "10.20.0.0/24")
    r = api.c.put(f"/api/networks/{net['id']}", json={"site_id": None})
    assert r.status_code == 422
    assert _code_of(r) == "site_network_needs_site"
    r = api.c.put(f"/api/networks/{net['id']}", json={"kind": "mesh", "description": "x"})
    assert r.status_code == 200
    assert api.c.get(f"/api/networks/{net['id']}").json()["kind"] == "site"


def test_delete_mesh_network_is_409(api):
    nid = _mesh(api)
    r = api.c.delete(f"/api/networks/{nid}")
    assert r.status_code == 409
    assert _code_of(r) == "mesh_network_delete_via_overlay"
    assert api.c.get(f"/api/networks/{nid}").status_code == 200


def test_two_meshes_may_share_a_range_personal(api):
    _mesh(api, name="vpn-a")
    _mesh(api, name="vpn-b")
    site = api.site("site-a")
    api.network(site["id"], "10.20.0.0/24")
    r = api.c.post("/api/networks", json={"site_id": site["id"], "subnet": "10.20.0.0/24"})
    assert r.status_code == 409


def test_two_meshes_may_share_a_range_tenant(api):
    t = api.c.post("/api/tenants", json={"name": "acme"}).json()
    h = {"X-Tenant-ID": t["id"]}
    _mesh(api, name="vpn-a", headers=h)
    _mesh(api, name="vpn-b", headers=h)
    site = api.c.post(
        "/api/sites", json={"name": "site-a", "latitude": 45.0, "longitude": 9.0}, headers=h
    ).json()
    body = {"site_id": site["id"], "subnet": "10.20.0.0/24"}
    assert api.c.post("/api/networks", json=body, headers=h).status_code == 201
    r = api.c.post("/api/networks", json=body, headers=h)
    assert r.status_code == 409
    assert _code_of(r) == "subnet_exists"
    # a site network over a mesh's range is no duplicate either
    body = {"site_id": site["id"], "subnet": "100.64.0.0/10"}
    assert api.c.post("/api/networks", json=body, headers=h).status_code == 201


def test_convert_to_personal_ignores_mesh_duplicates(api):
    t = api.c.post("/api/tenants", json={"name": "acme"}).json()
    h = {"X-Tenant-ID": t["id"]}
    _mesh(api, name="vpn-a", headers=h)
    _mesh(api, name="vpn-b", headers=h)
    r = api.c.post(f"/api/tenants/{t['id']}/convert-to-personal")
    assert r.status_code == 200, r.text


def test_vip_on_mesh_network_is_422(api):
    nid = _mesh(api)
    r = api.c.post("/api/vips", json={"hostname": "vip-a", "network_id": nid, "ip": "100.64.0.10"})
    assert r.status_code == 422
    assert _code_of(r) == "not_on_mesh_network"


def test_vip_update_onto_mesh_network_is_422(api):
    nid = _mesh(api)
    site = api.site("site-a")
    net = api.network(site["id"], "10.20.0.0/24")
    vip = api.c.post("/api/vips", json={"hostname": "vip-a", "network_id": net["id"], "ip": "10.20.0.10"}).json()
    r = api.c.put(f"/api/vips/{vip['id']}", json={"hostname": "vip-a", "network_id": nid, "ip": "100.64.0.10"})
    assert r.status_code == 422
    assert _code_of(r) == "not_on_mesh_network"


def test_reservation_on_mesh_network_is_422(api):
    nid = _mesh(api)
    r = api.c.post("/api/reservations", json={"network_id": nid, "ip": "100.64.0.50", "note": "kept"})
    assert r.status_code == 422
    assert _code_of(r) == "not_on_mesh_network"


def test_appliance_management_ip_on_mesh_is_422(api):
    nid = _mesh(api)
    site = api.site("site-a")
    r = api.c.post(
        "/api/appliances",
        json={
            "site_id": site["id"], "name": "sw1", "kind": "switch", "port_count": 4,
            "management_ip": "100.64.0.9", "management_network_id": nid,
        },
    )
    assert r.status_code == 422
    assert _code_of(r) == "not_on_mesh_network"


def test_appliance_mesh_management_network_without_ip_is_422(api):
    nid = _mesh(api)
    site = api.site("site-a")
    r = api.c.post(
        "/api/appliances",
        json={"site_id": site["id"], "name": "sw1", "kind": "switch", "port_count": 4,
              "management_network_id": nid},
    )
    assert r.status_code == 422
    assert _code_of(r) == "not_on_mesh_network"
    app = api.appliance(site["id"], "sw2")
    r = api.c.put(f"/api/appliances/{app['id']}", json={"management_network_id": nid})
    assert r.status_code == 422
    assert _code_of(r) == "not_on_mesh_network"


# ---- one exclusion rule, site-less reads ----
from tests.test_overlay_mesh_lifecycle import _legacy  # noqa: E402
def _lan_plus_mesh(api):
    site = api.site("site-a")
    lan = api.network(site["id"], subnet="10.20.0.0/24")
    lbl = api._post("/api/labels", {"name": "ssh"})
    host = api.host("vpn-a", label_ids=[lbl["id"]])
    api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    r = api.c.post(
        "/api/overlays",
        json={"name": "mesh-a", "provider": "wireguard", "subnet": "100.64.0.0/10"},
    )
    assert r.status_code == 201, r.text
    mesh_id = r.json()["network_id"]
    api.interface(host["id"], "wt0", network_id=mesh_id, ip="100.64.0.11")
    return site, lan, host, mesh_id


def test_lan_plus_mesh_host_keeps_its_site(api):
    site, _, host, _ = _lan_plus_mesh(api)
    r = api.c.get("/api/hosts/overview")
    assert r.status_code == 200, r.text
    row = next(h for h in r.json() if h["id"] == host["id"])
    assert row["site_id"] == site["id"]
    # the mesh network is shown with no site
    assert any(
        i["network"] and i["network"]["site_id"] is None for i in row["interfaces"]
    )

    r = api.c.get("/api/sites/overview")
    assert r.status_code == 200, r.text
    s = next(x for x in r.json() if x["site_id"] == site["id"])
    assert s["networks"] == 1
    assert s["hosts"] == 1

    assert api.c.get("/api/wifis/overview").status_code == 200


def test_topology_with_a_mesh_interface(api):
    site, _, _, _ = _lan_plus_mesh(api)
    for params in ({"site_id": site["id"]}, {}):
        r = api.c.get("/api/topology", params=params)
        assert r.status_code == 200, r.text
        assert all(n["site_id"] != "None" for n in r.json()["nodes"])


def test_inventory_skips_the_mesh_address(api):
    _lan_plus_mesh(api)
    r = api.c.get("/api/inventory/ansible", params={"label": "ssh"})
    assert r.status_code == 200, r.text
    assert 'ansible_host: "10.20.0.11"' in r.text


def test_legacy_link_is_still_excluded(api):
    o, lan = _legacy(api)
    site2 = api.site("site-b")
    lan2 = api.network(site2["id"], subnet="10.30.0.0/24")
    host = api.host("vpn-b")
    api.interface(host["id"], "eth0", network_id=lan2["id"], ip="10.30.0.11")
    api.interface(host["id"], "wt0", network_id=lan["id"], ip="10.20.0.11")
    r = api.c.get("/api/hosts/overview")
    assert r.status_code == 200, r.text
    row = next(h for h in r.json() if h["id"] == host["id"])
    assert row["site_id"] == site2["id"]

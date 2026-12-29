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
        {"wifi_ids": [uuid4()]},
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
    assert _code_of(r) == "subnet_exists"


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


# ---- site overview, backups and the personal wipe (#343 Task 7) -----------
from tests.test_overlay_sites import _first_put, _setup  # noqa: E402


def test_site_overview_lists_the_mesh(api):
    w = _setup(api)
    _first_put(api, w)
    r = api.c.get("/api/sites/overview", params={"site_id": w["site_a"]["id"]})
    assert r.status_code == 200, r.text
    [row] = r.json()
    assert len(row["meshes"]) == 1
    mesh = row["meshes"][0]
    assert mesh["overlay_id"] == w["overlay"]["id"]
    assert mesh["name"] == "mesh-a"
    assert mesh["provider"] == "wireguard"
    assert mesh["subnet"] == "100.64.0.0/10"
    assert mesh["network_id"] == w["overlay"]["network_id"]
    assert mesh["external_source"] is None
    assert mesh["site_id"] == w["site_a"]["id"]
    assert [(x["hostname"], x["interface_label"], x["ip"]) for x in mesh["routers"]] == [
        ("vpn-a", "wt0", "100.64.0.11")
    ]
    assert len(mesh["entries"]) == 2
    assert mesh["state"] is None
    assert mesh["peer_site_ids"] == []
    # the old read model stays for API callers
    assert "overlay_routes" in row

    # site-b is in no mesh
    r = api.c.get("/api/sites/overview", params={"site_id": w["site_b"]["id"]})
    assert r.json()[0]["meshes"] == []


def test_site_overview_meshes_query_count_is_flat(api):
    """One bulk load per table, whatever the number of meshes."""
    from sqlalchemy import event

    from dependencies import engine

    w = _setup(api)
    _first_put(api, w)

    def count():
        n = 0

        def on(*_a, **_k):
            nonlocal n
            n += 1

        event.listen(engine, "before_cursor_execute", on)
        try:
            assert api.c.get("/api/sites/overview").status_code == 200
        finally:
            event.remove(engine, "before_cursor_execute", on)
        return n

    before = count()
    for i in range(3):
        r = api.c.post("/api/overlays", json={
            "name": f"mesh-{i}", "provider": "wireguard", "subnet": "100.64.0.0/10",
        })
        o = r.json()
        r = api.c.put(f"/api/overlays/{o['id']}/sites/{w['site_b']['id']}", json={
            "routers": [{"host_id": w["vpn_b"]["id"], "interface": {"name": f"wt{i}", "ip": f"100.64.1.{i + 1}"}}],
            "entries": [{"name": "lan", "subnet": "10.30.0.0/24"}],
        })
        assert r.status_code == 200, r.text
    assert count() == before


def test_export_import_round_trip_keeps_mesh(api):
    w = _setup(api)
    _first_put(api, w)
    doc = api.c.get("/api/export").json()

    assert api.c.delete("/api/personal").status_code == 200
    r = api.c.post("/api/import", params={"replace": "false"}, json=doc)
    assert r.status_code == 200, r.text

    [o] = api.c.get("/api/overlays").json()
    assert o["subnet"] == "100.64.0.0/10"
    mesh = api.c.get(f"/api/networks/{o['network_id']}").json()
    assert mesh["kind"] == "mesh" and mesh["site_id"] is None
    wt0 = [i for i in api.c.get("/api/interfaces").json() if i["network_id"] == mesh["id"]]
    assert [(i["name"], i["ip"]) for i in wt0] == [("wt0", "100.64.0.11")]
    routes = api.c.get(f"/api/overlays/{o['id']}/routes").json()
    assert sorted(r["name"] for r in routes) == ["k3s api", "k3s api", "lan"]

    # A replace import over itself leaves one mesh and one mesh network.
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert len(api.c.get("/api/overlays").json()) == 1
    nets = api.c.get("/api/networks").json()
    assert sum(1 for n in nets if n["kind"] == "mesh") == 1


def _old_backup(**extra):
    """A document written before #343: no `kind`, and the overlay's range is
    a network at a site."""
    doc = {
        "$schema": "ipmaze-export-v1",
        "sites": [{"_ref": "s_0", "name": "site-a", "latitude": 45.0, "longitude": 9.0}],
        "networks": [
            {"_ref": "n_0", "subnet": "100.64.0.0/10", "site_ref": "s_0", "vlan": 64},
            {"_ref": "n_1", "subnet": "10.20.0.0/24", "site_ref": "s_0"},
        ],
        "hosts": [{"_ref": "h_0", "hostname": "vpn-a"}],
        "interfaces": [
            {"_ref": "i_0", "name": "eth0", "ip": "10.20.0.11", "host_ref": "h_0", "network_ref": "n_1"},
            {"_ref": "i_1", "name": "wt0", "ip": "100.64.0.11", "host_ref": "h_0", "network_ref": "n_0"},
        ],
        "overlays": [{
            "_ref": "o_0", "name": "mesh-a", "provider": "wireguard",
            "subnet": "100.0.0.0/8", "network_ref": "n_0",
        }],
        "overlay_members": [{
            "_ref": "om_0", "overlay_ref": "o_0", "host_ref": "h_0",
            "name": "vpn-a", "kind": "server", "is_router": True,
        }],
        "overlay_routes": [{
            "overlay_ref": "o_0", "subnet": "100.64.0.0/10", "site_ref": "s_0",
            "network_ref": "n_0", "router_member_ref": "om_0",
        }],
    }
    for key, rows in extra.items():
        doc.setdefault(key, []).extend(rows)
    return doc


def test_import_old_backup_converts_clean_overlay_network(api):
    r = api.c.post("/api/import", json=_old_backup())
    assert r.status_code == 200, r.text
    [o] = api.c.get("/api/overlays").json()
    net = api.c.get(f"/api/networks/{o['network_id']}").json()
    assert net["kind"] == "mesh"
    assert net["site_id"] is None and net["vlan"] is None
    # the network's subnet wins, as in the migration
    assert o["subnet"] == "100.64.0.0/10"
    [route] = api.c.get(f"/api/overlays/{o['id']}/routes").json()
    assert route["network_id"] is None
    # the other network is left alone
    lan = next(n for n in api.c.get("/api/networks").json() if n["subnet"] == "10.20.0.0/24")
    assert lan["kind"] == "site"


def test_import_old_backup_keeps_a_busy_overlay_network_at_its_site(api):
    doc = _old_backup(vips=[{"hostname": "vip-a", "ip": "100.64.0.5", "network_ref": "n_0"}])
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [o] = api.c.get("/api/overlays").json()
    net = api.c.get(f"/api/networks/{o['network_id']}").json()
    assert net["kind"] == "site" and net["site_id"] is not None
    assert net["vlan"] == 64


def test_import_mesh_network_with_a_site_is_422(api):
    doc = _old_backup()
    doc["networks"][0]["kind"] = "mesh"
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    assert _code_of(r) == "import_row_invalid"
    assert "mesh network" in r.json()["detail"]


def test_import_site_network_without_a_site_is_422(api):
    doc = _old_backup()
    doc["networks"][1].pop("site_ref")
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    assert _code_of(r) == "import_row_invalid"


def test_hide_personal_after_mesh(api):
    t = api.c.post("/api/tenants", json={"name": "acme"}).json()
    _setup(api)
    me_id = api.c.get("/api/users/me").json()["id"]
    assert api.c.get("/api/users/me").json()["personal_workspace_empty"] is False
    assert api.c.delete("/api/personal").status_code == 200
    assert api.c.get("/api/users/me").json()["personal_workspace_empty"] is True
    r = api.c.put(
        f"/api/users/{me_id}",
        json={"hide_personal_workspace": True, "default_tenant_id": t["id"]},
    )
    assert r.status_code == 200, r.text


# ---- converting a workspace carries its meshes along (#343) ---------------
def _joined_mesh(api, headers=None):
    """mesh-a with vpn-a as site-a's routing peer (wt0) and one route."""
    h = headers or {}
    w = _setup(api, headers=h)
    r = api.c.put(
        f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}",
        json={
            "routers": [{"host_id": w["vpn_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}}],
            "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    return w


def _assert_mesh_in(api, w, headers, tenant_id):
    [o] = api.c.get("/api/overlays", headers=headers).json()
    assert o["id"] == w["overlay"]["id"]
    assert o["tenant_id"] == tenant_id
    assert o["network_id"] == w["overlay"]["network_id"]
    net = api.c.get(f"/api/networks/{o['network_id']}", headers=headers).json()
    assert net["kind"] == "mesh" and net["tenant_id"] == tenant_id
    members = api.c.get(f"/api/overlays/{o['id']}/members", headers=headers).json()
    assert [(m["name"], m["tenant_id"]) for m in members] == [("vpn-a", tenant_id)]
    routes = api.c.get(f"/api/overlays/{o['id']}/routes", headers=headers).json()
    assert [(r["name"], r["tenant_id"]) for r in routes] == [("lan", tenant_id)]
    wt0 = [i for i in api.c.get("/api/interfaces", headers=headers).json() if i["network_id"] == net["id"]]
    assert [(i["name"], i["ip"]) for i in wt0] == [("wt0", "100.64.0.11")]
    [part] = api.c.get(f"/api/overlays/{o['id']}/sites", headers=headers).json()
    assert part["routers"][0]["interface_label"] == "wt0"


def test_convert_personal_to_workspace_carries_the_mesh(api):
    w = _joined_mesh(api)
    r = api.c.post("/api/personal/convert-to-tenant", json={"name": "acme"})
    assert r.status_code == 201, r.text
    t = r.json()
    _assert_mesh_in(api, w, {"X-Tenant-ID": t["id"]}, t["id"])
    assert api.c.get("/api/overlays").json() == []
    assert api.c.get("/api/users/me").json()["personal_workspace_empty"] is True


def test_convert_workspace_to_personal_carries_the_mesh(api):
    t = api.c.post("/api/tenants", json={"name": "acme"}).json()
    w = _joined_mesh(api, headers={"X-Tenant-ID": t["id"]})
    r = api.c.post(f"/api/tenants/{t['id']}/convert-to-personal")
    assert r.status_code == 200, r.text
    _assert_mesh_in(api, w, {}, None)


def test_an_overlay_alone_keeps_personal_non_empty(api):
    r = api.c.post("/api/overlays", json={"name": "mesh-a", "provider": "wireguard"})
    assert r.status_code == 201, r.text
    assert api.c.get("/api/users/me").json()["personal_workspace_empty"] is False


def test_import_without_replace_counts_overlays(api):
    api.c.post("/api/overlays", json={"name": "mesh-a", "provider": "wireguard"})
    r = api.c.post("/api/import", params={"replace": "false"}, json={"$schema": "ipmaze-export-v1"})
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "import_workspace_not_empty"


@pytest.mark.parametrize("iface", [{"addressing": "dhcp"}, {"addressing": "reserved", "ip": "10.20.0.110"}])
def test_an_old_document_keeps_a_network_with_dhcp_interfaces_on_a_site(api, make_client, iface):
    """A mesh holds peers' interfaces only: DHCP, dynamic or reserved (#607),
    says the network is a site's."""
    _, lan = _legacy(api)
    api.interface(api.host("ws-01")["id"], "eth0", network_id=lan["id"], **iface)
    from tests.conftest import login, register

    doc = api.c.get("/api/export").json()
    for n in doc["networks"]:
        n.pop("kind")
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert [n["kind"] for n in other.get("/api/networks").json()] == ["site"]

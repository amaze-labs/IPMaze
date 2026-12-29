"""A site's part of a mesh: PUT / DELETE / GET /api/overlays/{id}/sites (#343 M6-M8, M14)."""

from conftest import login, register


def _code(r):
    return r.json()["code"]


def _setup(api, headers=None):
    """site-a (10.20.0.0/24) with pve-a and vpn-a, site-b (10.30.0.0/24)
    with vpn-b, and the mesh `mesh-a` over 100.64.0.0/10."""
    h = headers or {}
    c = api.c

    def post(path, body):
        r = c.post(path, json=body, headers=h)
        assert r.status_code == 201, r.text
        return r.json()

    site_a = post("/api/sites", {"name": "site-a", "latitude": 45.0, "longitude": 9.0})
    site_b = post("/api/sites", {"name": "site-b", "latitude": 45.0, "longitude": 9.0})
    lan_a = post("/api/networks", {"site_id": site_a["id"], "subnet": "10.20.0.0/24"})
    lan_b = post("/api/networks", {"site_id": site_b["id"], "subnet": "10.30.0.0/24"})
    pve_a = post("/api/hosts", {"hostname": "pve-a"})
    vpn_a = post("/api/hosts", {"hostname": "vpn-a"})
    vpn_b = post("/api/hosts", {"hostname": "vpn-b"})
    for host, net, ip in (
        (pve_a, lan_a, "10.20.0.10"),
        (vpn_a, lan_a, "10.20.0.11"),
        (vpn_b, lan_b, "10.30.0.11"),
    ):
        post("/api/interfaces", {"host_id": host["id"], "name": "eth0", "network_id": net["id"], "ip": ip})
    overlay = post("/api/overlays", {"name": "mesh-a", "provider": "wireguard", "subnet": "100.64.0.0/10"})
    return dict(
        site_a=site_a, site_b=site_b, lan_a=lan_a, lan_b=lan_b,
        pve_a=pve_a, vpn_a=vpn_a, vpn_b=vpn_b, overlay=overlay,
    )


def _put(api, w, site, body, headers=None):
    return api.c.put(
        f"/api/overlays/{w['overlay']['id']}/sites/{w[site]['id']}", json=body,
        headers=headers or {},
    )


def _ifaces(api, host_id):
    return [i for i in api.c.get("/api/interfaces").json() if i["host_id"] == host_id]


def _members(api, w):
    return api.c.get(f"/api/overlays/{w['overlay']['id']}/members").json()


def _routes(api, w, site=None):
    q = f"?site_id={w[site]['id']}" if site else ""
    return api.c.get(f"/api/overlays/{w['overlay']['id']}/routes{q}").json()


FIRST_PUT = {
    "entries": [
        {"name": "lan", "subnet": "10.20.0.0/24"},
        {"name": "k3s api", "subnet": "10.20.0.25/32"},
        {"name": "k3s api", "subnet": "10.20.0.26/32"},
    ],
}


def _first_put(api, w):
    body = {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}}],
        **FIRST_PUT,
    }
    r = _put(api, w, "site_a", body)
    assert r.status_code == 200, r.text
    return r.json()


def test_put_creates_routers_interfaces_and_routes(api):
    w = _setup(api)
    out = _first_put(api, w)

    wt0 = [i for i in _ifaces(api, w["vpn_a"]["id"]) if i["name"] == "wt0"]
    assert len(wt0) == 1
    assert wt0[0]["ip"] == "100.64.0.11"
    assert wt0[0]["network_id"] == w["overlay"]["network_id"]
    assert wt0[0]["addressing"] == "static"

    members = _members(api, w)
    assert len(members) == 1
    m = members[0]
    assert m["kind"] == "server" and m["is_router"] is True and m["name"] == "vpn-a"
    assert m["host_id"] == w["vpn_a"]["id"]

    routes = _routes(api, w)
    assert len(routes) == 3
    lan = next(r for r in routes if r["subnet"] == "10.20.0.0/24")
    assert lan["network_id"] == w["lan_a"]["id"]
    assert lan["name"] == "lan"
    assert all(r["site_id"] == w["site_a"]["id"] for r in routes)
    assert all(r["network_id"] is None for r in routes if r["subnet"] != "10.20.0.0/24")

    assert out["overlay_id"] == w["overlay"]["id"]
    assert out["site_id"] == w["site_a"]["id"]
    assert out["state"] is None
    assert len(out["entries"]) == 2
    k3s = next(e for e in out["entries"] if e["name"] == "k3s api")
    assert sorted(k3s["subnets"]) == ["10.20.0.25/32", "10.20.0.26/32"]
    assert k3s["state"] is None and k3s["redundant"] is False
    lan_e = next(e for e in out["entries"] if e["name"] == "lan")
    assert lan_e["network_ids"] == [w["lan_a"]["id"]]
    assert out["routers"] == [{
        "member_id": m["id"], "host_id": w["vpn_a"]["id"], "appliance_id": None, "hostname": "vpn-a",
        "interface_id": wt0[0]["id"], "interface_label": "wt0", "ip": "100.64.0.11",
    }]
    assert out["peer_site_ids"] == []


def test_put_reuses_an_existing_mesh_interface(api):
    w = _setup(api)
    wt0 = api.interface(
        w["vpn_a"]["id"], "wt0", network_id=w["overlay"]["network_id"], ip="100.64.0.11"
    )
    before = len(_ifaces(api, w["vpn_a"]["id"]))
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface_id": wt0["id"]}],
        "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    assert len(_ifaces(api, w["vpn_a"]["id"])) == before
    assert r.json()["routers"][0]["interface_id"] == wt0["id"]


def test_entries_without_a_routing_peer_are_422(api):
    # Entries are routed by the listed peers: with none they'd vanish.
    w = _setup(api)
    r = _put(api, w, "site_a", {"routers": [], "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}]})
    assert r.status_code == 422, r.text
    assert _code(r) == "mesh_entries_need_router"
    assert _routes(api, w) == []


def test_a_second_new_interface_on_the_mesh_is_422(api):
    # The host already has an address on the mesh: send that interface_id.
    w = _setup(api)
    api.interface(
        w["vpn_a"]["id"], "wt0", network_id=w["overlay"]["network_id"], ip="100.64.0.11"
    )
    before = len(_ifaces(api, w["vpn_a"]["id"]))
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface": {"name": "wt1", "ip": "100.64.0.12"}}],
        "entries": [],
    })
    assert r.status_code == 422, r.text
    assert _code(r) == "mesh_iface_exists"
    assert r.json()["params"] == {"host": "vpn-a"}
    assert len(_ifaces(api, w["vpn_a"]["id"])) == before


def test_interface_not_on_mesh_is_422(api):
    w = _setup(api)
    eth0 = next(i for i in _ifaces(api, w["vpn_a"]["id"]) if i["name"] == "eth0")
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface_id": eth0["id"]}],
        "entries": [],
    })
    assert r.status_code == 422, r.text
    assert _code(r) == "mesh_iface_not_on_mesh"

    # Another host's mesh interface is not this router's either.
    wt0 = api.interface(
        w["pve_a"]["id"], "wt0", network_id=w["overlay"]["network_id"], ip="100.64.0.10"
    )
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface_id": wt0["id"]}],
        "entries": [],
    })
    assert r.status_code == 422, r.text
    assert _code(r) == "mesh_iface_not_on_mesh"


def test_router_needs_exactly_one_interface_form(api):
    w = _setup(api)
    r = _put(api, w, "site_a", {"routers": [{"host_id": w["vpn_a"]["id"]}], "entries": []})
    assert r.status_code == 422, r.text


def test_router_from_another_site_is_422(api):
    w = _setup(api)
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_b"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.21"}}],
        "entries": [],
    })
    assert r.status_code == 422, r.text
    assert _code(r) == "mesh_router_wrong_site"
    assert r.json()["params"]["host"] == "vpn-b"
    assert [i["name"] for i in _ifaces(api, w["vpn_b"]["id"])] == ["eth0"]


def test_second_put_reconciles(api):
    w = _setup(api)
    _first_put(api, w)
    vpn_wt0 = next(i for i in _ifaces(api, w["vpn_a"]["id"]) if i["name"] == "wt0")

    r = _put(api, w, "site_a", {
        "routers": [
            {"host_id": w["vpn_a"]["id"], "interface_id": vpn_wt0["id"]},
            {"host_id": w["pve_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.10"}},
        ],
        "entries": [
            {"name": "lan", "subnet": "10.20.0.0/24"},
            {"name": "k3s api", "subnet": "10.20.0.25/32"},
        ],
    })
    assert r.status_code == 200, r.text
    out = r.json()

    routes = _routes(api, w)
    members = {m["host_id"]: m for m in _members(api, w)}
    assert set(members) == {w["vpn_a"]["id"], w["pve_a"]["id"]}
    got = {(r["subnet"], r["router_member_id"]) for r in routes}
    assert got == {
        (s, members[h]["id"])
        for s in ("10.20.0.0/24", "10.20.0.25/32")
        for h in (w["vpn_a"]["id"], w["pve_a"]["id"])
    }
    assert len(out["entries"]) == 2
    assert all(e["redundant"] for e in out["entries"])
    assert {rt["hostname"] for rt in out["routers"]} == {"vpn-a", "pve-a"}

    # Dropping a router takes its routes here and its member row.
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface_id": vpn_wt0["id"]}],
        "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    assert [m["host_id"] for m in _members(api, w)] == [w["vpn_a"]["id"]]
    assert len(_routes(api, w)) == 1
    # Its interface stays.
    assert any(i["name"] == "wt0" for i in _ifaces(api, w["pve_a"]["id"]))


def test_rename_of_an_entry_lands(api):
    w = _setup(api)
    _first_put(api, w)
    vpn_wt0 = next(i for i in _ifaces(api, w["vpn_a"]["id"]) if i["name"] == "wt0")
    r = _put(api, w, "site_a", {
        "routers": [{"host_id": w["vpn_a"]["id"], "interface_id": vpn_wt0["id"]}],
        "entries": [{"name": "  ", "subnet": "10.20.0.0/24"}, {"name": None, "subnet": "10.20.0.25/32"}],
    })
    assert r.status_code == 200, r.text
    assert all(rt["name"] is None for rt in _routes(api, w))
    # Unnamed CIDRs are each their own entry.
    assert len(r.json()["entries"]) == 2


def test_atomic_on_collision(api):
    w = _setup(api)
    r = _put(api, w, "site_a", {
        "routers": [
            {"host_id": w["vpn_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}},
            {"host_id": w["pve_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}},
        ],
        "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
    })
    assert r.status_code == 409, r.text
    assert _code(r).startswith("ip_used_by_")
    assert not any(i["name"] == "wt0" for i in api.c.get("/api/interfaces").json())
    assert _members(api, w) == []
    assert _routes(api, w) == []


def test_delete_keeps_interfaces_and_other_sites(api):
    w = _setup(api)
    _first_put(api, w)
    r = _put(api, w, "site_b", {
        "routers": [{"host_id": w["vpn_b"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.21"}}],
        "entries": [{"name": "lan", "subnet": "10.30.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    vpn_a_member = next(m for m in _members(api, w) if m["host_id"] == w["vpn_a"]["id"])
    r = api.c.post(f"/api/overlays/{w['overlay']['id']}/routes", json={
        "subnet": "10.30.0.0/25", "site_id": w["site_b"]["id"],
        "router_member_id": vpn_a_member["id"],
    })
    assert r.status_code == 201, r.text

    r = api.c.delete(f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}")
    assert r.status_code == 200, r.text
    assert "message" in r.json()

    assert _routes(api, w, "site_a") == []
    assert len(_routes(api, w, "site_b")) == 2
    assert any(m["id"] == vpn_a_member["id"] for m in _members(api, w))
    assert any(i["name"] == "wt0" for i in _ifaces(api, w["vpn_a"]["id"]))


def test_delete_drops_a_member_routing_nothing_elsewhere(api):
    w = _setup(api)
    _first_put(api, w)
    r = api.c.delete(f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}")
    assert r.status_code == 200, r.text
    assert _members(api, w) == []
    assert _routes(api, w) == []
    assert any(i["name"] == "wt0" for i in _ifaces(api, w["vpn_a"]["id"]))


def test_integration_overlay_is_409(api):
    w = _setup(api)
    r = api.c.put(f"/api/overlays/{w['overlay']['id']}", json={"external_source": "netbird"})
    assert r.status_code == 200, r.text
    r = _put(api, w, "site_a", {"routers": [], "entries": []})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_managed_by_integration"
    r = api.c.delete(f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}")
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_managed_by_integration"


def test_overlay_without_range_is_422(api):
    w = _setup(api)
    o = api.c.post("/api/overlays", json={"name": "mesh-b", "provider": "wireguard"}).json()
    r = api.c.put(f"/api/overlays/{o['id']}/sites/{w['site_a']['id']}", json={
        "routers": [{"host_id": w["vpn_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}}],
        "entries": [],
    })
    assert r.status_code == 422, r.text
    assert _code(r) == "overlay_has_no_range"


def test_viewer_token_is_403(api, make_client):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    hdrs = {"X-Tenant-ID": tenant["id"]}
    w = _setup(api, headers=hdrs)
    tok = api.c.post(
        f"/api/tenants/{tenant['id']}/tokens", json={"name": "ro", "role": "viewer"}
    ).json()
    svc = make_client()
    auth = {"Authorization": f"Bearer {tok['token']}"}
    path = f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}"
    r = svc.put(path, json={"routers": [], "entries": []}, headers=auth)
    assert r.status_code == 403, r.text
    assert svc.delete(path, headers=auth).status_code == 403
    assert svc.get(f"/api/overlays/{w['overlay']['id']}/sites", headers=auth).status_code == 200


def test_manager_token_can_write(api, make_client):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    hdrs = {"X-Tenant-ID": tenant["id"]}
    w = _setup(api, headers=hdrs)
    tok = api.c.post(
        f"/api/tenants/{tenant['id']}/tokens", json={"name": "rw", "role": "manager"}
    ).json()
    svc = make_client()
    auth = {"Authorization": f"Bearer {tok['token']}"}
    r = svc.put(
        f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}",
        json={
            "routers": [{"host_id": w["vpn_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}}],
            "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
        },
        headers=auth,
    )
    assert r.status_code == 200, r.text
    m = svc.get(f"/api/overlays/{w['overlay']['id']}/members", headers=auth).json()[0]
    assert m["user_id"] is None and m["tenant_id"] == tenant["id"]


def test_other_scope_is_404(api, make_client):
    w = _setup(api)
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    path = f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}"
    assert bob.put(path, json={"routers": [], "entries": []}).status_code == 404
    assert bob.delete(path).status_code == 404
    assert bob.get(f"/api/overlays/{w['overlay']['id']}/sites").status_code == 404

    # Bob's own mesh can't reach alice's site or host either.
    o = bob.post("/api/overlays", json={"name": "mesh-b", "provider": "wireguard", "subnet": "100.64.0.0/10"}).json()
    r = bob.put(f"/api/overlays/{o['id']}/sites/{w['site_a']['id']}", json={"routers": [], "entries": []})
    assert r.status_code == 404, r.text
    s = bob.post("/api/sites", json={"name": "site-x", "latitude": 45.0, "longitude": 9.0}).json()
    r = bob.put(f"/api/overlays/{o['id']}/sites/{s['id']}", json={
        "routers": [{"host_id": w["vpn_a"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.11"}}],
        "entries": [],
    })
    assert r.status_code == 404, r.text


def test_get_sites_lists_both(api):
    w = _setup(api)
    _first_put(api, w)
    r = _put(api, w, "site_b", {
        "routers": [{"host_id": w["vpn_b"]["id"], "interface": {"name": "wt0", "ip": "100.64.0.21"}}],
        "entries": [{"name": "lan", "subnet": "10.30.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    assert r.json()["peer_site_ids"] == [w["site_a"]["id"]]

    r = api.c.get(f"/api/overlays/{w['overlay']['id']}/sites")
    assert r.status_code == 200, r.text
    rows = {row["site_id"]: row for row in r.json()}
    assert set(rows) == {w["site_a"]["id"], w["site_b"]["id"]}
    assert rows[w["site_a"]["id"]]["peer_site_ids"] == [w["site_b"]["id"]]
    assert rows[w["site_b"]["id"]]["peer_site_ids"] == [w["site_a"]["id"]]
    assert [rt["hostname"] for rt in rows[w["site_b"]["id"]]["routers"]] == ["vpn-b"]


def test_state_follows_reported_routers(api):
    w = _setup(api)
    _first_put(api, w)
    m = _members(api, w)[0]
    r = api.c.put(
        f"/api/overlays/{w['overlay']['id']}/members/{m['id']}",
        json={"connected": True, "last_seen": "2026-11-08T10:00:00Z"},
    )
    assert r.status_code == 200, r.text
    row = api.c.get(f"/api/overlays/{w['overlay']['id']}/sites").json()[0]
    assert row["state"] == "up"
    assert {e["state"] for e in row["entries"]} == {"up"}


def test_an_entry_says_which_routers_advertise_it(api):
    """Two routers at one site need not route the same subnets."""
    w = _setup(api)
    _first_put(api, w)
    second = api.host("vpn-a2")
    r = api.c.post("/api/interfaces", json={
        "host_id": second["id"], "name": "eth0", "network_id": w["lan_a"]["id"], "ip": "10.20.0.12",
    })
    assert r.status_code == 201, r.text
    base = f"/api/overlays/{w['overlay']['id']}"
    r = api.c.post(f"{base}/members", json={"name": "vpn-a2", "kind": "server", "host_id": second["id"], "is_router": True})
    assert r.status_code in (200, 201), r.text
    member = r.json()["id"]
    r = api.c.post(f"{base}/routes", json={
        "site_id": w["site_a"]["id"], "router_member_id": member, "name": "lab", "subnet": "10.20.9.0/24",
    })
    assert r.status_code in (200, 201), r.text

    [part] = [p for p in api.c.get(f"{base}/sites").json() if p["site_id"] == w["site_a"]["id"]]
    first = next(x["member_id"] for x in part["routers"] if x["member_id"] != member)
    assert {e["name"]: e["router_member_ids"] for e in part["entries"]} == {
        "k3s api": [first], "lan": [first], "lab": [member],
    }

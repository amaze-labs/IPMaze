"""A mesh kept by hand (#401): appliance members and routing peers, and the
address of a member with no host on a mesh with a range."""

from conftest import login, register


def _code(r):
    return r.json()["code"]


def _world(api):
    """site-a with the router gw-a and a LAN, site-b with gw-b, and the mesh
    `wg-home` over 10.99.0.0/24, hub-and-spoke."""
    site_a = api.site("site-a")
    site_b = api.site("site-b")
    lan_a = api.network(site_a["id"], "10.20.0.0/24")
    gw_a = api.appliance(site_a["id"], "gw-a", kind="router")
    gw_b = api.appliance(site_b["id"], "gw-b", kind="router")
    r = api.c.post(
        "/api/overlays",
        json={"name": "wg-home", "provider": "wireguard", "subnet": "10.99.0.0/24", "topology": "hub_spoke"},
    )
    assert r.status_code == 201, r.text
    return dict(site_a=site_a, site_b=site_b, lan_a=lan_a, gw_a=gw_a, gw_b=gw_b, overlay=r.json())


def _members_path(w):
    return f"/api/overlays/{w['overlay']['id']}/members"


def _put_site(api, w, site, body):
    return api.c.put(f"/api/overlays/{w['overlay']['id']}/sites/{w[site]['id']}", json=body)


def test_topology_is_kept(api):
    w = _world(api)
    assert w["overlay"]["topology"] == "hub_spoke"
    r = api.c.put(f"/api/overlays/{w['overlay']['id']}", json={"topology": "mesh"})
    assert r.status_code == 200 and r.json()["topology"] == "mesh"


def test_appliance_routing_peer(api):
    w = _world(api)
    r = _put_site(api, w, "site_a", {
        "routers": [{"appliance_id": w["gw_a"]["id"], "ip": "10.99.0.1"}],
        "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    [router] = r.json()["routers"]
    assert router["appliance_id"] == w["gw_a"]["id"]
    assert router["host_id"] is None
    assert router["hostname"] == "gw-a"
    assert router["ip"] == "10.99.0.1"

    [member] = api.c.get(_members_path(w)).json()
    assert member["appliance_id"] == w["gw_a"]["id"]
    assert member["is_router"] and member["overlay_ip"] == "10.99.0.1"

    # The same PUT again finds the member: no duplicate, address moved.
    r = _put_site(api, w, "site_a", {
        "routers": [{"appliance_id": w["gw_a"]["id"], "ip": "10.99.0.2"}],
        "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    [member] = api.c.get(_members_path(w)).json()
    assert member["overlay_ip"] == "10.99.0.2"

    # The site overview shows the appliance as the site's peer.
    [ov] = [s for s in api.c.get("/api/sites/overview").json() if s["site_id"] == w["site_a"]["id"]]
    [mesh] = ov["meshes"]
    assert mesh["routers"][0]["appliance_id"] == w["gw_a"]["id"]

    # Leaving the mesh drops the member and with it the address.
    r = api.c.delete(f"/api/overlays/{w['overlay']['id']}/sites/{w['site_a']['id']}")
    assert r.status_code == 200, r.text
    assert api.c.get(_members_path(w)).json() == []


def test_appliance_peer_must_stand_at_the_site(api):
    w = _world(api)
    r = _put_site(api, w, "site_a", {"routers": [{"appliance_id": w["gw_b"]["id"], "ip": "10.99.0.1"}]})
    assert r.status_code == 422, r.text
    assert _code(r) == "mesh_router_wrong_site"


def test_appliance_peer_shape(api):
    w = _world(api)
    for body, code in (
        ({"appliance_id": w["gw_a"]["id"]}, "mesh_appliance_router_address"),
        ({"appliance_id": w["gw_a"]["id"], "ip": "10.99.0.1", "interface": {"name": "wg0", "ip": "10.99.0.1"}},
         "mesh_appliance_router_address"),
        ({"appliance_id": w["gw_a"]["id"], "host_id": w["gw_a"]["id"], "ip": "10.99.0.1"}, "mesh_router_peer_choice"),
        ({}, "mesh_router_peer_choice"),
    ):
        r = _put_site(api, w, "site_a", {"routers": [body]})
        assert r.status_code == 422, (body, r.text)
        assert code in r.text, (body, r.text)


def test_appliance_peer_address_is_checked(api):
    w = _world(api)
    for ip, code in (("10.20.0.5", "ip_outside_subnet"), ("10.99.0.0", "ip_is_network_address")):
        r = _put_site(api, w, "site_a", {"routers": [{"appliance_id": w["gw_a"]["id"], "ip": ip}]})
        assert r.status_code == 422, r.text
        assert _code(r) == code


def test_roaming_member_address_is_an_address_of_the_mesh(api):
    w = _world(api)
    r = api.c.post(_members_path(w), json={"name": "laptop", "kind": "user_device", "overlay_ip": "10.99.0.20"})
    assert r.status_code == 201, r.text
    laptop = r.json()

    # Outside the range: 422.
    r = api.c.post(_members_path(w), json={"name": "phone", "kind": "user_device", "overlay_ip": "10.98.0.1"})
    assert r.status_code == 422, r.text
    # Taken by another member: 409.
    r = api.c.post(_members_path(w), json={"name": "phone", "kind": "user_device", "overlay_ip": "10.99.0.20"})
    assert r.status_code == 409 and _code(r) == "ip_used_by_overlay_member"
    # Updating itself to its own address is fine.
    r = api.c.put(f"{_members_path(w)}/{laptop['id']}", json={"overlay_ip": "10.99.0.20", "connected": True})
    assert r.status_code == 200, r.text

    # An interface can't take it, and next-ip skips it.
    host = api.host("nas")
    r = api.c.post("/api/interfaces", json={
        "host_id": host["id"], "name": "wg0", "network_id": w["overlay"]["network_id"], "ip": "10.99.0.20",
    })
    assert r.status_code == 409 and _code(r) == "ip_used_by_overlay_member"
    api.c.put(f"{_members_path(w)}/{laptop['id']}", json={"overlay_ip": "10.99.0.1"})
    r = api.c.get(f"/api/networks/{w['overlay']['network_id']}/next-ip")
    assert r.status_code == 200, r.text
    assert r.json()["ip"] != "10.99.0.1"

    # Its address row, and it counts as used.
    rows = api.c.get(f"/api/networks/{w['overlay']['network_id']}/addresses").json()
    [row] = [x for x in rows if x["kind"] == "member"]
    assert row["ip"] == "10.99.0.1" and row["hostname"] == "laptop" and row["member_id"] == laptop["id"]
    [usage] = [u for u in api.c.get("/api/networks/usage").json() if u["network_id"] == w["overlay"]["network_id"]]
    assert usage["hosts"] == 1


def test_host_member_keeps_its_address_on_the_interface(api):
    w = _world(api)
    host = api.host("nas")
    r = api.c.post(_members_path(w), json={"name": "nas", "host_id": host["id"], "overlay_ip": "10.99.0.5"})
    assert r.status_code == 422 and _code(r) == "overlay_ip_on_owned_network"


def test_member_is_a_host_or_an_appliance(api):
    w = _world(api)
    host = api.host("nas")
    r = api.c.post(_members_path(w), json={"name": "x", "host_id": host["id"], "appliance_id": w["gw_a"]["id"]})
    assert r.status_code == 422 and _code(r) == "member_host_and_appliance"
    r = api.c.post(_members_path(w), json={"name": "x", "is_router": True})
    assert r.status_code == 422 and _code(r) == "router_member_needs_host"
    r = api.c.post(_members_path(w), json={"name": "gw-a", "appliance_id": w["gw_a"]["id"], "is_router": True})
    assert r.status_code == 201, r.text
    r = api.c.post(_members_path(w), json={"name": "gw-a", "appliance_id": w["gw_a"]["id"]})
    assert r.status_code == 409 and _code(r) == "overlay_member_exists"


def test_appliance_of_another_scope_is_404(api, make_client):
    w = _world(api)
    other = make_client()
    register(other, "other-user")
    login(other, "other-user")
    their_site = other.post("/api/sites", json={"name": "s", "latitude": 1.0, "longitude": 1.0}).json()
    theirs = other.post("/api/appliances", json={"site_id": their_site["id"], "name": "gw-x", "kind": "router"}).json()
    r = api.c.post(_members_path(w), json={"name": "gw-x", "appliance_id": theirs["id"]})
    assert r.status_code == 404 and _code(r) == "appliance_ref_not_found"


def test_appliance_member_in_topology(api):
    w = _world(api)
    r = _put_site(api, w, "site_a", {
        "routers": [{"appliance_id": w["gw_a"]["id"], "ip": "10.99.0.1"}],
        "entries": [{"name": "lan", "subnet": "10.20.0.0/24"}],
    })
    assert r.status_code == 200, r.text
    topo = api.c.get("/api/topology").json()
    [edge] = [e for e in topo["edges"] if e["kind"] == "overlay-member"]
    assert edge["source"] == f"appliance:{w['gw_a']['id']}"
    assert edge["data"]["overlay_ip"] == "10.99.0.1"


def test_export_import_round_trip(api):
    w = _world(api)
    r = _put_site(api, w, "site_a", {"routers": [{"appliance_id": w["gw_a"]["id"], "ip": "10.99.0.1"}]})
    assert r.status_code == 200, r.text
    doc = api.c.get("/api/export").json()
    [m] = doc["overlay_members"]
    assert m["appliance_ref"] is not None and m["host_ref"] is None
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [m] = api.c.get(f"/api/overlays/{api.c.get('/api/overlays').json()[0]['id']}/members").json()
    [gw] = [a for a in api.c.get("/api/appliances").json() if a["name"] == "gw-a"]
    assert m["appliance_id"] == gw["id"]

"""An overlay's range is a site-less `mesh` network it creates and removes (#343)."""


def _create(api, **kw):
    return api.c.post(
        "/api/overlays", json={"name": "mesh-a", "provider": "wireguard", **kw}
    )


def _mesh_overlay(api, subnet="100.64.0.0/10", **kw):
    r = _create(api, subnet=subnet, **kw)
    assert r.status_code == 201, r.text
    return r.json()


def _code(r):
    return r.json()["code"]


def test_create_with_subnet_creates_a_mesh_network(api):
    o = _mesh_overlay(api)
    assert o["network_id"] is not None
    n = api.c.get(f"/api/networks/{o['network_id']}").json()
    assert n["kind"] == "mesh"
    assert n["site_id"] is None
    assert n["subnet"] == "100.64.0.0/10"


def test_create_with_both_is_422(api):
    site = api.site("site-a")
    lan = api.network(site["id"], subnet="10.20.0.0/24")
    r = _create(api, subnet="100.64.0.0/10", network_id=lan["id"])
    assert r.status_code == 422, r.text
    assert _code(r) == "overlay_subnet_and_network"


def test_link_to_site_network_is_422(api):
    site = api.site("site-a")
    lan = api.network(site["id"], subnet="10.20.0.0/24")
    r = _create(api, network_id=lan["id"])
    assert r.status_code == 422, r.text
    assert _code(r) == "overlay_network_not_mesh"


def test_link_to_a_mesh_owned_by_another_overlay_is_422(api):
    o = _mesh_overlay(api)
    r = _create(api, name="mesh-b", network_id=o["network_id"])
    assert r.status_code == 422, r.text
    assert _code(r) == "overlay_network_not_mesh"


def test_put_subnet_on_overlay_without_network_creates_it(api):
    r = _create(api)
    o = r.json()
    assert o["network_id"] is None
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.0.0/10"})
    assert r.status_code == 200, r.text
    assert r.json()["network_id"] is not None
    n = api.c.get(f"/api/networks/{r.json()['network_id']}").json()
    assert n["kind"] == "mesh" and n["site_id"] is None


def test_put_subnet_with_host_member_overlay_ip_is_409(api):
    o = _create(api).json()
    host = api.host("nas")
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "nas", "host_id": host["id"], "overlay_ip": "100.64.0.9"},
    )
    assert r.status_code == 201, r.text
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.0.0/10"})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_ip_on_members"


def test_put_subnet_keeps_a_hostless_member_address_inside(api):
    """#401: a roaming device keeps its address in overlay_ip on a ranged
    mesh, so a range that holds it is fine and one that doesn't is 409."""
    o = _create(api).json()
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "phone", "kind": "user_device", "overlay_ip": "100.64.0.9"},
    )
    assert r.status_code == 201, r.text
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "10.99.0.0/24"})
    assert r.status_code == 409, r.text
    assert _code(r) == "mesh_address_outside"
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.0.0/10"})
    assert r.status_code == 200, r.text


def test_move_range_keeps_addresses_inside(api):
    o = _mesh_overlay(api)
    host = api.host("nas")
    api.interface(host["id"], "wt0", network_id=o["network_id"], ip="100.64.0.5")

    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.0.0/16"})
    assert r.status_code == 200, r.text
    assert r.json()["subnet"] == "100.64.0.0/16"
    assert api.c.get(f"/api/networks/{o['network_id']}").json()["subnet"] == "100.64.0.0/16"

    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.65.0.0/16"})
    assert r.status_code == 409, r.text
    assert _code(r) == "mesh_address_outside"
    assert "nas" in r.json()["detail"]
    assert api.c.get(f"/api/networks/{o['network_id']}").json()["subnet"] == "100.64.0.0/16"


def test_move_range_refuses_its_network_and_broadcast_addresses(api):
    # Inside the new range, but not a usable address of it.
    o = _mesh_overlay(api)
    host = api.host("nas")
    iface = api.interface(host["id"], "wt0", network_id=o["network_id"], ip="100.64.1.0")
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.1.0/24"})
    assert r.status_code == 409, r.text
    assert _code(r) == "mesh_address_outside"
    assert r.json()["params"]["ip"] == "100.64.1.0"

    r = api.c.put(f"/api/interfaces/{iface['id']}", json={"ip": "100.64.1.255"})
    assert r.status_code == 200, r.text
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.1.0/24"})
    assert r.status_code == 409, r.text
    assert r.json()["params"]["ip"] == "100.64.1.255"
    assert api.c.get(f"/api/networks/{o['network_id']}").json()["subnet"] == "100.64.0.0/10"

    # A /31 has no network or broadcast address to refuse.
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.1.254/31"})
    assert r.status_code == 200, r.text


def test_put_subnet_null_is_409(api):
    o = _mesh_overlay(api)
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": None})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_range_required"


def test_delete_overlay_deletes_network_and_interfaces(api):
    o = _mesh_overlay(api)
    host = api.host("nas")
    api.interface(host["id"], "wt0", network_id=o["network_id"], ip="100.64.0.5")

    assert api.c.delete(f"/api/overlays/{o['id']}").status_code == 200
    assert api.c.get(f"/api/networks/{o['network_id']}").status_code == 404
    ifaces = api.c.get("/api/interfaces").json()
    assert not [i for i in ifaces if i["name"] == "wt0"]
    assert api.c.get(f"/api/hosts/{host['id']}").status_code == 200


def test_put_other_network_on_an_overlay_that_owns_one_is_409(api):
    a = _mesh_overlay(api)
    b = _mesh_overlay(api, name="mesh-b", subnet="100.65.0.0/16")
    r = api.c.put(f"/api/overlays/{a['id']}", json={"network_id": b["network_id"]})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_range_required"
    assert api.c.get(f"/api/overlays/{a['id']}").json()["network_id"] == a["network_id"]
    assert api.c.get(f"/api/networks/{a['network_id']}").status_code == 200


def test_put_network_id_null_on_an_overlay_that_owns_one_is_409(api):
    o = _mesh_overlay(api)
    r = api.c.put(f"/api/overlays/{o['id']}", json={"network_id": None})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_range_required"


def _db_network(user_id, kind, subnet, site_id=None):
    from uuid import UUID
    from sqlmodel import Session
    from dependencies import engine
    from models import Network

    with Session(engine) as s:
        n = Network(subnet=subnet, kind=kind, site_id=site_id, user_id=UUID(user_id))
        s.add(n)
        s.commit()
        return str(n.id)


def _link_in_db(overlay_id, network_id):
    from uuid import UUID
    from sqlmodel import Session
    from dependencies import engine
    from models import Overlay

    with Session(engine) as s:
        o = s.get(Overlay, UUID(overlay_id))
        o.network_id = UUID(network_id)
        s.add(o)
        s.commit()


def test_put_links_an_unowned_mesh_network(api):
    other = _create(api, name="mesh-c").json()
    assert other["network_id"] is None
    nid = _db_network(other["user_id"], "mesh", "100.66.0.0/16")
    r = api.c.put(f"/api/overlays/{other['id']}", json={"network_id": nid})
    assert r.status_code == 200, r.text
    assert r.json()["network_id"] == nid
    assert r.json()["subnet"] == "100.66.0.0/16"


def _legacy(api):
    site = api.site("site-a")
    lan = api.network(site["id"], subnet="10.20.0.0/24")
    o = _create(api, name="legacy").json()
    _link_in_db(o["id"], lan["id"])
    return o, lan


def test_deleting_a_legacy_linked_overlay_keeps_the_site_network(api):
    o, lan = _legacy(api)
    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.20.0.5")
    assert api.c.delete(f"/api/overlays/{o['id']}").status_code == 200
    assert api.c.get(f"/api/networks/{lan['id']}").status_code == 200
    assert [i for i in api.c.get("/api/interfaces").json() if i["name"] == "eth0"]


def test_subnet_put_on_a_legacy_link_is_409(api):
    o, lan = _legacy(api)
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.0.0/10"})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_legacy_link"
    assert api.c.get(f"/api/networks/{lan['id']}").json()["subnet"] == "10.20.0.0/24"


def test_renaming_a_legacy_linked_overlay_leaves_the_network_alone(api):
    o, lan = _legacy(api)
    before = api.c.get(f"/api/networks/{lan['id']}").json()["description"]
    assert api.c.put(f"/api/overlays/{o['id']}", json={"name": "legacy-2"}).status_code == 200
    assert api.c.get(f"/api/networks/{lan['id']}").json()["description"] == before


def test_put_with_both_subnet_and_network_id_is_422(api):
    o = _create(api).json()
    site = api.site("site-a")
    lan = api.network(site["id"], subnet="10.20.0.0/24")
    r = api.c.put(
        f"/api/overlays/{o['id']}",
        json={"subnet": "100.64.0.0/10", "network_id": lan["id"]},
    )
    assert r.status_code == 422, r.text
    assert _code(r) == "overlay_subnet_and_network"


def test_renaming_the_overlay_refreshes_the_network_description(api):
    o = _mesh_overlay(api)
    r = api.c.put(f"/api/overlays/{o['id']}", json={"name": "mesh-z"})
    assert r.status_code == 200, r.text
    n = api.c.get(f"/api/networks/{o['network_id']}").json()
    assert n["description"] == "Range of mesh mesh-z"


def test_a_description_written_by_hand_stays(api):
    """Any PUT with `name` or `subnet` in it wrote the generated one over it (#555)."""
    o = api.c.post("/api/overlays", json={"name": "mesh-a", "provider": "x", "subnet": "100.64.0.0/24"}).json()
    net = f"/api/networks/{o['network_id']}"
    url = f"/api/overlays/{o['id']}"

    def says():
        return api.c.get(net).json()["description"]

    # Still the generated one: it follows the name, whatever else is sent.
    assert api.c.put(url, json={"name": "mesh-b", "subnet": "100.64.0.0/23"}).status_code == 200
    assert says() == "Range of mesh mesh-b"
    assert api.c.put(net, json={"description": "Laptops and phones"}).status_code == 200
    for body in ({"name": "mesh-b"}, {"name": "mesh-c"}, {"subnet": "100.64.0.0/22"}, {"name": "mesh-d", "subnet": "100.64.0.0/21"}):
        assert api.c.put(url, json=body).status_code == 200
        assert says() == "Laptops and phones", body

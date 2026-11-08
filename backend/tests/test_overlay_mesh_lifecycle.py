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


def test_put_subnet_with_member_overlay_ip_is_409(api):
    o = _create(api).json()
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "phone", "overlay_ip": "100.64.0.9"},
    )
    assert r.status_code == 201, r.text
    r = api.c.put(f"/api/overlays/{o['id']}", json={"subnet": "100.64.0.0/10"})
    assert r.status_code == 409, r.text
    assert _code(r) == "overlay_ip_on_members"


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

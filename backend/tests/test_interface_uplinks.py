"""An Internet line on a host's interface (#597): a rented server, a machine
on its own line. One per interface, whatever the host's role, never on a bond
member nor on a mesh, never dropped unasked."""

import pytest
from sqlmodel import Session, select

LINE = {"kind": "fiber", "carrier": "ISP One", "public_addresses": ["203.0.113.8"]}


@pytest.fixture
def fw(api):
    site = api.site("site-a")
    lan = api.network(site["id"])
    host = api._post("/api/hosts", {"hostname": "fw-a", "kind": "virtual"})
    wan = api._post("/api/interfaces", {"host_id": host["id"], "name": "wan0"})
    nic = api._post("/api/interfaces", {"host_id": host["id"], "name": "lan0", "network_id": lan["id"], "ip": "10.0.0.5"})
    return {"site": site, "lan": lan, "host": host, "wan": wan, "nic": nic}


def _stored():
    """The interfaces with a line, in the table: the export leaves out one
    whose interface is gone."""
    from dependencies import engine
    from models import Uplink

    with Session(engine) as s:
        return [str(u.interface_id) for u in s.exec(select(Uplink)).all()]


def _put(api, iface, **body):
    return api.c.put(f"/api/interfaces/{iface['id']}/uplink", json=body or LINE)


def _site_lines(api, site):
    return api.c.get(f"/api/sites/overview?site_id={site['id']}").json()[0]["uplinks"]


def _line_of(api, host, iface):
    row = next(h for h in api.c.get("/api/hosts/overview").json() if h["id"] == host["id"])
    return next(i for i in row["interfaces"] if i["id"] == iface["id"])["uplink"]


def test_one_line_per_interface(api, fw):
    r = _put(api, fw["wan"])
    assert r.status_code == 200, r.text
    assert (r.json()["interface_id"], r.json()["port_id"], r.json()["role"]) == (fw["wan"]["id"], None, "primary")
    # a PUT replaces the whole line
    r = _put(api, fw["wan"], kind="dsl", role="failover")
    assert (r.json()["kind"], r.json()["carrier"]) == ("dsl", None)
    assert _line_of(api, fw["host"], fw["wan"])["kind"] == "dsl"
    assert _line_of(api, fw["host"], fw["nic"]) is None
    assert _put(api, fw["wan"], kind="carrier-pigeon").status_code == 422
    url = f"/api/interfaces/{fw['wan']['id']}/uplink"
    assert api.c.delete(url).status_code == 200
    r = api.c.delete(url)
    assert (r.status_code, r.json()["code"]) == (404, "uplink_not_found")


@pytest.mark.parametrize("role", [None, "server", "media"])
def test_on_any_host(api, fw, role):
    nas = api.host("nas", role=role)
    nic = api._post("/api/interfaces", {"host_id": nas["id"], "name": "eth0"})
    r = _put(api, nic)
    assert r.status_code == 200, r.text
    # a change of role asks nothing, and the line follows its interface
    assert api.c.put(f"/api/hosts/{nas['id']}", json={"role": "storage"}).status_code == 200
    assert api.c.put(f"/api/interfaces/{nic['id']}", json={"host_id": fw["host"]["id"]}).status_code == 200
    assert _line_of(api, fw["host"], nic) is not None


def test_never_on_a_mesh_interface(api, fw):
    """A mesh is a VPN on top of a line, not where the Internet comes in."""
    mesh = api._post("/api/overlays", {"name": "mesh-a", "provider": "other", "subnet": "10.99.0.0/24"})
    wg = api.interface(fw["host"]["id"], "wg0", network_id=mesh["network_id"], ip="10.99.0.2")
    r = _put(api, wg)
    assert (r.status_code, r.json()["code"]) == (422, "uplink_on_mesh_interface"), r.text
    # nor by moving one with a line onto it
    assert _put(api, fw["wan"]).status_code == 200
    r = api.c.put(f"/api/interfaces/{fw['wan']['id']}", json={"network_id": mesh["network_id"], "ip": "10.99.0.3"})
    assert (r.status_code, r.json()["code"]) == (422, "uplink_on_mesh_interface"), r.text
    # an import neither
    doc = api.c.get("/api/export").json()
    doc["uplinks"][0]["interface_ref"] = next(i["_ref"] for i in doc["interfaces"] if i["name"] == "wg0")
    r = api.c.post("/api/import", json=doc)
    assert (r.status_code, r.json()["code"]) == (422, "import_row_invalid"), r.text
    assert "mesh" in r.json()["detail"]


def test_the_site_lists_it(api, fw):
    # no network on the interface: the host's own site
    assert _put(api, fw["wan"]).status_code == 200
    assert api.c.put(f"/api/sites/{fw['site']['id']}/public-ip", json={"public_ip": "203.0.113.8"}).status_code == 204
    (line,) = _site_lines(api, fw["site"])
    assert (line["hostname"], line["interface_label"], line["appliance_id"], line["port_id"]) == ("fw-a", "wan0", None, None)
    assert (line["reported"], line["shared_with"]) == (True, [])
    # on a network: that network's site
    other = api.site("site-b")
    net = api.network(other["id"], "10.9.0.0/24", vlan=9)
    r = api.c.put(f"/api/interfaces/{fw['wan']['id']}", json={"network_id": net["id"], "ip": "10.9.0.2"})
    assert r.status_code == 200, r.text
    assert _site_lines(api, fw["site"]) == []
    assert [x["hostname"] for x in _site_lines(api, other)] == ["fw-a"]


def test_a_routers_line_comes_first(api, fw):
    """A machine on its own line, primary for it, is never the site's main one
    where a router has one, a balanced or a spare one included."""
    _put(api, fw["wan"])
    gw = api._post("/api/appliances", {"name": "gw-z", "kind": "router", "site_id": fw["site"]["id"]})
    port = api._post(f"/api/appliances/{gw['id']}/ports", {"number": 1, "role": "wan"})
    line = {"kind": "dsl", "role": "failover", "public_addresses": ["203.0.113.90"]}
    assert api.c.put(f"/api/appliances/{gw['id']}/ports/{port['id']}/uplink", json=line).status_code == 200
    site = api.c.get(f"/api/sites/overview?site_id={fw['site']['id']}").json()[0]
    assert [u["appliance_name"] or u["hostname"] for u in site["uplinks"]] == ["gw-z", "fw-a"]
    assert site["main_public_address"] == "203.0.113.90"


def test_removing_it_can_keep_its_addresses(api, fw):
    """They stay at the site, on no line and on nobody; without asking they go."""
    web = api.interface(api.host("vm-web")["id"], "eth0", network_id=fw["lan"]["id"], ip="10.0.0.9")
    url = f"/api/interfaces/{fw['wan']['id']}/uplink"
    assert _put(api, fw["wan"], kind="fiber", public_addresses=["203.0.113.8", "203.0.113.16/29"]).status_code == 200
    assert api.c.put(f"/api/interfaces/{web['id']}", json={"public_addresses": ["203.0.113.8"]}).status_code == 200
    assert api.c.delete(url, params={"keep_addresses": True}).status_code == 200
    rows = api.c.get("/api/public-addresses").json()
    assert {(r["address"], r["site_id"], r["uplink_id"], r["interface_id"]) for r in rows} == {
        ("203.0.113.8", fw["site"]["id"], None, None), ("203.0.113.16/29", fw["site"]["id"], None, None)}
    # the next line takes them back, and a plain delete drops them
    assert _put(api, fw["wan"], kind="fiber", public_addresses=["203.0.113.8", "203.0.113.16/29"]).status_code == 200
    assert api.c.delete(url).status_code == 200
    assert api.c.get("/api/public-addresses").json() == []


def test_addresses_with_no_site_to_stay_at_are_not_kept(api):
    nic = api.interface(api.host("vps-a")["id"], "eth0")
    assert _put(api, nic).status_code == 200
    url = f"/api/interfaces/{nic['id']}/uplink"
    r = api.c.delete(url, params={"keep_addresses": True})
    assert (r.status_code, r.json()["code"]) == (422, "public_address_no_site"), r.text
    assert _stored() == [nic["id"]]
    assert api.c.delete(url).status_code == 200


def test_in_a_bond_the_line_is_the_bonds(api, fw):
    a, b = (api._post("/api/interfaces", {"host_id": fw["host"]["id"], "name": n}) for n in ("eth1", "eth2"))
    body = {"name": "bond0", "mode": "active-backup", "host_id": fw["host"]["id"], "member_ids": [a["id"], b["id"]]}
    assert _put(api, a).status_code == 200
    r = api.c.post("/api/bonds", json=body)
    assert (r.status_code, r.json()["code"]) == (409, "bond_member_has_uplink"), r.text
    assert api.c.delete(f"/api/interfaces/{a['id']}/uplink").status_code == 200
    bond = api._post("/api/bonds", body)
    r = _put(api, a)
    assert (r.status_code, r.json()["code"]) == (422, "uplink_on_bond_member")
    dev = next(i for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"] == bond["id"])
    assert _put(api, dev).status_code == 200
    # the bond's own interface goes with it, and so does the line
    assert api.c.delete(f"/api/bonds/{bond['id']}").status_code == 200
    assert _stored() == []


@pytest.mark.parametrize("what", ["interface", "host", "network"])
def test_a_delete_that_takes_the_interface_takes_its_line(api, fw, what):
    assert _put(api, fw["wan"]).status_code == 200 and _put(api, fw["nic"], kind="fiber").status_code == 200
    url, left = {
        "interface": (f"/api/interfaces/{fw['nic']['id']}", [fw["wan"]["id"]]),
        "host": (f"/api/hosts/{fw['host']['id']}", []),
        "network": (f"/api/networks/{fw['lan']['id']}", [fw["wan"]["id"]]),
    }[what]
    assert api.c.delete(url).status_code == 200
    assert _stored() == left


def test_a_bonds_line_outlives_the_network_it_is_on(api, fw):
    a, b = (api._post("/api/interfaces", {"host_id": fw["host"]["id"], "name": n})["id"] for n in ("eth1", "eth2"))
    bond = api._post("/api/bonds", {
        "name": "bond0", "mode": "active-backup", "host_id": fw["host"]["id"], "member_ids": [a, b],
        "network_id": fw["lan"]["id"], "ip": "10.0.0.6"})
    dev = next(i for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"] == bond["id"])
    assert _put(api, dev).status_code == 200
    assert api.c.delete(f"/api/networks/{fw['lan']['id']}").status_code == 200
    assert _stored() == [dev["id"]]


def test_another_accounts_interface_is_not_found(api, fw, make_client):
    from tests.conftest import login, register

    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    url = f"/api/interfaces/{fw['wan']['id']}/uplink"
    assert other.put(url, json=LINE).status_code == 404
    assert other.delete(url).status_code == 404


def test_round_trip_and_what_an_import_refuses(api, fw, make_client):
    from tests.conftest import login, register

    assert _put(api, fw["wan"]).status_code == 200
    a, b = (api._post("/api/interfaces", {"host_id": fw["host"]["id"], "name": n}) for n in ("eth1", "eth2"))
    api._post("/api/bonds", {"name": "bond0", "mode": "active-backup", "host_id": fw["host"]["id"], "member_ids": [a["id"], b["id"]]})
    doc = api.c.get("/api/export").json()
    (line,) = doc["uplinks"]
    refs = {i["name"]: i["_ref"] for i in doc["interfaces"]}
    assert (line["port_ref"], line["interface_ref"]) == (None, refs["wan0"])

    other = make_client()
    register(other, "frank")
    login(other, "frank")

    def load(*lines):
        return other.post("/api/import", json={**doc, "uplinks": list(lines)})

    for lines, code in (
        ([{**line, "interface_ref": None}], "import_uplink_place_ambiguous"),
        ([{**line, "port_ref": "p_0"}], "import_uplink_place_ambiguous"),
        ([{**line, "interface_ref": "i_nope"}], "import_interface_ref_not_found"),
        ([{**line, "interface_ref": refs["eth1"]}], "import_uplink_on_bond_member"),
        ([line, line], "import_uplink_interface_twice"),
    ):
        r = load(*lines)
        assert (r.status_code, r.json()["code"]) == (422, code), r.text
    r = load(line)
    assert r.status_code == 200, r.text
    assert other.get("/api/export").json()["uplinks"] == doc["uplinks"]

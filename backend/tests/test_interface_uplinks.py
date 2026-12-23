"""An Internet line on an interface of a router host (#597): a router or
firewall that runs as a VM has no WAN port. One per interface, only while the
host's role is `router`, never on a bond member, never dropped unasked."""

import pytest
from sqlmodel import Session, select

LINE = {"kind": "fiber", "carrier": "ISP One", "public_addresses": ["203.0.113.8"]}


@pytest.fixture
def fw(api):
    site = api.site("site-a")
    lan = api.network(site["id"])
    host = api._post("/api/hosts", {"hostname": "fw-a", "kind": "virtual", "role": "router"})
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


def test_only_on_a_router_host(api, fw):
    nas = api.host("nas")
    nic = api._post("/api/interfaces", {"host_id": nas["id"], "name": "eth0"})
    r = _put(api, nic)
    assert (r.status_code, r.json()["code"]) == (422, "uplink_needs_router_host")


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


def test_a_pair_shares_the_line(api, fw):
    cluster = api._post("/api/clusters", {"name": "fw-pair", "type": "other"})
    peer = api._post("/api/hosts", {"hostname": "fw-b", "kind": "virtual", "role": "router", "cluster_id": cluster["id"]})
    assert api.c.put(f"/api/hosts/{fw['host']['id']}", json={"cluster_id": cluster["id"]}).status_code == 200
    api._post("/api/interfaces", {"host_id": peer["id"], "name": "lan0", "network_id": fw["lan"]["id"], "ip": "10.0.0.6"})
    assert _put(api, fw["nic"]).status_code == 200
    (line,) = _site_lines(api, fw["site"])
    assert line["shared_with"] == [{"host_id": peer["id"], "hostname": "fw-b"}]


def test_the_role_goes_only_with_the_line(api, fw):
    assert _put(api, fw["wan"]).status_code == 200
    url = f"/api/hosts/{fw['host']['id']}"
    for role in (None, "server"):
        r = api.c.put(url, json={"role": role})
        assert (r.status_code, r.json()["code"]) == (409, "host_has_uplinks"), r.text
    # the same role, or another field, asks nothing
    assert api.c.put(url, json={"role": "router", "description": "edge"}).status_code == 200
    # a save refused for another reason keeps the line
    assert api.c.put(url, json={"role": "nope", "remove_uplinks": True}).status_code == 422
    assert api.c.put(url, json={"role": None, "remove_uplinks": True, "cluster_id": fw["wan"]["id"]}).status_code >= 400
    assert _line_of(api, fw["host"], fw["wan"]) is not None
    assert api.c.put(url, json={"role": None, "remove_uplinks": True}).status_code == 200
    assert _line_of(api, fw["host"], fw["wan"]) is None


def test_it_moves_only_to_another_router(api, fw):
    assert _put(api, fw["wan"]).status_code == 200
    url = f"/api/interfaces/{fw['wan']['id']}"
    r = api.c.put(url, json={"host_id": api.host("nas")["id"]})
    assert (r.status_code, r.json()["code"]) == (409, "interface_has_uplink")
    peer = api._post("/api/hosts", {"hostname": "fw-b", "role": "router"})
    assert api.c.put(url, json={"host_id": peer["id"]}).status_code == 200
    assert _line_of(api, peer, fw["wan"]) is not None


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
    nas = api.host("nas")
    api._post("/api/interfaces", {"host_id": nas["id"], "name": "nas0"})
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
        ([{**line, "interface_ref": refs["nas0"]}], "import_uplink_host_not_router"),
        ([{**line, "interface_ref": refs["eth1"]}], "import_uplink_on_bond_member"),
        ([line, line], "import_uplink_interface_twice"),
    ):
        r = load(*lines)
        assert (r.status_code, r.json()["code"]) == (422, code), r.text
    r = load(line)
    assert r.status_code == 200, r.text
    assert other.get("/api/export").json()["uplinks"] == doc["uplinks"]

"""An access point uplinked to another one over the air (#580): one uplink,
a cable or the air, in chains that never loop, read back from both ends."""

import pytest


@pytest.fixture
def site(api):
    return api.site()["id"]


@pytest.fixture
def ap(api, site):
    def _ap(name, uplink=None, **kw):
        body = {"site_id": site, "name": name, "kind": "ap", **kw}
        if uplink:
            body["wireless_uplink_id"] = uplink["id"]
        return api._post("/api/appliances", body)

    return _ap


@pytest.fixture
def chain(api, site, ap):
    """sw1 port 1 ⇄ ap-1 ~ ap-2 ~ ap-3."""
    sw = api.appliance(site, name="sw1")
    one = ap("ap-1")
    _cable(api, one, one["ports"][0], peer_port_id=sw["ports"][0]["id"])
    two = ap("ap-2", one)
    return sw, one, two, ap("ap-3", two)


def _link(api, appliance, port, **peer):
    return api.c.post(f"/api/appliances/{appliance['id']}/ports/{port['id']}/link", json=peer)


def _cable(api, appliance, port, **peer):
    r = _link(api, appliance, port, **peer)
    assert r.status_code == 201, r.text


def _uplink(api, appliance, to):
    return api.c.put(f"/api/appliances/{appliance['id']}", json={"wireless_uplink_id": to and to["id"]})


def _refused(r, status, code):
    assert (r.status_code, r.json()["code"]) == (status, code), r.text


def _overview(api):
    return {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}


# ---- what can be uplinked --------------------------------------------


def test_it_is_set_moved_and_removed(api, ap):
    one, two, three = ap("ap-1"), ap("ap-2"), ap("ap-3")
    assert three["wireless_uplink_id"] is None
    assert _uplink(api, three, one).json()["wireless_uplink_id"] == one["id"]
    assert _uplink(api, three, two).json()["wireless_uplink_id"] == two["id"]
    # An update that doesn't name it leaves it.
    r = api.c.put(f"/api/appliances/{three['id']}", json={"model": "outdoor"})
    assert r.json()["wireless_uplink_id"] == two["id"]
    assert _uplink(api, three, None).json()["wireless_uplink_id"] is None


def test_access_points_only_at_both_ends(api, site, ap):
    sw, one = api.appliance(site, name="sw1"), ap("ap-1")
    _refused(_uplink(api, sw, one), 422, "wireless_uplink_ap_only")
    _refused(_uplink(api, one, sw), 422, "wireless_uplink_ap_only")
    for kind, to in (("switch", one), ("ap", sw)):
        r = api.c.post("/api/appliances", json={"site_id": site, "name": "x", "kind": kind, "wireless_uplink_id": to["id"]})
        assert r.status_code == 422, r.text


def test_never_a_loop(api, chain):
    _, one, two, three = chain
    # The root is cabled: free its uplink, so the loop alone is what refuses.
    api.c.delete(f"/api/appliances/{one['id']}/ports/{one['ports'][0]['id']}/link")
    _refused(_uplink(api, one, one), 422, "wireless_uplink_to_self")
    _refused(_uplink(api, one, two), 409, "wireless_uplink_loop")
    _refused(_uplink(api, one, three), 409, "wireless_uplink_loop")


def test_another_accounts_access_point_is_not_found(api, ap, make_client):
    from tests.conftest import Api, login, register

    one, other = ap("ap-1"), make_client()
    register(other, "mallory")
    login(other, "mallory")
    theirs = Api(other)
    mine = theirs.appliance(theirs.site()["id"], name="ap-x", kind="ap", ports=None)
    _refused(_uplink(theirs, mine, one), 404, "wireless_uplink_not_found")


# ---- a cable or the air ----------------------------------------------


def test_a_cabled_uplink_takes_no_wireless_one(api, chain):
    _, one, *_ = chain
    other = api._post("/api/appliances", {"site_id": one["site_id"], "name": "ap-9", "kind": "ap"})
    _refused(_uplink(api, one, other), 409, "uplink_cabled")


def test_a_wireless_uplink_takes_no_cable_from_either_end(api, chain):
    sw, _, two, _ = chain
    mine, theirs = two["ports"][0], sw["ports"][1]
    _refused(_link(api, two, mine, peer_port_id=theirs["id"]), 409, "uplink_over_air")
    _refused(_link(api, sw, theirs, peer_port_id=mine["id"]), 409, "uplink_over_air")
    host = api.host("nas")
    nic = api.interface(host["id"], "eth0")
    _refused(_link(api, two, mine, peer_interface_id=nic["id"]), 409, "uplink_over_air")
    _uplink(api, two, None)
    _cable(api, two, mine, peer_port_id=theirs["id"])


def test_its_other_ports_are_cabled_as_usual(api, chain):
    *_, three = chain
    r = api.c.post(f"/api/appliances/{three['id']}/ports", json={"number": 1})
    nic = api.interface(api.host("cam")["id"], "eth0")
    _cable(api, three, r.json(), peer_interface_id=nic["id"])
    assert _overview(api)["ap-3"]["wireless_path"][0]["name"] == "ap-2"


def test_connecting_a_bond_skips_an_uplink_over_the_air(api, chain):
    sw, _, two, _ = chain
    extra = api.c.post(f"/api/appliances/{two['id']}/ports", json={"number": 1}).json()
    mine = api.bond(name="lag-a", mode="lacp", appliance_id=two["id"], member_ids=[two["ports"][0]["id"], extra["id"]])
    theirs = api.bond(name="lag-b", mode="lacp", appliance_id=sw["id"], member_ids=[p["id"] for p in sw["ports"][1:3]])
    r = api.c.post(f"/api/bonds/{mine['id']}/connect", json={"peer_bond_id": theirs["id"]})
    assert r.status_code == 200, r.text
    assert [ln["port_id"] for ln in r.json()["created"]] == [extra["id"]]
    assert len(r.json()["skipped"]) == 1


# ---- read back --------------------------------------------------------


def test_the_overview_follows_the_chain_both_ways(api, chain):
    rows = _overview(api)
    way = {n: [h["name"] for h in rows[n]["wireless_path"]] for n in rows}
    assert way == {"sw1": [], "ap-1": [], "ap-2": ["ap-1"], "ap-3": ["ap-2", "ap-1"]}
    for name in ("ap-2", "ap-3"):
        peer = rows[name]["wireless_path_peer"]
        assert (peer["appliance_name"], peer["port_number"]) == ("sw1", 1)
    assert rows["ap-1"]["wireless_path_peer"] is None
    behind = {n: [(c["name"], [x["name"] for x in c["then"]]) for c in rows[n]["wireless_aps"]] for n in rows}
    assert behind == {"sw1": [], "ap-1": [("ap-2", ["ap-3"])], "ap-2": [("ap-3", [])], "ap-3": []}


def test_one_appliance_alone_reads_the_same(api, chain):
    whole = _overview(api)
    for a in chain:
        row = api.c.get("/api/appliances/overview", params={"appliance_id": a["id"]}).json()[0]
        for key in ("wireless_path", "wireless_path_peer", "wireless_aps"):
            assert row[key] == whole[a["name"]][key]


def test_a_root_with_no_cable_ends_the_path(api, ap):
    ap("ap-2", ap("ap-1"))
    row = _overview(api)["ap-2"]
    assert [h["name"] for h in row["wireless_path"]] == ["ap-1"]
    assert row["wireless_path_peer"] is None


def test_the_topology_has_one_wireless_edge_per_uplink(api, chain):
    _, one, two, three = chain
    edges = [e for e in api.c.get("/api/topology").json()["edges"] if e["kind"] == "wireless"]
    assert {(e["source"], e["target"], e["layer"]) for e in edges} == {
        (f"appliance:{two['id']}", f"appliance:{one['id']}", "physical"),
        (f"appliance:{three['id']}", f"appliance:{two['id']}", "physical"),
    }


def test_deleting_the_upstream_leaves_the_uplink_not_recorded(api, chain):
    _, _, two, three = chain
    assert api.c.delete(f"/api/appliances/{two['id']}").status_code == 200
    assert api.c.get(f"/api/appliances/{three['id']}").json()["wireless_uplink_id"] is None


# ---- with addresses of its own (#624) -----------------------------------


@pytest.fixture
def routing(api, site, ap):
    """ap-1 ~ ap-2, which also holds an address on two networks."""
    lan, iot = (api.network(site, f"10.{n}.0.0/24", vlan=n) for n in (20, 30))
    one = ap("ap-1")
    two = ap(
        "ap-2", one, management_ip="10.20.0.2", management_network_id=lan["id"],
        addresses=[{"network_id": iot["id"], "ip": "10.30.0.2"}],
    )
    return one, two, iot


def _both(row):
    return [h["name"] for h in row["wireless_path"]], [x["ip"] for x in row["addresses"]]


def test_the_uplink_and_the_addresses_are_edited_apart(api, routing):
    one, two, iot = routing
    assert _both(_overview(api)["ap-2"]) == (["ap-1"], ["10.30.0.2"])
    moved = [{"network_id": iot["id"], "ip": "10.30.0.3"}]
    for body, way, ips in (
        ({"addresses": moved}, ["ap-1"], ["10.30.0.3"]),
        ({"wireless_uplink_id": None}, [], ["10.30.0.3"]),
        ({"wireless_uplink_id": one["id"]}, ["ap-1"], ["10.30.0.3"]),
        ({"wireless_uplink_id": one["id"], "addresses": []}, ["ap-1"], []),
    ):
        r = api.c.put(f"/api/appliances/{two['id']}", json=body)
        assert r.status_code == 200, r.text
        assert _both(_overview(api)["ap-2"]) == (way, ips)


def test_a_refused_uplink_saves_no_address(api, routing):
    one, two, _ = routing
    r = api.c.put(f"/api/appliances/{one['id']}", json={
        "wireless_uplink_id": two["id"], "addresses": [{"network_id": routing[2]["id"], "ip": "10.30.0.9"}]})
    _refused(r, 409, "wireless_uplink_loop")
    assert _both(_overview(api)["ap-1"]) == ([], [])


def test_deletes_take_the_one_and_leave_the_other(api, routing):
    one, two, iot = routing
    assert api.c.delete(f"/api/networks/{iot['id']}").status_code == 200
    assert _both(_overview(api)["ap-2"]) == (["ap-1"], [])
    again = api.network(two["site_id"], "10.30.0.0/24", vlan=30)
    r = api.c.put(f"/api/appliances/{two['id']}", json={"addresses": [{"network_id": again["id"], "ip": "10.30.0.2"}]})
    assert r.status_code == 200, r.text
    assert api.c.delete(f"/api/appliances/{one['id']}").status_code == 200
    assert _both(_overview(api)["ap-2"]) == ([], ["10.30.0.2"])


# ---- backup -----------------------------------------------------------


def test_a_backup_brings_the_chain_back_in_any_order(api, chain):
    doc = api.c.get("/api/export").json()
    doc["appliances"].reverse()
    assert api.c.post("/api/import", json=doc).status_code == 200
    rows = _overview(api)
    assert [h["name"] for h in rows["ap-3"]["wireless_path"]] == ["ap-2", "ap-1"]
    assert rows["ap-3"]["wireless_path_peer"]["appliance_name"] == "sw1"


def test_a_backup_keeps_the_uplink_and_the_addresses(api, routing):
    doc = api.c.get("/api/export").json()
    r = api.c.post("/api/import", json=doc)
    assert (r.status_code, r.json()["warnings"]) == (200, []), r.text
    assert api.c.get("/api/export").json()["appliances"] == doc["appliances"]
    assert _both(_overview(api)["ap-2"]) == (["ap-1"], ["10.30.0.2"])


def test_a_document_without_the_field_still_imports(api, chain):
    doc = api.c.get("/api/export").json()
    for a in doc["appliances"]:
        del a["wireless_uplink_ref"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert _overview(api)["ap-3"]["wireless_path"] == []


def _by_name(doc):
    return {a["name"]: a for a in doc["appliances"]}


def _unknown(doc):
    _by_name(doc)["ap-3"]["wireless_uplink_ref"] = "ap_99"


def _to_a_switch(doc):
    _by_name(doc)["ap-3"]["wireless_uplink_ref"] = _by_name(doc)["sw1"]["_ref"]


def _on_a_switch(doc):
    _by_name(doc)["sw1"]["wireless_uplink_ref"] = _by_name(doc)["ap-3"]["_ref"]


def _to_itself(doc):
    _by_name(doc)["ap-3"]["wireless_uplink_ref"] = _by_name(doc)["ap-3"]["_ref"]


def _loop(doc):
    doc["appliance_links"] = []
    _by_name(doc)["ap-1"]["wireless_uplink_ref"] = _by_name(doc)["ap-3"]["_ref"]


def _cabled_too(doc):
    _by_name(doc)["ap-1"]["wireless_uplink_ref"] = "ap_new"
    doc["appliances"].append({"_ref": "ap_new", "kind": "ap", "name": "ap-9", "site_ref": doc["sites"][0]["_ref"]})


@pytest.mark.parametrize("spoil", [_unknown, _to_a_switch, _on_a_switch, _to_itself, _loop, _cabled_too])
def test_an_import_refuses_what_the_api_refuses(api, chain, spoil):
    doc = api.c.get("/api/export").json()
    spoil(doc)
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    # Refused whole: the workspace is as it was.
    assert [h["name"] for h in _overview(api)["ap-3"]["wireless_path"]] == ["ap-2", "ap-1"]

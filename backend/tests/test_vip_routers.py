"""The routers that hold a VIP are recorded on it (#664), instead of being
every router of the site with an address on the network it is the gateway of."""

from __future__ import annotations

from uuid import uuid4

import pytest

from tests.conftest import Api, login, register


@pytest.fixture
def lab(api):
    site = api.site("site-a")
    lan = api.network(site["id"], gateway="10.0.0.1")
    dmz = api.network(site["id"], "10.0.9.0/24", gateway="10.0.9.1")
    return {
        "site": site, "lan": lan, "dmz": dmz, "cluster": api._post("/api/clusters", {"name": "k8s-a"}),
        **{n: _router(api, site, f"fw-{n}", (lan, f"10.0.0.{i}")) for i, n in enumerate("abc", 2)},
    }


def _router(api, site, name, *addresses, kind="router"):
    (network, ip), *further = addresses
    return api._post("/api/appliances", {
        "site_id": site["id"], "name": name, "kind": kind, "management_network_id": network["id"],
        "management_ip": ip, "addresses": [{"network_id": n["id"], "ip": x} for n, x in further]})


def _vip(api, network, *routers, ip="10.0.0.1", name="fw-vip", **body):
    return api._post("/api/vips", {
        "hostname": name, "network_id": network["id"], "ip": ip, "appliance_ids": [r["id"] for r in routers], **body})


def _refused(r, status, code):
    assert (r.status_code, r.json().get("code")) == (status, code), r.text


def _put(api, vip, **body):
    return api.c.put(f"/api/vips/{vip['id']}", json=body)


def _ids(*rows):
    return [r["id"] for r in rows]


def _pairs(api):
    return {a["name"]: [p["name"] for p in a["pair"]] for a in api.c.get("/api/appliances/overview").json() if a["pair"]}


def _line(api, router, **body):
    port = api._post(f"/api/appliances/{router['id']}/ports", {"number": 1, "role": "wan"})
    r = api.c.put(f"/api/appliances/{router['id']}/ports/{port['id']}/uplink", json={"kind": "fiber", **body})
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------------
#  Who is a pair
# ---------------------------------------------------------------------

def test_a_third_router_on_the_network_stays_out(api, lab):
    _line(api, lab["a"])
    vip = _vip(api, lab["lan"], lab["b"], lab["a"])
    assert vip["appliance_ids"] == _ids(lab["a"], lab["b"])  # by name
    assert api.c.get(f"/api/vips/{vip['id']}").json() == vip and api.c.get("/api/vips").json() == [vip]
    assert _pairs(api) == {"fw-a": ["fw-b"], "fw-b": ["fw-a"]}
    [line] = api.c.get("/api/sites/overview").json()[0]["uplinks"]
    assert line["shared_with"] == [{"appliance_id": lab["b"]["id"], "name": "fw-b"}]


def test_nothing_is_deduced(api, lab):
    vip = _vip(api, lab["lan"])
    assert vip["appliance_ids"] == [] and _pairs(api) == {}


def test_two_groups_on_two_networks(api, lab):
    d, e = (_router(api, lab["site"], f"fw-{n}", (lab["dmz"], f"10.0.9.{i}")) for i, n in enumerate("de", 2))
    _vip(api, lab["lan"], lab["a"], lab["b"])
    _vip(api, lab["dmz"], d, e, ip="10.0.9.1", name="dmz-vip")
    assert _pairs(api) == {"fw-a": ["fw-b"], "fw-b": ["fw-a"], "fw-d": ["fw-e"], "fw-e": ["fw-d"]}


def test_a_pair_behind_a_vip_that_is_not_the_gateway(api, lab):
    _vip(api, lab["lan"], lab["a"], lab["c"], ip="10.0.0.50")
    assert _pairs(api) == {"fw-a": ["fw-c"], "fw-c": ["fw-a"]}


# ---------------------------------------------------------------------
#  What a save takes
# ---------------------------------------------------------------------

def test_a_write_replaces_the_set_and_an_omitted_one_keeps_it(api, lab):
    vip = _vip(api, lab["lan"], lab["a"], lab["b"])
    for body in ({"description": "CARP"}, {"appliance_ids": None}):
        assert _put(api, vip, **body).json()["appliance_ids"] == _ids(lab["a"], lab["b"])
    assert _put(api, vip, appliance_ids=_ids(lab["b"], lab["c"])).json()["appliance_ids"] == _ids(lab["b"], lab["c"])
    assert _put(api, vip, appliance_ids=[]).json()["appliance_ids"] == []


def test_a_cluster_or_routers_and_one_save_swaps_them(api, lab):
    both = {"cluster_id": lab["cluster"]["id"], "appliance_ids": _ids(lab["a"])}
    _refused(api.c.post("/api/vips", json={"hostname": "v", "network_id": lab["lan"]["id"], "ip": "10.0.0.1", **both}),
             422, "vip_cluster_and_routers")
    vip = _vip(api, lab["lan"], lab["a"], lab["b"])
    _refused(_put(api, vip, cluster_id=lab["cluster"]["id"]), 422, "vip_cluster_and_routers")
    # from the cluster's side too: nothing is dropped behind the user
    r = api.c.put(f"/api/clusters/{lab['cluster']['id']}", json={"vip_ids": [vip["id"]]})
    _refused(r, 409, "vip_held_by_routers")
    r = _put(api, vip, cluster_id=lab["cluster"]["id"], appliance_ids=[]).json()
    assert (r["cluster_id"], r["appliance_ids"]) == (lab["cluster"]["id"], [])
    _refused(_put(api, vip, appliance_ids=_ids(lab["a"])), 422, "vip_cluster_and_routers")
    r = _put(api, vip, cluster_id=None, appliance_ids=_ids(lab["a"])).json()
    assert (r["cluster_id"], r["appliance_ids"]) == (None, _ids(lab["a"]))


def test_only_a_router_with_an_address_on_the_network(api, lab, make_client):
    switch = _router(api, lab["site"], "sw-core", (lab["lan"], "10.0.0.20"), kind="switch")
    elsewhere = _router(api, lab["site"], "fw-dmz", (lab["dmz"], "10.0.9.2"))
    other = make_client()
    register(other, "someone")
    login(other, "someone")
    theirs = Api(other)
    site = theirs.site("site-b")
    foreign = _router(theirs, site, "fw-x", (theirs.network(site["id"]), "10.0.0.2"))
    vip = _vip(api, lab["lan"], lab["a"])
    for who, status, code in (
        (switch["id"], 422, "vip_router_only"), (elsewhere["id"], 422, "vip_router_no_address"),
        (foreign["id"], 404, "appliance_ref_not_found"), (str(uuid4()), 404, "appliance_ref_not_found"),
    ):
        _refused(_put(api, vip, appliance_ids=[lab["a"]["id"], who]), status, code)
        _refused(api.c.post("/api/vips", json={
            "hostname": "v", "network_id": lab["lan"]["id"], "ip": "10.0.0.60", "appliance_ids": [who]}), status, code)
    assert api.c.get("/api/vips").json() == [vip]


def test_a_vip_moved_to_a_network_they_are_not_on(api, lab):
    vip = _vip(api, lab["lan"], lab["a"])
    move = {"network_id": lab["dmz"]["id"], "ip": "10.0.9.1"}
    _refused(_put(api, vip, **move), 422, "vip_router_no_address")
    assert _put(api, vip, **move, appliance_ids=[]).status_code == 200


# ---------------------------------------------------------------------
#  What happens to the router later
# ---------------------------------------------------------------------

def test_a_router_keeps_an_address_on_the_network_of_its_vip(api, lab):
    a = f"/api/appliances/{lab['a']['id']}"
    vip = _vip(api, lab["lan"], lab["a"], lab["b"])
    for body in ({"management_network_id": None, "management_ip": None}, {"management_ip": None},
                 {"management_network_id": lab["dmz"]["id"], "management_ip": "10.0.9.2"}):
        _refused(api.c.put(a, json=body), 409, "appliance_holds_vip")
    # another address, or the same network among the further ones, is enough
    further = [{"network_id": lab["lan"]["id"], "ip": "10.0.0.12"}]
    assert api.c.put(a, json={"management_ip": "10.0.0.11"}).status_code == 200
    r = api.c.put(a, json={"management_network_id": None, "management_ip": None, "addresses": further})
    assert r.status_code == 200, r.text
    _refused(api.c.put(a, json={"addresses": []}), 409, "appliance_holds_vip")
    assert _put(api, vip, appliance_ids=_ids(lab["b"])).status_code == 200
    assert api.c.put(a, json={"addresses": []}).status_code == 200


def test_deleting_either_end(api, lab):
    from sqlmodel import Session, select

    from dependencies import engine
    from models import VipAppliance

    def links():
        with Session(engine) as s:
            return len(s.exec(select(VipAppliance)).all())

    one, two = _vip(api, lab["lan"], lab["a"], lab["b"]), _vip(api, lab["lan"], lab["a"], ip="10.0.0.50", name="v2")
    assert links() == 3
    assert api.c.delete(f"/api/appliances/{lab['a']['id']}").status_code == 200
    assert [v["appliance_ids"] for v in api.c.get("/api/vips").json()] == [_ids(lab["b"]), []]
    assert api.c.delete(f"/api/vips/{one['id']}").status_code == 200
    assert links() == 0 and [v["id"] for v in api.c.get("/api/vips").json()] == [two["id"]]


# ---------------------------------------------------------------------
#  A VIP and a router's line with one address
# ---------------------------------------------------------------------

@pytest.fixture
def wan(api, lab):
    """A public subnet two routers are on, the line on one of them."""
    net = api.network(lab["site"]["id"], "198.51.100.24/29", gateway="198.51.100.30")
    one, two = (_router(api, lab["site"], f"edge-{n}", (net, f"198.51.100.{i}")) for i, n in enumerate("ab", 26))
    _line(api, one, public_addresses=["198.51.100.25"])
    return {"net": net, "one": one, "two": two}


def test_the_line_of_one_of_its_routers_has_the_vips_ip(api, wan):
    body = {"hostname": "wan-vip", "network_id": wan["net"]["id"], "ip": "198.51.100.25"}
    for routers in ([], _ids(wan["two"])):
        _refused(api.c.post("/api/vips", json={**body, "appliance_ids": routers}), 409, "ip_used_by_public_address")
    vip = _vip(api, wan["net"], wan["one"], wan["two"], ip="198.51.100.25", name="wan-vip")
    assert _put(api, vip, description="re-saved").status_code == 200
    # the one with the line can't be taken off, the other can
    _refused(_put(api, vip, appliance_ids=_ids(wan["two"])), 409, "ip_used_by_public_address")
    assert _put(api, vip, appliance_ids=_ids(wan["one"])).status_code == 200


# ---------------------------------------------------------------------
#  Export and import
# ---------------------------------------------------------------------

def _doc(api):
    return api.c.get("/api/export").json()


def _import(api, doc):
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    return r.json()["warnings"]


def _held(api):
    names = {a["id"]: a["name"] for a in api.c.get("/api/appliances").json()}
    return {v["hostname"]: [names[a] for a in v["appliance_ids"]] for v in api.c.get("/api/vips").json()}


def test_a_round_trip_keeps_them(api, lab, wan):
    _vip(api, lab["lan"], lab["a"], lab["b"])
    _vip(api, wan["net"], wan["one"], wan["two"], ip="198.51.100.25", name="wan-vip")
    _vip(api, lab["dmz"], ip="10.0.9.1", name="dmz-vip")
    before, doc = _held(api), _doc(api)
    assert _import(api, doc) == [] and _held(api) == before
    assert before == {"fw-vip": ["fw-a", "fw-b"], "wan-vip": ["edge-a", "edge-b"], "dmz-vip": []}
    assert _doc(api)["vips"] == doc["vips"]


def test_a_document_from_before_gets_what_was_deduced(api, lab, wan):
    """Once: with the key, an empty set stays empty (above). Of three routers
    nobody can say which ones hold it: none, never all of them."""
    guest = api.network(lab["site"]["id"], "10.0.8.0/24", gateway="10.0.8.1")
    for i, name in enumerate(("fw-d", "fw-e"), 2):
        _router(api, lab["site"], name, (guest, f"10.0.8.{i}"))
    _vip(api, guest, ip="10.0.8.1", name="guest-vip")
    _vip(api, lab["lan"], lab["a"])
    _vip(api, lab["lan"], ip="10.0.0.50", name="not-the-gateway")
    _vip(api, lab["dmz"], ip="10.0.9.1", name="k8s", cluster_id=lab["cluster"]["id"])
    _vip(api, wan["net"], wan["one"], ip="198.51.100.25", name="wan-vip")
    doc = _doc(api)
    for vip in doc["vips"]:
        del vip["appliance_refs"]
    assert _import(api, doc) == []
    assert _held(api) == {
        "fw-vip": [], "guest-vip": ["fw-d", "fw-e"], "not-the-gateway": [], "k8s": [], "wan-vip": ["edge-a"]}
    # and what it restored saves again
    for vip in api.c.get("/api/vips").json():
        body = {k: vip[k] for k in ("hostname", "ip", "network_id", "cluster_id", "appliance_ids")}
        assert _put(api, vip, **body).status_code == 200


def test_what_the_version_before_could_leave_is_dropped_with_a_warning(api, lab):
    _vip(api, lab["lan"], lab["a"], lab["b"])
    doc = _doc(api)
    cluster = {**doc, "vips": [{**doc["vips"][0], "cluster_ref": doc["clusters"][0]["_ref"]}]}
    [warning] = _import(api, cluster)
    assert "fw-vip" in warning and _held(api) == {"fw-vip": []}
    gone = next(a for a in doc["appliances"] if a["name"] == "fw-a")
    gone["management_ip"] = gone["management_network_ref"] = None
    [warning] = _import(api, doc)
    assert "fw-vip" in warning and _held(api) == {"fw-vip": ["fw-b"]}


def test_a_document_that_names_something_else_is_refused(api, lab):
    _router(api, lab["site"], "sw-core", (lab["lan"], "10.0.0.20"), kind="switch")
    _vip(api, lab["lan"], lab["a"])
    doc = _doc(api)
    switch = next(a["_ref"] for a in doc["appliances"] if a["name"] == "sw-core")
    for ref, code, said in (("ap_99", "import_appliance_ref_not_found", "ap_99"),
                            (switch, "import_row_invalid", "sw-core isn't a router")):
        doc["vips"][0]["appliance_refs"] = [ref]
        r = api.c.post("/api/import", json=doc)
        assert r.status_code == 422, r.text
        assert r.json()["code"] == code and said in r.json()["detail"]
    assert _held(api) == {"fw-vip": ["fw-a"]}

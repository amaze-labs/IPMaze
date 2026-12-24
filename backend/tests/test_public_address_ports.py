"""An appliance's port has a public address like an interface or a VIP does
(#584), a line is recorded on a port that is not WAN yet, and removing a line
can leave its addresses at the site."""

from __future__ import annotations

import pytest

from tests.conftest import Api, login, register
from tests.test_public_addresses import (  # noqa: F401
    SUBNET, _addresses, _all, _line, _put, _record, _used, _vip, net,
)


@pytest.fixture
def fw(api, net):
    """A router behind gw-a, as a VM, with a port of its own."""
    a = api._post("/api/appliances", {
        "site_id": net["site"]["id"], "name": "fw-a", "kind": "router", "virtual": True})
    return {**a, "port": api._post(f"/api/appliances/{a['id']}/ports", {"label": "wan"})}


def _held(api, address):
    a = next(a for a in _all(api) if a["address"] == address)
    return a["site_id"], a["uplink_id"], a["interface_id"], a["vip_id"], a["port_id"]


def _row(api, net, address):
    site = api.c.get("/api/sites/overview", params={"site_id": net["site"]["id"]}).json()[0]
    return next(r for r in site["public_addresses"] if r["address"] == address)


def test_a_port_is_a_holder(api, net, fw):
    site, port = net["site"]["id"], fw["port"]["id"]
    a = _record(api, "198.51.100.25", site_id=site, port_id=port)
    assert a["port_id"] == port
    holder = _row(api, net, "198.51.100.25")["holder"]
    assert (holder["kind"], holder["appliance_id"], holder["appliance_name"], holder["port_id"], holder["label"]) == (
        "port", fw["id"], "fw-a", port, "wan")
    assert (holder["printed_number"], holder["unnumbered_index"], holder["media"]) == (1, None, None)
    # one holder: the one an update names takes over, null leaves nobody
    path = f"/api/public-addresses/{a['id']}"
    assert _put(api, path, interface_id=net["nic"]["id"])["port_id"] is None
    assert _put(api, path, port_id=port)["interface_id"] is None
    r = _record(api, "198.51.100.26", 422, site_id=site, port_id=port, interface_id=net["nic"]["id"])
    assert r["detail"][0]["type"] == "public_address_one_holder"
    # somebody else's list can't take it
    r = _put(api, f"/api/interfaces/{net['nic']['id']}", 409, public_addresses=["198.51.100.25"])
    assert (r["code"], r["params"]) == (
        "public_address_on_port", {"address": "198.51.100.25", "appliance": "fw-a", "port": "wan"})
    assert _put(api, path, port_id=None)["port_id"] is None
    # the port deleted, the address stays at the site
    _put(api, path, port_id=port)
    assert api.c.delete(f"/api/appliances/{fw['id']}/ports/{port}").status_code == 200
    assert _held(api, "198.51.100.25") == (site, None, None, None, None)


def test_another_accounts_port_is_not_found(api, net, fw, make_client):
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    theirs = Api(other)
    site = theirs.site("site-x")
    r = _record(theirs, "198.51.100.25", 404, site_id=site["id"], port_id=fw["port"]["id"])
    assert r["code"] == "port_not_found" and "fw-a" not in str(r)
    a = _record(theirs, "198.51.100.25", site_id=site["id"])
    r = _put(theirs, f"/api/public-addresses/{a['id']}", 404, port_id=fw["port"]["id"])
    assert r["code"] == "port_not_found"


@pytest.mark.parametrize("place", ["site", "other_line"])
def test_the_networks_page_names_the_ports_appliance(api, net, fw, place):
    """On no line, or on another router's: never that one, never a 500."""
    dmz = api.network(net["site"]["id"], SUBNET)
    where = {"site_id": net["site"]["id"]} if place == "site" else {"uplink_id": _line(api, net)["id"]}
    _record(api, "198.51.100.25", port_id=fw["port"]["id"], **where)
    row = _addresses(api, dmz)["198.51.100.25"]
    assert (row["kind"], row["hostname"], row["appliance_id"]) == ("appliance", "fw-a", fw["id"])
    assert _used(api, dmz) == 1


@pytest.mark.parametrize("own_first", [True, False])
def test_its_appliances_own_ip_is_one_fact(api, net, fw, own_first):
    dmz = api.network(net["site"]["id"], SUBNET)

    def own():
        return api.c.put(f"/api/appliances/{fw['id']}", json={
            "addresses": [{"network_id": dmz["id"], "ip": "198.51.100.25", "port_id": fw["port"]["id"]}]})

    def recorded(status=201, **who):
        return _record(api, "198.51.100.25", status, site_id=net["site"]["id"], **who)

    if own_first:
        assert own().status_code == 200
        recorded(409, interface_id=net["nic"]["id"])
        recorded(port_id=fw["port"]["id"])
    else:
        recorded(port_id=fw["port"]["id"])
        assert own().status_code == 200
    assert _used(api, dmz) == 1
    # nobody else's
    r = api.c.post("/api/vips", json={"hostname": "vip-x", "network_id": dmz["id"], "ip": "198.51.100.25"})
    assert r.status_code == 409, r.text


def test_export_and_import(api, net, fw):
    _record(api, "198.51.100.25", site_id=net["site"]["id"], port_id=fw["port"]["id"])
    _record(api, "198.51.100.26", uplink_id=_line(api, net)["id"], port_id=fw["port"]["id"])
    doc = api.c.get("/api/export").json()
    ports = {p["_ref"]: p["label"] for p in doc["appliance_ports"]}
    assert [ports[a["port_ref"]] for a in doc["public_addresses"]] == ["wan", "wan"]
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200 and r.json()["warnings"] == [], r.text
    assert api.c.get("/api/export").json()["public_addresses"] == doc["public_addresses"]
    assert all(a["port_id"] for a in _all(api))
    doc["public_addresses"][0]["port_ref"] = "p_nope"
    assert api.c.post("/api/import", json=doc).status_code == 422


# ---------------------------------------------------------------------
#  A line on a port that is not WAN yet
# ---------------------------------------------------------------------

def _port(api, appliance, **body):
    p = api._post(f"/api/appliances/{appliance['id']}/ports", body)
    return p, f"/api/appliances/{appliance['id']}/ports/{p['id']}/uplink"


def test_make_wan(api, net, fw):
    port, url = fw["port"], f"/api/appliances/{fw['id']}/ports/{fw['port']['id']}/uplink"

    def role():
        return next(p for p in api.c.get(f"/api/appliances/{fw['id']}/ports").json() if p["id"] == port["id"])["role"]

    assert _put(api, url, 422, kind="fiber")["code"] == "uplink_needs_wan"
    # all or nothing: a refused address leaves the port as it was
    _record(api, "198.51.100.25", site_id=net["other"]["id"])
    _line(api, net, public_addresses=["198.51.100.26"])
    before = role()
    _put(api, url, 409, kind="fiber", make_wan=True, public_addresses=["198.51.100.26"])
    assert role() == before != "wan"
    _put(api, url, kind="fiber", make_wan=True, public_addresses=["198.51.100.27"])
    assert role() == "wan"
    _put(api, url, kind="dsl", make_wan=True)  # it already is


def test_make_wan_follows_the_rules_of_a_port(api, net):
    sw = api.appliance(net["site"]["id"], "sw-core", ports=None)
    port, url = _port(api, sw, number=1)
    r = api.c.put(url, json={"kind": "fiber", "make_wan": True})
    assert 400 <= r.status_code < 500, r.text
    [now] = api.c.get(f"/api/appliances/{sw['id']}/ports").json()
    assert (now["role"], now["uplink"] if "uplink" in now else None) == (port["role"], None)


# ---------------------------------------------------------------------
#  Onto the line, and off it
# ---------------------------------------------------------------------

def test_a_site_address_moves_onto_the_line_with_its_holder(api, net, fw):
    _record(api, "198.51.100.25", site_id=net["site"]["id"], port_id=fw["port"]["id"], description="edge")
    line = _line(api, net, public_addresses=["198.51.100.25"])
    [a] = _all(api)
    assert (a["site_id"], a["uplink_id"], a["port_id"], a["description"]) == (
        None, line["id"], fw["port"]["id"], "edge")


@pytest.mark.parametrize("keep", [True, False])
def test_removing_a_ports_line(api, net, fw, keep):
    line = _line(api, net, public_addresses=["198.51.100.25", "198.51.100.32/29"])
    _record(api, "198.51.100.26", uplink_id=line["id"], port_id=fw["port"]["id"])
    url = f"/api/appliances/{net['gw']['id']}/ports/{net['ports'][0]['id']}/uplink"
    r = api.c.delete(url, params={"keep_addresses": True} if keep else {})
    assert r.status_code == 200, r.text
    site = net["site"]["id"]
    if not keep:
        assert _all(api) == []
        return
    for address in ("198.51.100.25", "198.51.100.26", "198.51.100.32/29"):
        assert _held(api, address) == (site, None, None, None, None)
    # and back, on the next line
    assert len(_line(api, net, 1, public_addresses=[a["address"] for a in _all(api)])["public_addresses"]) == 3


def test_kept_an_own_ip_stays_its_owners(api, net):
    dmz = api.network(net["site"]["id"], SUBNET)
    line = _line(api, net, public_addresses=["198.51.100.25"])
    vip = _vip(api, dmz, "vip-web", "198.51.100.26")
    _record(api, "198.51.100.26", uplink_id=line["id"], vip_id=vip["id"])
    url = f"/api/appliances/{net['gw']['id']}/ports/{net['ports'][0]['id']}/uplink"
    assert api.c.delete(url, params={"keep_addresses": True}).status_code == 200
    assert _held(api, "198.51.100.26") == (net["site"]["id"], None, None, vip["id"], None)
    r = api.c.post("/api/import", json=api.c.get("/api/export").json())
    assert r.status_code == 200, r.text

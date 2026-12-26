"""A router's Internet lines (#361): a cellular modem is a WAN port of media
LTE / 5G, and each WAN port can record the line it is on — kind, role,
carrier, public addresses, subscription — one per port."""

import pytest


@pytest.fixture
def gw(api):
    site = api.site("site-a")
    gw = api.appliance(site["id"], "gw-a", kind="router", ports=None)
    ports = {}
    for n, media in ((1, "RJ45"), (2, "LTE")):
        r = api.c.post(f"/api/appliances/{gw['id']}/ports", json={"number": n, "media": media, "role": "wan"})
        assert r.status_code == 201, r.text
        ports[n] = r.json()
    lan = api.c.post(f"/api/appliances/{gw['id']}/ports", json={"number": 3, "media": "RJ45"}).json()
    return {"site": site, "gw": gw, "fiber": ports[1], "lte": ports[2], "lan": lan}


def _uplink(api, gw, port, **body):
    return api.c.put(f"/api/appliances/{gw['gw']['id']}/ports/{port['id']}/uplink", json=body)


def test_a_cellular_port_is_a_wan_port_with_no_speed(api, gw):
    a = gw["gw"]["id"]
    # not on an access port, no line speed, no PoE
    assert api.c.post(f"/api/appliances/{a}/ports", json={"number": 9, "media": "5G"}).status_code == 422
    assert api.c.post(f"/api/appliances/{a}/ports", json={"number": 9, "media": "5G", "role": "wan", "speed": "1G"}).status_code == 422
    assert api.c.post(f"/api/appliances/{a}/ports", json={"number": 9, "media": "5G", "role": "wan", "poe": True}).status_code == 422
    assert api.c.post(f"/api/appliances/{a}/ports", json={"number": 9, "media": "5G", "role": "wan"}).status_code == 201
    # an existing port can't stop being WAN while cellular
    r = api.c.put(f"/api/appliances/{a}/ports/{gw['lte']['id']}", json={"role": "access"})
    assert r.status_code == 422 and r.json()["code"] == "port_cellular_wan_only"


def test_one_uplink_per_wan_port(api, gw):
    r = _uplink(api, gw, gw["fiber"], kind="fiber", carrier="ISP One", public_addresses=["203.0.113.8"],
                download_mbps=1000, upload_mbps=300)
    assert r.status_code == 200, r.text
    assert (r.json()["role"], r.json()["public_addresses"]) == ("primary", ["203.0.113.8"])
    r = _uplink(api, gw, gw["lte"], kind="cellular", role="failover", carrier="Mobile Co", public_addresses=["198.51.100.0/29"])
    assert r.status_code == 200, r.text
    # a PUT replaces the whole uplink
    r = _uplink(api, gw, gw["fiber"], kind="fiber", role="balanced")
    assert (r.json()["carrier"], r.json()["role"]) == (None, "balanced")
    # only on a WAN port; closed sets; an address is an IP or a subnet
    assert _uplink(api, gw, gw["lan"], kind="fiber").status_code == 422
    assert _uplink(api, gw, gw["fiber"], kind="carrier-pigeon").status_code == 422
    assert _uplink(api, gw, gw["fiber"], kind="fiber", role="main").status_code == 422
    assert _uplink(api, gw, gw["fiber"], kind="fiber", public_addresses=["not-an-ip"]).status_code == 422


def test_overviews_list_the_lines(api, gw):
    assert _uplink(api, gw, gw["fiber"], kind="fiber", public_addresses=["203.0.113.8"]).status_code == 200
    assert _uplink(api, gw, gw["lte"], kind="cellular", role="failover", public_addresses=["198.51.100.0/29"]).status_code == 200
    gw_row = next(a for a in api.c.get("/api/appliances/overview").json() if a["name"] == "gw-a")
    ports = {p["number"]: p for p in gw_row["ports"]}
    assert ports[1]["uplink"]["kind"] == "fiber" and ports[3]["uplink"] is None

    # the agent's address says which line is out, when it matches one
    assert api.c.put(f"/api/sites/{gw['site']['id']}/public-ip", json={"public_ip": "198.51.100.3"}).status_code == 204
    site = api.c.get(f"/api/sites/overview?site_id={gw['site']['id']}").json()[0]
    assert [(u["kind"], u["role"], u["reported"]) for u in site["uplinks"]] == [("fiber", "primary", False), ("cellular", "failover", True)]


def test_nothing_is_dropped_behind_the_user(api, gw):
    a = gw["gw"]["id"]
    assert _uplink(api, gw, gw["fiber"], kind="fiber").status_code == 200
    r = api.c.put(f"/api/appliances/{a}/ports/{gw['fiber']['id']}", json={"role": "uplink"})
    assert r.status_code == 409 and r.json()["code"] == "port_has_uplink"
    assert api.c.delete(f"/api/appliances/{a}/ports/{gw['fiber']['id']}/uplink").status_code == 200
    assert api.c.delete(f"/api/appliances/{a}/ports/{gw['fiber']['id']}/uplink").status_code == 404
    assert api.c.put(f"/api/appliances/{a}/ports/{gw['fiber']['id']}", json={"role": "uplink"}).status_code == 200
    # deleting the port takes its uplink
    assert _uplink(api, gw, gw["lte"], kind="cellular").status_code == 200
    assert api.c.delete(f"/api/appliances/{a}/ports/{gw['lte']['id']}").status_code == 200
    site = api.c.get(f"/api/sites/overview?site_id={gw['site']['id']}").json()[0]
    assert site["uplinks"] == []


def test_round_trip(api, gw, make_client):
    from tests.conftest import login, register

    assert _uplink(api, gw, gw["lte"], kind="cellular", role="failover", carrier="Mobile Co",
                   download_mbps=150, upload_mbps=50).status_code == 200
    doc = api.c.get("/api/export").json()
    assert [u["kind"] for u in doc["uplinks"]] == ["cellular"]
    other = make_client()
    register(other, "frank")
    login(other, "frank")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    site = other.get("/api/sites/overview").json()[0]
    assert [(u["kind"], u["carrier"], u["port_media"]) for u in site["uplinks"]] == [("cellular", "Mobile Co", "LTE")]

    bad = dict(doc)
    lan_ref = next(p["_ref"] for p in doc["appliance_ports"] if p["number"] == 3)
    bad["uplinks"] = [dict(doc["uplinks"][0], port_ref=lan_ref)]
    third = make_client()
    register(third, "grace")
    login(third, "grace")
    r = third.post("/api/import", json=bad)
    assert r.status_code == 422 and r.json()["code"] == "import_uplink_port_not_wan"


# ---- Leaving the line in the same save (#567) --------------------------

def _port(api, gw, port, **body):
    return api.c.put(f"/api/appliances/{gw['gw']['id']}/ports/{port['id']}", json=body)


def _line(api, gw, port):
    ports = api.c.get("/api/appliances/overview").json()
    row = next(a for a in ports if a["id"] == gw["gw"]["id"])
    return next(p for p in row["ports"] if p["id"] == port["id"])["uplink"]


def test_a_port_drops_its_line_with_the_role(api, gw):
    assert _uplink(api, gw, gw["fiber"], kind="fiber", carrier="ISP One").status_code == 200
    r = _port(api, gw, gw["fiber"], role="access")
    assert r.status_code == 409 and r.json()["code"] == "port_has_uplink"
    r = _port(api, gw, gw["fiber"], role="access", remove_uplink=True)
    assert r.status_code == 200 and r.json()["role"] == "access", r.text
    assert _line(api, gw, gw["fiber"]) is None
    # Nothing to remove is fine, and a WAN port may just forget its line.
    assert _port(api, gw, gw["fiber"], label="x", remove_uplink=True).status_code == 200
    assert _uplink(api, gw, gw["lte"], kind="cellular").status_code == 200
    assert _port(api, gw, gw["lte"], remove_uplink=True).json()["role"] == "wan"
    assert _line(api, gw, gw["lte"]) is None


def test_a_refused_save_keeps_the_line(api, gw):
    assert _uplink(api, gw, gw["fiber"], kind="fiber", carrier="ISP One").status_code == 200
    r = _port(api, gw, gw["fiber"], role="access", remove_uplink=True, printed_number=3)
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    assert _line(api, gw, gw["fiber"])["carrier"] == "ISP One"

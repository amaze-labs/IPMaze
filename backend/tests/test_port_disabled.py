"""A port turned off on the device (#707): recorded, never a reason to refuse
anything. A cable plugged into one is a real situation."""

import pytest


@pytest.fixture
def site(api):
    return api.site()["id"]


@pytest.fixture
def sw(api, site):
    return api.appliance(site, name="sw-core", ports=4)


def _ports(api, sw):
    return api.c.get(f"/api/appliances/{sw['id']}/ports").json()


def _put(api, sw, port, **fields):
    return api.c.put(f"/api/appliances/{sw['id']}/ports/{port['id']}", json=fields)


def _group(api, sw, ids, disabled):
    return api.c.put(f"/api/appliances/{sw['id']}/ports-disabled", json={"port_ids": ids, "disabled": disabled})


def _disabled(api, sw):
    return [p["disabled"] for p in _ports(api, sw)]


def _overview(api, sw):
    [a] = [a for a in api.c.get("/api/appliances/overview").json() if a["id"] == sw["id"]]
    return a


def _link(api, sw, port, peer):
    return api.c.post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", json={"peer_port_id": peer["id"]})


def test_a_port_is_enabled_until_somebody_says_otherwise(api, sw):
    assert _disabled(api, sw) == [False] * 4
    r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 9, "disabled": True})
    assert (r.status_code, r.json()["disabled"]) == (201, True)
    assert [p["disabled"] for p in _overview(api, sw)["ports"]] == [False] * 4 + [True]


def test_a_save_that_does_not_name_it_keeps_it(api, sw):
    port = _ports(api, sw)[0]
    assert _put(api, sw, port, disabled=True).json()["disabled"] is True
    assert _put(api, sw, port, label="spare", speed="1G").json()["disabled"] is True
    assert _put(api, sw, port, disabled=None).status_code == 422
    assert _put(api, sw, port, disabled=False).json()["disabled"] is False


def test_it_blocks_no_cable_and_drops_none(api, site, sw):
    """Nothing stops anybody from plugging one in, so nothing does here."""
    other = api.appliance(site, name="sw-desk", ports=2)
    mine, theirs = _ports(api, sw), _ports(api, other)
    assert _put(api, sw, mine[0], disabled=True).status_code == 200
    assert _link(api, sw, mine[0], theirs[0]).status_code == 201
    assert _link(api, sw, mine[1], theirs[1]).status_code == 201
    assert _put(api, sw, mine[1], disabled=True).status_code == 200
    ports = _overview(api, sw)["ports"]
    assert [(p["disabled"], bool(p["peer"])) for p in ports[:3]] == [(True, True), (True, True), (False, False)]


def test_it_leaves_poe_and_vlans_as_recorded(api, sw):
    port = _ports(api, sw)[0]
    _put(api, sw, port, media="RJ45", poe_standard="at", untagged_vlan=10, tagged_vlans="20-30")
    after = _put(api, sw, port, disabled=True).json()
    assert (after["poe"], after["poe_standard"], after["untagged_vlan"], after["tagged_vlans"]) == (True, "at", 10, "20-30")


def test_a_group_all_or_none(api, site, sw):
    ids = [p["id"] for p in _ports(api, sw)]
    r = _group(api, sw, ids[1:3], True)
    assert r.status_code == 200, r.text
    assert [p["disabled"] for p in r.json()["ports"]] == [False, True, True, False]
    assert _group(api, sw, ids[2:], False).status_code == 200
    assert _disabled(api, sw) == [False, True, False, False]

    stranger = _ports(api, api.appliance(site, name="sw-desk", ports=1))[0]["id"]
    r = _group(api, sw, [ids[0], stranger], True)
    assert (r.status_code, r.json()["code"]) == (404, "port_not_found")
    assert _disabled(api, sw) == [False, True, False, False]
    assert _group(api, sw, [], True).status_code == 422


def test_an_access_points_uplink_can_be_disabled(api, site):
    ap = api.appliance(site, name="ap-hall", kind="ap")
    [uplink] = [p for p in _ports(api, ap) if p["number"] == 0]
    assert _put(api, ap, uplink, disabled=True).json()["disabled"] is True


def test_it_goes_through_an_export(api, sw):
    port = _ports(api, sw)[2]
    _put(api, sw, port, disabled=True)
    doc = api.c.get("/api/export").json()
    assert [p["disabled"] for p in doc["appliance_ports"]] == [False, False, True, False]
    assert api.c.post("/api/import", json=doc).status_code == 200
    again = api.c.get("/api/export").json()
    assert [p["disabled"] for p in again["appliance_ports"]] == [False, False, True, False]

    # A document from before it: none is.
    for p in doc["appliance_ports"]:
        del p["disabled"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert not any(p["disabled"] for p in api.c.get("/api/export").json()["appliance_ports"])

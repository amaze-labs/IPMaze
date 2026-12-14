"""The layout editor removes a single port, leaving its place empty (#511),
reorders ports by renumbering them (#512), and records USB ports (#513)."""

from tests.test_panel_sync import _cabled_and_bonded_switch, _numbers, _panel, _port, _ports


def _block(first, last, holes=(), **kw):
    return {"first": first, "last": last, "holes": list(holes), **kw}


def _save(api, appliance_id, blocks, moves=None, defaults=None):
    body = {"panel_layout": {"blocks": blocks}}
    if moves is not None:
        body["port_numbers"] = [{"port_id": pid, "number": n} for pid, n in moves]
    if defaults is not None:
        body["port_defaults"] = defaults
    return api.c.put(f"/api/appliances/{appliance_id}/panel", json=body)


# ---- holes (#511) ----------------------------------------------------------


def test_a_hole_removes_that_port_and_keeps_the_others(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=6)
    ids = {p["number"]: p["id"] for p in _ports(api, sw["id"])}
    r = _save(api, sw["id"], [_block(1, 6, holes=[5, 5])])
    assert r.status_code == 200, r.text
    # Stored sorted, once.
    assert r.json()["panel_layout"]["blocks"][0]["holes"] == [5]
    assert _numbers(api, sw["id"]) == [1, 2, 3, 4, 6]
    assert {p["number"]: p["id"] for p in _ports(api, sw["id"])} == {n: ids[n] for n in (1, 2, 3, 4, 6)}
    # Saved again, the hole creates nothing; restored, the port comes back.
    assert _save(api, sw["id"], [_block(1, 6, holes=[5])]).status_code == 200
    assert _numbers(api, sw["id"]) == [1, 2, 3, 4, 6]
    assert _save(api, sw["id"], [_block(1, 6)], defaults={"media": "SFP+"}).status_code == 200
    assert _port(api, sw["id"], 5)["media"] == "SFP+"


def test_a_layout_without_holes_still_reads(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    r = _panel(api, sw["id"], {"blocks": [{"first": 1, "last": 4}]})
    assert r.status_code == 200, r.text
    assert r.json()["panel_layout"]["blocks"][0]["holes"] == []


def test_bad_holes_are_a_422(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    r = _save(api, sw["id"], [_block(1, 4, holes=[7])])
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "panel_hole_outside_block", r.text
    r = _save(api, sw["id"], [_block(1, 2, holes=[1, 2]), _block(3, 4)])
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "panel_block_all_holes", r.text
    assert _numbers(api, sw["id"]) == [1, 2, 3, 4]


def test_a_connected_port_cant_be_a_hole(api):
    site = api.site()
    # 3 + 4 in a bond, 5 cabled to a host, 6 cabled to an appliance.
    sw, p, *_ = _cabled_and_bonded_switch(api, site, "sw")
    for n in (3, 5, 6):
        r = _save(api, sw["id"], [_block(1, 6, holes=[n])])
        assert r.status_code == 409, r.text
        assert r.json()["code"] == "panel_hole_port_connected"
        assert r.json()["params"] == {"number": n}
    assert _numbers(api, sw["id"]) == [1, 2, 3, 4, 5, 6]
    # A free port can go.
    assert _save(api, sw["id"], [_block(1, 6, holes=[2])]).status_code == 200


def test_a_port_with_an_internet_uplink_cant_be_a_hole(api):
    site = api.site()
    gw = api.appliance(site["id"], "gw", kind="router", ports=3)
    wan = _port(api, gw["id"], 1)
    assert api.c.put(f"/api/appliances/{gw['id']}/ports/{wan['id']}", json={"role": "wan"}).status_code == 200
    r = api.c.put(f"/api/appliances/{gw['id']}/ports/{wan['id']}/uplink", json={"kind": "fiber"})
    assert r.status_code == 200, r.text
    r = _save(api, gw["id"], [_block(1, 3, holes=[1])])
    assert r.status_code == 409 and r.json()["code"] == "panel_hole_port_connected", r.text


# ---- moves (#512) ----------------------------------------------------------


def test_a_drag_renumbers_and_everything_follows_the_port(api):
    site = api.site()
    sw, p, eth1, bond, peer = _cabled_and_bonded_switch(api, site, "sw")
    # Port 5 (cabled to host-sw · eth1) dragged to the front: 1..4 shift right.
    moves = [(p[5]["id"], 1), (p[1]["id"], 2), (p[2]["id"], 3), (p[3]["id"], 4), (p[4]["id"], 5)]
    r = _save(api, sw["id"], [_block(1, 6)], moves=moves)
    assert r.status_code == 200, r.text
    by_number = {x["number"]: x["id"] for x in _ports(api, sw["id"])}
    assert by_number == {1: p[5]["id"], 2: p[1]["id"], 3: p[2]["id"], 4: p[3]["id"], 5: p[4]["id"], 6: p[6]["id"]}
    links = api.c.get("/api/appliance-links").json()
    assert any(l["port_id"] == p[5]["id"] and l["peer_interface_id"] == eth1["id"] for l in links)
    assert sorted(api.c.get(f"/api/bonds/{bond['id']}").json()["member_ids"]) == sorted([p[3]["id"], p[4]["id"]])


def test_moves_with_a_hole_and_a_new_port_in_one_save(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    p = {n: _port(api, sw["id"], n)["id"] for n in range(1, 5)}
    # 2 (free) becomes a hole, 4 goes to the front, the others shift past the
    # hole, which stays put; 5 is new.
    r = _save(api, sw["id"], [_block(1, 5, holes=[2])], moves=[(p[4], 1), (p[1], 3), (p[3], 4)])
    assert r.status_code == 200, r.text
    by_number = {x["number"]: x["id"] for x in _ports(api, sw["id"])}
    assert by_number[1] == p[4] and by_number[3] == p[1] and by_number[4] == p[3]
    assert sorted(by_number) == [1, 3, 4, 5]
    assert p[2] not in by_number.values()


def test_a_port_moved_onto_a_hole_goes_with_it_unless_connected(api):
    site = api.site()
    sw, p, *_ = _cabled_and_bonded_switch(api, site, "sw")
    # 2 dragged to 1 and removed there; 1 shifts to 2.
    r = _save(api, sw["id"], [_block(1, 6, holes=[1])], moves=[(p[2]["id"], 1), (p[1]["id"], 2)])
    assert r.status_code == 200, r.text
    assert {x["number"]: x["id"] for x in _ports(api, sw["id"])}[2] == p[1]["id"]
    assert p[2]["id"] not in {x["id"] for x in _ports(api, sw["id"])}
    # The cabled 5 moved onto a hole: refused.
    r = _save(api, sw["id"], [_block(1, 6, holes=[1, 3])], moves=[(p[5]["id"], 3), (p[3]["id"], 5)])
    assert r.status_code == 409 and r.json()["code"] == "panel_hole_port_connected", r.text


def test_bad_moves_are_refused_and_nothing_changes(api, make_client):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    other = api.appliance(site["id"], "other", ports=1)
    p = {n: _port(api, sw["id"], n)["id"] for n in range(1, 5)}
    before = _ports(api, sw["id"])
    # Two ports on one number.
    r = _save(api, sw["id"], [_block(1, 4)], moves=[(p[1], 2)])
    assert r.status_code == 422 and r.json()["code"] == "panel_port_numbers_collide", r.text
    # One port given twice.
    r = _save(api, sw["id"], [_block(1, 4)], moves=[(p[1], 2), (p[1], 3)])
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "panel_port_moved_twice", r.text
    # Out of every block.
    r = _save(api, sw["id"], [_block(1, 4)], moves=[(p[3], 9), (p[4], 3)])
    assert r.status_code == 422 and r.json()["code"] == "panel_port_move_outside_layout", r.text
    # Another appliance's port.
    other_port = _ports(api, other["id"])[0]["id"]
    r = _save(api, sw["id"], [_block(1, 4)], moves=[(other_port, 1)])
    assert r.status_code == 404, r.text
    assert _ports(api, sw["id"]) == before


def test_an_access_points_uplink_never_moves(api):
    site = api.site()
    ap = api.appliance(site["id"], "ap", kind="ap", ports=None)
    assert _save(api, ap["id"], [_block(1, 2, rows=1)]).status_code == 200
    up = _port(api, ap["id"], 0)["id"]
    one = _port(api, ap["id"], 1)["id"]
    r = _save(api, ap["id"], [_block(0, 2, rows=1)], moves=[(up, 1), (one, 0)])
    assert r.status_code == 422 and r.json()["code"] == "ap_uplink_fixed", r.text
    r = _save(api, ap["id"], [_block(1, 2, rows=1)], moves=[(one, 0)])
    assert r.status_code == 422 and r.json()["code"] == "ap_uplink_fixed", r.text


# ---- USB (#513) ------------------------------------------------------------


def test_usb_has_no_speed_no_poe_and_any_role(api):
    site = api.site()
    gw = api.appliance(site["id"], "gw", kind="router", ports=None)
    url = f"/api/appliances/{gw['id']}/ports"
    r = api.c.post(url, json={"number": 1, "media": "USB", "label": "console"})
    assert r.status_code == 201, r.text
    assert (r.json()["media"], r.json()["speed"], r.json()["role"]) == ("USB", None, "access")
    assert api.c.post(url, json={"number": 2, "media": "USB", "role": "mgmt"}).status_code == 201
    assert api.c.post(url, json={"number": 3, "media": "USB", "speed": "1G"}).status_code == 422
    assert api.c.post(url, json={"number": 3, "media": "USB", "poe": True}).status_code == 422
    # The panel save creates USB ports too.
    sw = api.appliance(site["id"], "sw", ports=None)
    r = _save(api, sw["id"], [_block(1, 2)], defaults={"media": "USB"})
    assert r.status_code == 200, r.text
    assert {x["media"] for x in _ports(api, sw["id"])} == {"USB"}

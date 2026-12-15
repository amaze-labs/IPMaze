"""The panel save sets printed numbers (#519): `printed_numbers` names each
port by its FINAL place, after the moves and the creates, so it reaches the
ports the save creates too."""

from tests.test_panel_sync import _port, _ports


def _block(first, last, holes=(), **kw):
    return {"first": first, "last": last, "holes": list(holes), **kw}


def _save(api, appliance_id, blocks, moves=None, printed=None):
    body = {"panel_layout": {"blocks": blocks}}
    if moves is not None:
        body["port_numbers"] = [{"port_id": pid, "number": n} for pid, n in moves]
    if printed is not None:
        body["printed_numbers"] = [{"number": n, "printed_number": v} for n, v in printed]
    return api.c.put(f"/api/appliances/{appliance_id}/panel", json=body)


def _printed(api, appliance_id):
    return {p["number"]: p["printed_number"] for p in _ports(api, appliance_id)}


def test_printed_numbers_apply_after_moves_and_creates(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=4)
    p = {n: _port(api, sw["id"], n)["id"] for n in range(1, 5)}
    # Port 1 goes to the end of a block that grows to 5; the others shift left.
    moves = [(p[1], 4), (p[2], 1), (p[3], 2), (p[4], 3)]
    r = _save(api, sw["id"], [_block(1, 5)], moves=moves, printed=[(4, 50), (1, None), (5, 6)])
    assert r.status_code == 200, r.text
    by_id = {x["id"]: x["printed_number"] for x in _ports(api, sw["id"])}
    assert by_id[p[1]] == 50
    assert by_id[p[2]] is None
    assert _port(api, sw["id"], 5)["printed_number"] == 6


def test_unlisted_ports_keep_their_printed_number(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=4)
    p = {n: _port(api, sw["id"], n)["id"] for n in range(1, 5)}
    r = _save(api, sw["id"], [_block(1, 4)], moves=[(p[1], 2), (p[2], 1)])
    assert r.status_code == 200, r.text
    # Places swapped, printed numbers travelled with the ports.
    by_id = {x["id"]: (x["number"], x["printed_number"]) for x in _ports(api, sw["id"])}
    assert by_id[p[1]] == (2, 1) and by_id[p[2]] == (1, 2)


def test_a_created_port_unlisted_takes_its_place_when_free(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=2)
    assert _save(api, sw["id"], [_block(1, 3)]).status_code == 200
    assert _printed(api, sw["id"]) == {1: 1, 2: 2, 3: 3}
    # Port 1 prints 4: the port this save creates at place 4 gets none.
    r = _save(api, sw["id"], [_block(1, 4)], printed=[(1, 4)])
    assert r.status_code == 200, r.text
    assert _printed(api, sw["id"]) == {1: 4, 2: 2, 3: 3, 4: None}


def test_printed_numbers_shift_through_each_other(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    r = _save(api, sw["id"], [_block(1, 3)], printed=[(1, 2), (2, 3), (3, 1)])
    assert r.status_code == 200, r.text
    assert _printed(api, sw["id"]) == {1: 2, 2: 3, 3: 1}


def test_a_duplicate_printed_number_is_refused(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    r = _save(api, sw["id"], [_block(1, 3)], printed=[(1, 7), (2, 7)])
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    # Against an unlisted port too.
    r = _save(api, sw["id"], [_block(1, 3)], printed=[(1, 3)])
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    assert _printed(api, sw["id"]) == {1: 1, 2: 2, 3: 3}


def test_a_place_listed_twice_is_422(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=2)
    r = _save(api, sw["id"], [_block(1, 2)], printed=[(1, 5), (1, 6)])
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "panel_printed_place_twice", r.text


def test_a_listed_place_with_no_port_is_422(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    r = _save(api, sw["id"], [_block(1, 3, holes=[2])], printed=[(2, 9)])
    assert r.status_code == 422 and r.json()["code"] == "panel_printed_place_empty", r.text
    assert sorted(_printed(api, sw["id"])) == [1, 2, 3]


def test_an_ap_uplink_cant_be_listed(api):
    site = api.site()
    ap = api.appliance(site["id"], "ap-hall", kind="ap", ports=2)
    r = _save(api, ap["id"], [_block(1, 2, rows=1)], printed=[(0, 3)])
    assert r.status_code == 422 and r.json()["code"] == "ap_uplink_fixed", r.text


def test_untouched_ports_keep_their_place_and_number(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    before = [(x["id"], x["number"], x["printed_number"]) for x in _ports(api, sw["id"])]
    r = _save(api, sw["id"], [_block(1, 3)], printed=[(1, 1), (2, 2), (3, 3)])
    assert r.status_code == 200, r.text
    assert [(x["id"], x["number"], x["printed_number"]) for x in _ports(api, sw["id"])] == before


def test_a_number_freed_by_a_hole_is_taken_in_the_same_save(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    r = _save(api, sw["id"], [_block(1, 3, holes=[2])], printed=[(1, 2)])
    assert r.status_code == 200, r.text
    assert _printed(api, sw["id"]) == {1: 2, 3: 3}


def test_a_number_freed_by_a_port_off_the_layout_is_taken_in_the_same_save(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    r = _save(api, sw["id"], [_block(1, 2)], printed=[(1, 3)])
    assert r.status_code == 200, r.text
    assert _printed(api, sw["id"]) == {1: 3, 2: 2}

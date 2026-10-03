"""PUT /api/appliances/{id}/panel (#177): the front-panel layout is where an
appliance's ports come from. One save stores the layout AND makes the ports
match it, in one transaction — numbers inside a block with no port yet are
created with the chosen defaults, ports outside every block are deleted the
way the port DELETE deletes them (cable and bond membership included)."""

from tests.conftest import login, register


def _blocks(*spans, **kw):
    return {"blocks": [{"first": f, "last": l, **kw} for f, l in spans]}


def _panel(api, appliance_id, layout, defaults=None, ranges=None):
    body = {"panel_layout": layout}
    if defaults is not None:
        body["port_defaults"] = defaults
    if ranges is not None:
        body["range_defaults"] = ranges
    return api.c.put(f"/api/appliances/{appliance_id}/panel", json=body)


def _ports(api, appliance_id):
    r = api.c.get(f"/api/appliances/{appliance_id}")
    assert r.status_code == 200, r.text
    return sorted(r.json()["ports"], key=lambda p: p["number"])


def _numbers(api, appliance_id):
    return [p["number"] for p in _ports(api, appliance_id)]


def _port(api, appliance_id, number):
    return next(p for p in _ports(api, appliance_id) if p["number"] == number)


def test_an_empty_appliance_gets_its_ports_from_the_layout(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=None)
    assert _ports(api, sw["id"]) == []

    defaults = {"speed": "1G", "media": "RJ45", "poe": True}
    r = _panel(api, sw["id"], _blocks((1, 8), (9, 10), rows=1), defaults)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [b["first"] for b in body["panel_layout"]["blocks"]] == [1, 9]
    assert sorted(p["number"] for p in body["ports"]) == list(range(1, 11))
    for p in _ports(api, sw["id"]):
        assert (p["speed"], p["media"], p["poe"], p["role"]) == ("1G", "RJ45", True, "access")


def test_extending_a_block_only_adds_the_new_numbers(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    # An existing port keeps everything it had.
    p2 = _port(api, sw["id"], 2)
    r = api.c.put(f"/api/appliances/{sw['id']}/ports/{p2['id']}", json={"label": "uplink", "speed": "10G"})
    assert r.status_code == 200, r.text

    r = _panel(api, sw["id"], _blocks((1, 6)), {"media": "SFP+"})
    assert r.status_code == 200, r.text
    ports = _ports(api, sw["id"])
    assert [p["number"] for p in ports] == [1, 2, 3, 4, 5, 6]
    kept = _port(api, sw["id"], 2)
    assert (kept["id"], kept["label"], kept["speed"]) == (p2["id"], "uplink", "10G")
    assert [p["media"] for p in ports[:4]] == [None] * 4
    assert [p["media"] for p in ports[4:]] == ["SFP+", "SFP+"]
    # No defaults: the column defaults.
    r = _panel(api, sw["id"], _blocks((1, 7)))
    assert r.status_code == 200, r.text
    p7 = _port(api, sw["id"], 7)
    assert (p7["speed"], p7["media"], p7["poe"], p7["role"]) == (None, None, False, "access")


def test_each_range_gives_the_ports_it_creates_their_own_defaults(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=None)
    copper = {"speed": "1G", "media": "RJ45", "poe": True}
    cages = {"speed": "10G", "media": "SFP+", "poe": False}
    r = _panel(
        api, sw["id"], _blocks((1, 24), (25, 28), (29, 29), rows=1),
        defaults={"speed": "100M"},
        ranges=[{"first": 25, "last": 28, **cages}, {"first": 1, "last": 24, **copper}],
    )
    assert r.status_code == 200, r.text
    ports = _ports(api, sw["id"])
    assert [p["number"] for p in ports] == list(range(1, 30))
    for p in ports[:24]:
        assert (p["speed"], p["media"], p["poe"]) == ("1G", "RJ45", True)
    for p in ports[24:28]:
        assert (p["speed"], p["media"], p["poe"]) == ("10G", "SFP+", False)
    # In no range: `port_defaults`.
    assert (ports[28]["speed"], ports[28]["media"], ports[28]["poe"]) == ("100M", None, False)
    # Ranges are not part of the drawing.
    assert "range_defaults" not in str(r.json()["panel_layout"])

    # A range only reaches the ports the save CREATES: 1..24 keep what they are.
    r = _panel(
        api, sw["id"], _blocks((1, 32), rows=2),
        ranges=[{"first": 1, "last": 32, **cages}],
    )
    assert r.status_code == 200, r.text
    ports = _ports(api, sw["id"])
    assert {p["media"] for p in ports[:24]} == {"RJ45"}
    assert ports[28]["media"] is None
    assert [p["media"] for p in ports[29:]] == ["SFP+"] * 3


def test_bad_default_ranges_are_refused_before_any_write(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    before = _ports(api, sw["id"])
    layout = _blocks((1, 8))
    for ranges in (
        [{"first": 1, "last": 6}, {"first": 6, "last": 8}],  # overlap
        [{"first": 8, "last": 5}],  # backwards
        [{"first": 5, "last": 8, "media": "coax"}],  # not a medium
    ):
        r = _panel(api, sw["id"], layout, ranges=ranges)
        assert r.status_code == 422, (ranges, r.text)
    assert _ports(api, sw["id"]) == before


def _cabled_and_bonded_switch(api, site, name):
    """Ports 1..6: ports 3+4 in a bond, port 5 cabled to a host interface,
    port 6 cabled to another appliance's port."""
    sw = api.appliance(site["id"], name, ports=6)
    host = api.host(f"host-{name}")
    eth1 = api.interface(host["id"], "eth1")
    p = {n: _port(api, sw["id"], n) for n in range(1, 7)}
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{p[5]['id']}/link", json={"peer_interface_id": eth1["id"]})
    assert r.status_code == 201, r.text
    bond = api.bond(name="lag1", appliance_id=sw["id"], member_ids=[p[3]["id"], p[4]["id"]])
    peer = api.appliance(site["id"], f"{name}-peer", ports=1)
    peer_port = _ports(api, peer["id"])[0]
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{p[6]['id']}/link", json={"peer_port_id": peer_port["id"]})
    assert r.status_code == 201, r.text
    return sw, p, eth1, bond, peer


def _state(api, sw, bond, eth1, peer):
    """Everything a port delete can touch, by port NUMBER (ids differ)."""
    by_id = {p["id"]: p["number"] for p in _ports(api, sw["id"])}
    b = api.c.get(f"/api/bonds/{bond['id']}").json()
    links = api.c.get("/api/appliance-links").json()
    mine = [l for l in links if l["port_id"] in by_id or l["peer_port_id"] in by_id]
    iface = api.c.get(f"/api/interfaces/{eth1['id']}")
    return {
        "numbers": sorted(by_id.values()),
        "bond_members": [by_id[m] for m in b["member_ids"]],
        "links": sorted(by_id[l["port_id"]] for l in mine),
        "interface_kept": iface.status_code == 200,
        "peer_ports": len(_ports(api, peer["id"])),
    }


def test_ports_outside_every_block_go_exactly_as_a_port_delete(api):
    site = api.site()
    # One switch loses ports 4 and 5 through the panel, its twin through the
    # port DELETE: they must end up the same.
    a, _, eth_a, bond_a, peer_a = _cabled_and_bonded_switch(api, site, "a")
    b, pb, eth_b, bond_b, peer_b = _cabled_and_bonded_switch(api, site, "b")

    r = _panel(api, a["id"], _blocks((1, 3), (6, 6)))
    assert r.status_code == 200, r.text
    for n in (4, 5):
        assert api.c.delete(f"/api/appliances/{b['id']}/ports/{pb[n]['id']}").status_code == 200

    sa = _state(api, a, bond_a, eth_a, peer_a)
    sb = _state(api, b, bond_b, eth_b, peer_b)
    assert sa == sb
    assert sa == {
        "numbers": [1, 2, 3, 6],
        "bond_members": [3],  # port 4 left the bond with its row
        "links": [6],  # port 5's cable to host-a · eth1 is gone
        "interface_kept": True,  # the host end stays
        "peer_ports": 1,
    }
    # Nothing on the switch points at a host any more.
    ov = api.c.get("/api/appliances/overview", params={"appliance_id": a["id"]}).json()[0]
    assert [p["peer"]["kind"] for p in ov["ports"] if p["peer"]] == ["appliance"]


def test_a_failed_save_applies_nothing(api):
    site = api.site()
    sw, _, eth1, bond, peer = _cabled_and_bonded_switch(api, site, "sw")
    assert _panel(api, sw["id"], _blocks((1, 12), rows=2)).status_code == 200

    def snapshot():
        return api.c.get(f"/api/appliances/{sw['id']}").json(), _state(api, sw, bond, eth1, peer)

    before = snapshot()
    # Would delete 4..12 and create past the ceiling: refused, nothing done.
    r = _panel(api, sw["id"], _blocks((1, 3), (2000, 3500)))
    assert r.status_code == 422, r.text
    # Overlapping ranges: the same 422 as the plain layout update.
    r = _panel(api, sw["id"], _blocks((1, 2), (2, 4)))
    assert r.status_code == 422, r.text
    # align on a two-row block.
    r = _panel(api, sw["id"], {"blocks": [{"first": 1, "last": 3, "rows": 2, "align": "middle"}]})
    assert r.status_code == 422, r.text
    # A bad default.
    r = _panel(api, sw["id"], _blocks((1, 3)), {"media": "coax"})
    assert r.status_code == 422, r.text
    assert snapshot() == before


def test_null_is_the_default_drawing_and_touches_no_port(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    assert _panel(api, sw["id"], _blocks((1, 2))).status_code == 200
    assert _numbers(api, sw["id"]) == [1, 2]
    r = _panel(api, sw["id"], None)
    assert r.status_code == 200, r.text
    assert r.json()["panel_layout"] is None
    assert _numbers(api, sw["id"]) == [1, 2]
    # The field is required: an empty body is not a reset.
    assert api.c.put(f"/api/appliances/{sw['id']}/panel", json={}).status_code == 422


def test_an_access_points_uplink_is_never_touched(api):
    site = api.site()
    ap = api.appliance(site["id"], "ap", kind="ap", ports=None)
    uplink = _ports(api, ap["id"])[0]
    # Client ports 1..4 from a block that leaves the uplink out.
    r = _panel(api, ap["id"], _blocks((1, 4), rows=1))
    assert r.status_code == 200, r.text
    assert _numbers(api, ap["id"]) == [0, 1, 2, 3, 4]
    assert _port(api, ap["id"], 0)["id"] == uplink["id"]
    # A block over 0 creates nothing there; shrinking keeps the uplink.
    r = _panel(api, ap["id"], _blocks((0, 1), rows=1))
    assert r.status_code == 200, r.text
    assert _numbers(api, ap["id"]) == [0, 1]
    assert _port(api, ap["id"], 0)["role"] == "uplink"


def test_the_plain_update_still_only_draws(api):
    """PUT /api/appliances/{id} with a layout keeps its meaning for API
    clients: it never creates or deletes a port."""
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    r = api.c.put(f"/api/appliances/{sw['id']}", json={"panel_layout": _blocks((1, 2), (3, 8))})
    assert r.status_code == 200, r.text
    assert _numbers(api, sw["id"]) == [1, 2, 3, 4]


def test_someone_elses_appliance_is_a_404(api, make_client):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=4)
    other = make_client()
    register(other, "bob")
    login(other, "bob")
    r = other.put(f"/api/appliances/{sw['id']}/panel", json={"panel_layout": _blocks((1, 1))})
    assert r.status_code == 404, r.text
    assert _numbers(api, sw["id"]) == [1, 2, 3, 4]


def test_the_save_is_an_action_not_a_create(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=None)
    r = _panel(api, sw["id"], _blocks((1, 4)))
    assert r.status_code == 200, r.text
    doc = api.c.get("/openapi.json").json()
    op = doc["paths"]["/api/appliances/{appliance_id}/panel"]["put"]
    assert "200" in op["responses"] and "201" not in op["responses"]

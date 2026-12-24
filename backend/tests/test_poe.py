"""PoE standards (#583): what a port supplies (`poe` + `poe_standard`), what
an access point, a switch's or a router's port (#634) or a physical host's
interface needs (`poe_needed`), and how the two meet over a cable (`poe_out` / `poe_in`, derived, never stored)."""

import pytest

from routers._poe import poe_state


@pytest.fixture
def site(api):
    return api.site()["id"]


@pytest.fixture
def sw(api, site):
    return api.appliance(site, name="sw1", ports=None)


def _port(api, appliance, number=1, **fields):
    r = api.c.post(f"/api/appliances/{appliance['id']}/ports", json={"number": number, **fields})
    assert r.status_code == 201, r.text
    return r.json()


def _put_port(api, appliance, port, **fields):
    return api.c.put(f"/api/appliances/{appliance['id']}/ports/{port['id']}", json=fields)


def _host(api, hostname, kind="physical", **iface):
    host = api.c.post("/api/hosts", json={"hostname": hostname, "kind": kind}).json()
    r = api.c.post("/api/interfaces", json={"host_id": host["id"], "name": "eth0", **iface})
    return host, r


def _cable(api, appliance, port, **peer):
    r = api.c.post(f"/api/appliances/{appliance['id']}/ports/{port['id']}/link", json=peer)
    assert r.status_code == 201, r.text


def _overview(api, appliance_id):
    return api.c.get("/api/appliances/overview", params={"appliance_id": appliance_id}).json()[0]


@pytest.mark.parametrize(
    "needed, poe, standard, state",
    [
        (None, True, "at", None),
        ("af", False, None, "none"),
        ("af", True, "af", "powered"),
        ("af", True, "bt4", "powered"),
        ("at", True, "af", "short"),
        ("bt4", True, "bt3", "short"),
        # Nothing to compare: never called short.
        ("bt4", True, None, "powered"),
        ("unknown", True, "af", "powered"),
        ("passive", True, "af", "powered"),
        ("at", True, "passive", "powered"),
    ],
)
def test_the_state_of_a_device_on_a_port(needed, poe, standard, state):
    assert poe_state(needed, poe, standard) == state


# ---- the port ---------------------------------------------------------


def test_a_standard_turns_poe_on(api, sw):
    port = _port(api, sw, media="RJ45", poe_standard="at")
    assert (port["poe"], port["poe_standard"]) == (True, "at")


def test_a_caller_that_only_knows_poe_still_works(api, sw):
    port = _port(api, sw, media="RJ45", poe=True)
    assert (port["poe"], port["poe_standard"]) == (True, None)
    _put_port(api, sw, port, poe_standard="bt3")
    # Saying `poe: true` again keeps the standard; `false` clears it.
    assert _put_port(api, sw, port, poe=True).json()["poe_standard"] == "bt3"
    r = _put_port(api, sw, port, poe=False).json()
    assert (r["poe"], r["poe_standard"]) == (False, None)


def test_a_standard_can_go_back_to_not_recorded(api, sw):
    port = _port(api, sw, poe_standard="af")
    r = _put_port(api, sw, port, poe_standard=None).json()
    assert (r["poe"], r["poe_standard"]) == (True, None)


def test_a_standard_without_poe_is_refused(api, sw):
    url = f"/api/appliances/{sw['id']}/ports"
    r = api.c.post(url, json={"number": 1, "poe": False, "poe_standard": "af"})
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "port_poe_standard_off"
    port = _port(api, sw)
    r = _put_port(api, sw, port, poe=False, poe_standard="af")
    assert r.status_code == 422 and r.json()["code"] == "port_poe_standard_off"


def test_a_standard_is_copper_only_and_a_known_one(api, sw):
    cage = _port(api, sw, media="SFP+")
    assert _put_port(api, sw, cage, poe_standard="at").status_code == 422
    assert _put_port(api, sw, cage, poe_standard="poe+").status_code == 422
    assert api.c.post(
        f"/api/appliances/{sw['id']}/ports", json={"number": 2, "media": "SFP", "poe_standard": "af"}
    ).status_code == 422


def test_the_panel_save_gives_a_block_its_standard(api, sw):
    r = api.c.put(f"/api/appliances/{sw['id']}/panel", json={
        "panel_layout": {"blocks": [{"first": 1, "last": 2}, {"first": 3, "last": 4}]},
        "range_defaults": [
            {"first": 1, "last": 2, "media": "RJ45", "poe_standard": "at"},
            {"first": 3, "last": 4, "media": "RJ45", "poe": True},
        ],
    })
    assert r.status_code == 200, r.text
    assert [(p["poe"], p["poe_standard"]) for p in r.json()["ports"]] == [(True, "at")] * 2 + [(True, None)] * 2


def test_a_group_of_ports_is_set_together_or_not_at_all(api, site, sw):
    ports = [_port(api, sw, n, media="RJ45") for n in (1, 2, 3)]
    url = f"/api/appliances/{sw['id']}/ports-poe"
    ids = [p["id"] for p in ports]

    r = api.c.put(url, json={"port_ids": ids[:2], "poe": True, "poe_standard": "bt4"})
    assert r.status_code == 200, r.text
    assert [p["poe_standard"] for p in r.json()["ports"]] == ["bt4", "bt4", None]

    cage = _port(api, sw, 4, media="SFP+")
    r = api.c.put(url, json={"port_ids": [ids[2], cage["id"]], "poe": True, "poe_standard": "af"})
    assert r.status_code == 422, r.text
    elsewhere = _port(api, api.appliance(site, name="sw2", ports=None))
    r = api.c.put(url, json={"port_ids": [ids[2], elsewhere["id"]], "poe": True})
    assert r.status_code == 404, r.text
    assert api.c.put(url, json={"port_ids": ids, "poe": False, "poe_standard": "af"}).status_code == 422
    assert api.c.put(url, json={"port_ids": [], "poe": True}).status_code == 422
    assert [p["poe"] for p in _overview(api, sw["id"])["ports"]] == [True, True, False, False]

    r = api.c.put(url, json={"port_ids": ids, "poe": False})
    assert {(p["poe"], p["poe_standard"]) for p in r.json()["ports"]} == {(False, None)}


# ---- the device -------------------------------------------------------


def test_only_an_access_point_records_what_it_needs(api, site, sw):
    ap = api.c.post("/api/appliances", json={"kind": "ap", "name": "ap1", "site_id": site, "poe_needed": "at"}).json()
    assert ap["poe_needed"] == "at"
    url = f"/api/appliances/{ap['id']}"
    assert api.c.put(url, json={"model": "Wi-Fi 6"}).json()["poe_needed"] == "at"
    assert api.c.put(url, json={"poe_needed": None}).json()["poe_needed"] is None
    r = api.c.put(f"/api/appliances/{sw['id']}", json={"poe_needed": "af"})
    assert r.status_code == 422 and r.json()["code"] == "poe_needed_ap_only"
    r = api.c.post("/api/appliances", json={"kind": "switch", "name": "sw9", "site_id": site, "poe_needed": "af"})
    assert r.status_code == 422


@pytest.mark.parametrize("kind", ["switch", "router"])
def test_a_port_of_a_switch_or_a_router_takes_poe(api, site, kind):
    """#634: a switch powered over its uplink, on the port that takes it."""
    device = api.appliance(site, name="dev", kind=kind, ports=None)
    port = _port(api, device, media="RJ45", poe_needed="bt4")
    assert (port["poe"], port["poe_needed"]) == (False, "bt4")
    # Another field leaves it alone; null clears it.
    assert _put_port(api, device, port, label="Uplink").json()["poe_needed"] == "bt4"
    assert _put_port(api, device, port, poe_needed="unknown").json()["poe_needed"] == "unknown"
    assert _put_port(api, device, port, poe_needed=None).json()["poe_needed"] is None
    assert _put_port(api, device, port, poe_needed="poe+").status_code == 422


def test_a_port_supplies_poe_or_takes_it(api, sw):
    url = f"/api/appliances/{sw['id']}/ports"
    r = api.c.post(url, json={"number": 9, "poe": True, "poe_needed": "at"})
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "port_poe_both_ways"

    takes = _port(api, sw, 1, media="RJ45", poe_needed="at")
    gives = _port(api, sw, 2, media="RJ45", poe_standard="at")
    for port, change in ((takes, {"poe": True}), (takes, {"poe_standard": "af"}), (gives, {"poe_needed": "af"})):
        r = _put_port(api, sw, port, **change)
        assert r.status_code == 422 and r.json()["code"] == "port_poe_both_ways"
    # Both fields in one save turn it round.
    r = _put_port(api, sw, gives, poe=False, poe_needed="af").json()
    assert (r["poe"], r["poe_standard"], r["poe_needed"]) == (False, None, "af")
    r = _put_port(api, sw, takes, poe_needed=None, poe_standard="at").json()
    assert (r["poe"], r["poe_standard"], r["poe_needed"]) == (True, "at", None)


def test_a_group_of_ports_never_makes_one_that_takes_poe_supply_it(api, sw):
    takes = _port(api, sw, 1, media="RJ45", poe_needed="at")
    other = _port(api, sw, 2, media="RJ45")
    url = f"/api/appliances/{sw['id']}/ports-poe"
    ids = [other["id"], takes["id"]]
    r = api.c.put(url, json={"port_ids": ids, "poe": True})
    assert r.status_code == 422 and r.json()["code"] == "port_poe_both_ways"
    assert [p["poe"] for p in _overview(api, sw["id"])["ports"]] == [False, False]
    # Supplying none leaves what it takes alone.
    r = api.c.put(url, json={"port_ids": ids, "poe": False})
    assert [p["poe_needed"] for p in r.json()["ports"]] == ["at", None]


def test_only_a_copper_port_takes_poe(api, sw):
    r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 9, "media": "SFP+", "poe_needed": "at"})
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "port_poe_copper_only"
    port = _port(api, sw, media="RJ45", poe_needed="at")
    r = _put_port(api, sw, port, media="SFP+", speed=None)
    assert r.status_code == 422 and r.json()["code"] == "port_poe_copper_only"
    assert _put_port(api, sw, port, media="SFP+", poe_needed=None).status_code == 200


def test_an_access_point_never_takes_poe_on_a_port_of_its_own(api, site):
    ap = api.c.post("/api/appliances", json={"kind": "ap", "name": "ap1", "site_id": site}).json()
    r = _put_port(api, ap, ap["ports"][0], poe_needed="at")
    assert r.status_code == 422 and r.json()["code"] == "port_poe_needed_ap"
    r = api.c.post(f"/api/appliances/{ap['id']}/ports", json={"number": 1, "poe_needed": "at"})
    assert r.status_code == 422 and r.json()["code"] == "port_poe_needed_ap"


def test_only_a_physical_hosts_port_needs_poe(api):
    cam, r = _host(api, "cam-1", poe_needed="af")
    assert r.status_code == 201 and r.json()["poe_needed"] == "af"
    iface = r.json()
    vm, refused = _host(api, "vm-1", kind="virtual", poe_needed="af")
    assert refused.status_code == 422 and refused.json()["code"] == "interface_poe_not_physical"

    url = f"/api/interfaces/{iface['id']}"
    # Moving it to a VM, or its host becoming one, would leave it untrue.
    assert api.c.put(url, json={"host_id": vm["id"]}).status_code == 422
    r = api.c.put(f"/api/hosts/{cam['id']}", json={"kind": "virtual"})
    assert r.status_code == 409 and r.json()["code"] == "host_takes_poe"
    assert api.c.put(url, json={"poe_needed": None}).status_code == 200
    assert api.c.put(f"/api/hosts/{cam['id']}", json={"kind": "virtual"}).status_code == 200


def test_a_bond_device_takes_no_poe(api):
    host, r = _host(api, "srv-1")
    second = api.c.post("/api/interfaces", json={"host_id": host["id"], "name": "eth1"}).json()
    api.c.post("/api/bonds", json={
        "name": "bond0", "host_id": host["id"], "member_ids": [r.json()["id"], second["id"]],
    })
    device = next(i for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"])
    r = api.c.put(f"/api/interfaces/{device['id']}", json={"poe_needed": "af"})
    assert r.status_code == 422, r.text


# ---- over the cable ---------------------------------------------------


def test_a_host_and_its_port_agree(api, sw):
    port = _port(api, sw, media="RJ45", poe_standard="af")
    cam, r = _host(api, "cam-1", poe_needed="at")
    _cable(api, sw, port, peer_interface_id=r.json()["id"])

    def both():
        far = _overview(api, sw["id"])["ports"][0]
        near = api.c.get("/api/hosts/overview", params={"host_id": cam["id"]}).json()[0]["interfaces"][0]
        assert far["peer"]["poe_needed"] == near["poe_needed"] == "at"
        assert near["cabled_to"]["port_poe_standard"] == far["poe_standard"]
        assert far["poe_in"] is None
        assert far["poe_out"] == near["poe_in"]
        return far["poe_out"]

    assert both() == "short"
    _put_port(api, sw, port, poe_standard="at")
    assert both() == "powered"
    _put_port(api, sw, port, poe=False)
    assert both() == "none"


def test_an_access_point_is_powered_over_its_uplink_only(api, site, sw):
    supply = _port(api, sw, 1, media="RJ45", poe_standard="at")
    other = _port(api, sw, 2, media="RJ45", poe_standard="at")
    ap = api.c.post("/api/appliances", json={
        "kind": "ap", "name": "ap1", "site_id": site, "poe_needed": "at", "port_count": 1,
    }).json()
    uplink, client = sorted(ap["ports"], key=lambda p: p["number"])
    _cable(api, sw, supply, peer_port_id=uplink["id"])
    _cable(api, sw, other, peer_port_id=client["id"])

    switch = _overview(api, sw["id"])["ports"]
    assert [p["poe_out"] for p in switch] == ["powered", None]
    row = _overview(api, ap["id"])
    assert row["poe_needed"] == "at"
    up, down = row["ports"]
    assert (up["poe_in"], up["poe_out"], up["peer"]["port_poe_standard"]) == ("powered", None, "at")
    assert (down["poe_in"], down["poe_out"]) == (None, None)
    assert (up["poe_needed"], down["poe_needed"]) == ("at", None)


def test_a_switch_powered_over_its_uplink_powers_what_is_behind_it(api, site, sw):
    """#634: takes PoE on one port, supplies it on the others."""
    supply = _port(api, sw, media="RJ45", poe_standard="bt3")
    flex = api.appliance(site, name="sw-flex", ports=None)
    down = _port(api, flex, 1, media="RJ45", poe_standard="at")
    up = _port(api, flex, 2, media="RJ45", poe_needed="bt4")
    _cable(api, sw, supply, peer_port_id=up["id"])
    _, cam = _host(api, "cam-1", poe_needed="af")
    _cable(api, flex, down, peer_interface_id=cam.json()["id"])

    def ends():
        far = _overview(api, sw["id"])["ports"][0]
        row = _overview(api, flex["id"])
        d, u = row["ports"]
        assert row["poe_needed"] is None
        assert (d["poe_needed"], d["poe_in"], d["poe_out"]) == (None, None, "powered")
        assert far["peer"]["poe_needed"] == u["poe_needed"] == "bt4"
        assert (far["poe_in"], u["poe_out"], far["poe_out"]) == (None, None, u["poe_in"])
        return u["poe_in"]

    assert ends() == "short"
    _put_port(api, sw, supply, poe_standard="bt4")
    assert ends() == "powered"
    _put_port(api, sw, supply, poe=False)
    assert ends() == "none"


def test_a_port_with_nothing_that_needs_poe_powers_nothing(api, sw):
    port = _port(api, sw, media="RJ45", poe_standard="at")
    _, r = _host(api, "srv-1")
    _cable(api, sw, port, peer_interface_id=r.json()["id"])
    assert _overview(api, sw["id"])["ports"][0]["poe_out"] is None


# ---- export / import --------------------------------------------------


def _doc(api, site, sw):
    _port(api, sw, 1, media="RJ45", poe_standard="bt3")
    _port(api, sw, 2, media="RJ45", poe=True)
    _port(api, sw, 3, media="RJ45", poe_needed="bt4")
    api.c.post("/api/appliances", json={"kind": "ap", "name": "ap1", "site_id": site, "poe_needed": "unknown"})
    _host(api, "cam-1", poe_needed="af")
    return api.c.get("/api/export").json()


def test_export_and_import_keep_it(api, site, sw):
    doc = _doc(api, site, sw)
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    again = api.c.get("/api/export").json()
    for key in ("appliance_ports", "appliances", "interfaces"):
        assert again[key] == doc[key]


def test_a_document_from_before_the_standards_imports(api, site, sw):
    doc = _doc(api, site, sw)
    for p in doc["appliance_ports"]:
        del p["poe_standard"], p["poe_needed"]
    for row in doc["appliances"] + doc["interfaces"]:
        del row["poe_needed"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    again = api.c.get("/api/export").json()
    assert sorted((p["number"], p["poe"], p["poe_standard"]) for p in again["appliance_ports"]) == [
        (0, False, None), (1, True, None), (2, True, None), (3, False, None),
    ]


def test_an_import_refuses_what_the_api_refuses(api, site, sw):
    doc = _doc(api, site, sw)

    def refused(change):
        import copy

        bad = copy.deepcopy(doc)
        change(bad)
        return api.c.post("/api/import", json=bad).status_code == 422

    assert refused(lambda d: next(p for p in d["appliance_ports"] if p["poe_standard"]).update(poe=False))
    assert refused(lambda d: next(p for p in d["appliance_ports"] if p["poe_needed"]).update(poe=True))
    assert refused(lambda d: next(p for p in d["appliance_ports"] if p["number"] == 0).update(poe_needed="at"))
    assert refused(lambda d: next(a for a in d["appliances"] if a["kind"] == "switch").update(poe_needed="af"))
    assert refused(lambda d: d["hosts"][0].update(kind="virtual"))

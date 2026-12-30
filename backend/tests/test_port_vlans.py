"""The VLANs of an appliance's port (#632): one untagged, any number tagged,
kept as text of ids and ranges. Plain ids: no link to a network, and nothing
compared with the far end of the cable."""

import json

import pytest

import vlan_ranges
from routers import transfer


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


def _group(api, sw, ports, **fields):
    return api.c.put(f"/api/appliances/{sw['id']}/ports-vlans", json={"port_ids": [p["id"] for p in ports], **fields})


def _vlans(api, sw):
    return [(p["untagged_vlan"], p["tagged_vlans"]) for p in _ports(api, sw)]


def _refused(r, status, code):
    assert r.status_code == status, r.text
    body = r.json()
    codes = [e["type"] for e in body["detail"]] if isinstance(body["detail"], list) else [body["code"]]
    assert codes == [code], body


# ---- the text ---------------------------------------------------------


@pytest.mark.parametrize("typed, stored", [
    ("20", "20"),
    ("30, 20,20", "20,30"),
    ("20,21,22", "20-22"),
    ("20,21", "20-21"),
    ("60-65,10,63-70", "10,60-70"),
    (" 5 - 7 , 9 ", "5-7,9"),
    ("7-7", "7"),
    ("0010", "10"),
    ("1-4094", "1-4094"),
    ("2-4094,1", "1-4094"),
    ("", None),
    ("  ", None),
])
def test_the_text_is_stored_one_way(api, sw, typed, stored):
    port = _ports(api, sw)[0]
    r = _put(api, sw, port, tagged_vlans=typed)
    assert r.status_code == 200, r.text
    assert r.json()["tagged_vlans"] == stored
    # What is stored reads back as itself.
    assert _put(api, sw, port, tagged_vlans=stored).json()["tagged_vlans"] == stored


@pytest.mark.parametrize("typed, code", [
    ("a", "vlan_ranges_invalid"),
    ("1-", "vlan_ranges_invalid"),
    ("-5", "vlan_ranges_invalid"),
    ("10,", "vlan_ranges_invalid"),
    ("1 0", "vlan_ranges_invalid"),
    ("30-20", "vlan_ranges_invalid"),
    ("10–12", "vlan_ranges_invalid"),
    ("١٠", "vlan_ranges_invalid"),
    ("12345", "vlan_ranges_invalid"),
    ("0", "vlan_out_of_range"),
    ("4095", "vlan_out_of_range"),
    ("4000-4095", "vlan_out_of_range"),
    ([10], "string_type"),
    (10, "string_type"),
])
def test_what_is_not_a_list_of_vlans(api, sw, typed, code):
    port = _ports(api, sw)[0]
    _refused(_put(api, sw, port, tagged_vlans=typed), 422, code)
    _refused(api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 9, "tagged_vlans": typed}), 422, code)
    _refused(_group(api, sw, [port], tagged_vlans=typed), 422, code)
    _refused(_group(api, sw, [port], add_tagged=typed), 422, code)
    assert _vlans(api, sw)[0] == (None, None)


def test_the_text_has_a_maximum(api, sw):
    odd = ",".join(str(n) for n in range(1, 4094, 2))
    port = _ports(api, sw)[0]
    assert _put(api, sw, port, tagged_vlans=odd).status_code == 422
    # Two texts that fit don't add up to one that doesn't.
    low = ",".join(str(n) for n in range(1001, 1300, 2))
    high = ",".join(str(n) for n in range(2001, 2300, 2))
    assert _put(api, sw, port, tagged_vlans=low).status_code == 200
    _refused(_group(api, sw, [port], add_tagged=high), 422, "vlan_ranges_too_long")
    assert _vlans(api, sw)[0] == (None, low)


def test_ids_and_text_are_each_others_inverse():
    for ids in (set(), {1}, {1, 2}, {1, 3, 4, 5, 9}, set(range(1, 4095))):
        assert vlan_ranges.parse(vlan_ranges.to_text(ids) or "") == ids


def test_a_text_costs_what_it_says_not_how_often(monkeypatch):
    """An import reads one per port: the same full range written 140 times
    must not be 140 times the work."""
    made = []
    monkeypatch.setattr(vlan_ranges, "range", lambda a, b: made.append(b - a) or range(a, b), raising=False)
    text = ",".join(["1-4094"] * 140)
    assert vlan_ranges.normalize(text) == "1-4094" and made == []
    assert len(vlan_ranges.parse(text)) == sum(made) == 4094


# ---- a port -----------------------------------------------------------


def test_a_new_port_has_none_recorded(api, sw):
    assert set(_vlans(api, sw)) == {(None, None)}
    r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 9, "untagged_vlan": 10, "tagged_vlans": "30,20"})
    assert (r.status_code, r.json()["untagged_vlan"], r.json()["tagged_vlans"]) == (201, 10, "20,30")


def test_an_omitted_one_stays_and_null_clears(api, sw):
    port = _ports(api, sw)[0]
    _put(api, sw, port, untagged_vlan=10, tagged_vlans="20")
    r = _put(api, sw, port, label="lan").json()
    assert (r["untagged_vlan"], r["tagged_vlans"]) == (10, "20")
    r = _put(api, sw, port, untagged_vlan=None).json()
    assert (r["untagged_vlan"], r["tagged_vlans"]) == (None, "20")
    assert _put(api, sw, port, tagged_vlans=None).json()["tagged_vlans"] is None


@pytest.mark.parametrize("vlan", [0, 4095, "x", True, 1.5])
def test_the_untagged_one_is_a_vlan(api, sw, vlan):
    assert _put(api, sw, _ports(api, sw)[0], untagged_vlan=vlan).status_code == 422


def test_one_vlan_may_be_untagged_and_tagged(api, sw):
    """What arrives untagged and what leaves tagged are two settings."""
    port = _ports(api, sw)[0]
    r = _put(api, sw, port, untagged_vlan=99, tagged_vlans="20,99")
    assert (r.status_code, r.json()["untagged_vlan"], r.json()["tagged_vlans"]) == (200, 99, "20,99")


def test_the_overview_has_them(api, sw):
    _put(api, sw, _ports(api, sw)[1], untagged_vlan=99, tagged_vlans="20,30")
    [row] = api.c.get("/api/appliances/overview", params={"appliance_id": sw["id"]}).json()
    assert [(p["untagged_vlan"], p["tagged_vlans"]) for p in row["ports"]][1] == (99, "20,30")


def test_the_two_ends_of_a_cable_are_never_compared(api, site, sw):
    ten = api.network(site, "10.10.0.0/24", vlan=10)
    twenty = api.network(site, "10.20.0.0/24", vlan=20)
    nic = api.interface(api.host("nas-01", kind="physical")["id"], "eth0", network_id=twenty["id"], ip="10.20.0.5")
    port = _ports(api, sw)[0]
    assert _put(api, sw, port, untagged_vlan=10).status_code == 200
    api._post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", {"peer_interface_id": nic["id"]})
    assert _put(api, sw, port, untagged_vlan=30, tagged_vlans="40").status_code == 200
    assert _group(api, sw, [port], add_tagged="50").status_code == 200
    r = api.c.put(f"/api/interfaces/{nic['id']}", json={"network_id": ten["id"], "ip": "10.10.0.5"})
    assert r.status_code == 200, r.text


# ---- a LAG ------------------------------------------------------------


def test_a_save_reaches_the_whole_lag_only_when_asked(api, sw):
    ports = _ports(api, sw)
    api.bond(name="lag1", mode="lacp", appliance_id=sw["id"], member_ids=[p["id"] for p in ports[:2]])
    assert _put(api, sw, ports[0], untagged_vlan=10).status_code == 200
    assert _vlans(api, sw) == [(10, None), (None, None), (None, None), (None, None)]
    r = _put(api, sw, ports[1], tagged_vlans="20", label="second", whole_bond=True)
    assert r.status_code == 200, r.text
    # Only what was sent, and only the VLANs.
    assert _vlans(api, sw) == [(10, "20"), (None, "20"), (None, None), (None, None)]
    assert [p["label"] for p in _ports(api, sw)][:2] == [None, "second"]


def test_whole_bond_on_a_port_in_none(api, sw):
    ports = _ports(api, sw)
    assert _put(api, sw, ports[0], untagged_vlan=10, whole_bond=True).status_code == 200
    assert _vlans(api, sw) == [(10, None), (None, None), (None, None), (None, None)]


# ---- several ports ----------------------------------------------------


@pytest.fixture
def mixed(api, sw):
    ports = _ports(api, sw)
    _put(api, sw, ports[0], untagged_vlan=10, tagged_vlans="20-40")
    _put(api, sw, ports[1], untagged_vlan=99, tagged_vlans="30")
    return ports[:3]


@pytest.mark.parametrize("sent, left", [
    ({"add_tagged": "50"}, [(10, "20-40,50"), (99, "30,50"), (None, "50")]),
    ({"remove_tagged": "30"}, [(10, "20-29,31-40"), (99, None), (None, None)]),
    ({"tagged_vlans": "60"}, [(10, "60"), (99, "60"), (None, "60")]),
    ({"tagged_vlans": None}, [(10, None), (99, None), (None, None)]),
    ({"tagged_vlans": ""}, [(10, None), (99, None), (None, None)]),
    ({"untagged_vlan": 5}, [(5, "20-40"), (5, "30"), (5, None)]),
    ({"untagged_vlan": None}, [(None, "20-40"), (None, "30"), (None, None)]),
    ({"untagged_vlan": 5, "add_tagged": "1-4094"}, [(5, "1-4094")] * 3),
    ({}, [(10, "20-40"), (99, "30"), (None, None)]),
])
def test_a_group_of_ports(api, sw, mixed, sent, left):
    r = _group(api, sw, mixed, **sent)
    assert r.status_code == 200, r.text
    assert _vlans(api, sw) == [*left, (None, None)]


def test_a_group_sets_adds_or_removes(api, sw, mixed):
    before = _vlans(api, sw)
    for two in ({"tagged_vlans": "5", "add_tagged": "6"}, {"add_tagged": "5", "remove_tagged": "6"},
                {"tagged_vlans": None, "remove_tagged": "6"}):
        _refused(_group(api, sw, mixed, **two), 422, "port_vlans_one_way")
    assert _vlans(api, sw) == before


def test_a_group_is_all_or_nothing(api, site, sw, mixed):
    other = _ports(api, api.appliance(site, name="sw-other", ports=1))
    before = _vlans(api, sw)
    _refused(_group(api, sw, [*mixed, *other], untagged_vlan=5), 404, "port_not_found")
    assert _vlans(api, sw) == before


# ---- export and import ------------------------------------------------


def _export(api):
    return api.c.get("/api/export").json()


def _import(api, doc):
    return api.c.post("/api/import", json=doc)


def test_export_and_import(api, sw, mixed):
    before = _vlans(api, sw)
    doc = _export(api)
    assert _import(api, doc).status_code == 200
    [again] = api.c.get("/api/appliances").json()
    assert _vlans(api, again) == before
    assert [(p["untagged_vlan"], p["tagged_vlans"]) for p in _export(api)["appliance_ports"]] == before


def test_a_document_from_before(api, sw, mixed):
    doc = _export(api)
    for p in doc["appliance_ports"]:
        del p["untagged_vlan"], p["tagged_vlans"]
    assert _import(api, doc).status_code == 200
    [again] = api.c.get("/api/appliances").json()
    assert set(_vlans(api, again)) == {(None, None)}


def test_an_import_stores_the_same_text(api, sw):
    doc = _export(api)
    doc["appliance_ports"][0].update(untagged_vlan=20, tagged_vlans="22, 21,20")
    doc["appliance_ports"][1].update(tagged_vlans="")
    assert _import(api, doc).status_code == 200
    [again] = api.c.get("/api/appliances").json()
    assert _vlans(api, again)[:2] == [(20, "20-22"), (None, None)]


@pytest.mark.parametrize("bad", [{"untagged_vlan": 4095}, {"tagged_vlans": "30-20"}, {"tagged_vlans": "0"}])
def test_an_import_refuses_what_the_api_refuses(api, sw, mixed, bad):
    before, doc = _vlans(api, sw), _export(api)
    doc["appliance_ports"][2].update(bad)
    r = _import(api, doc)
    assert r.status_code == 422 and doc["appliance_ports"][2]["_ref"] in r.text, r.text
    assert _vlans(api, sw) == before


def test_a_trunk_of_every_vlan_is_not_thousands_of_rows(api, sw):
    """A list of ids counted as rows: a dozen full trunks, and a workspace
    could no longer import its own export."""
    rows = transfer._reader.count_rows
    plain = rows(json.dumps(_export(api)).encode())
    assert _group(api, sw, _ports(api, sw), tagged_vlans="1-4094").status_code == 200
    assert rows(json.dumps(_export(api)).encode()) == plain

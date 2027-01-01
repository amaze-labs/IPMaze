"""What goes before a port's printed number (#636): a device that counts each
group of ports on its own prints the same number more than once (`1/1/1`,
`1/2/1`). The number is unique per appliance and prefix; "" means none."""

from tests.test_panel_printed_numbers import _block, _save
from tests.test_panel_sync import _port, _ports
from tests.test_port_printed_number import _post_port, _put_port


def _names(api, appliance_id):
    return [(p["number"], p["number_prefix"], p["printed_number"]) for p in _ports(api, appliance_id)]


def _entry(place, prefix, number):
    return {"number": place, "printed_number": number, "number_prefix": prefix}


def _two_groups(api):
    """sw-core: 1/1/1, 1/1/2 and 1/2/1, 1/2/2."""
    sw = api.appliance(api.site()["id"], "sw-core", ports=4)
    r = api.c.put(f"/api/appliances/{sw['id']}/panel", json={
        "panel_layout": {"blocks": [_block(1, 2), _block(3, 4)]},
        "printed_numbers": [_entry(1, "1/1/", 1), _entry(2, "1/1/", 2), _entry(3, "1/2/", 1), _entry(4, "1/2/", 2)],
    })
    assert r.status_code == 200, r.text
    return sw


def test_a_port_has_no_prefix_by_default(api):
    sw = api.appliance(api.site()["id"], "sw-core", ports=2)
    assert _names(api, sw["id"]) == [(1, "", 1), (2, "", 2)]


def test_the_same_number_twice_with_two_prefixes(api):
    sw = _two_groups(api)
    assert _names(api, sw["id"]) == [(1, "1/1/", 1), (2, "1/1/", 2), (3, "1/2/", 1), (4, "1/2/", 2)]


def test_a_panel_save_refuses_one_number_twice_on_one_prefix(api):
    sw = _two_groups(api)
    before = _names(api, sw["id"])
    r = api.c.put(f"/api/appliances/{sw['id']}/panel", json={
        "panel_layout": {"blocks": [_block(1, 2), _block(3, 4)]},
        "printed_numbers": [_entry(3, "1/1/", 2)],
    })
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    assert r.json()["params"]["printed_number"] == "1/1/2"
    assert _names(api, sw["id"]) == before


def test_a_panel_save_that_says_no_prefix_keeps_it(api):
    """A script from before #636 that renumbers doesn't take the prefix away."""
    sw = _two_groups(api)
    r = _save(api, sw["id"], [_block(1, 2), _block(3, 4)], printed=[(3, 7)])
    assert r.status_code == 200, r.text
    assert _names(api, sw["id"])[2] == (3, "1/2/", 7)


def test_a_panel_save_swaps_prefixes(api):
    sw = _two_groups(api)
    r = api.c.put(f"/api/appliances/{sw['id']}/panel", json={
        "panel_layout": {"blocks": [_block(1, 2), _block(3, 4)]},
        "printed_numbers": [_entry(1, "1/2/", 1), _entry(3, "1/1/", 1)],
    })
    assert r.status_code == 200, r.text
    assert [x[1:] for x in _names(api, sw["id"])] == [("1/2/", 1), ("1/1/", 2), ("1/1/", 1), ("1/2/", 2)]


def test_a_created_port_takes_its_place_whatever_the_prefixed_ones_print(api):
    sw = api.appliance(api.site()["id"], "sw-core", ports=1)
    r = api.c.put(f"/api/appliances/{sw['id']}/panel", json={
        "panel_layout": {"blocks": [_block(1, 2)]}, "printed_numbers": [_entry(1, "s", 2)],
    })
    assert r.status_code == 200, r.text
    assert _names(api, sw["id"]) == [(1, "s", 2), (2, "", 2)]


def test_a_prefix_without_a_number_is_refused(api):
    sw = api.appliance(api.site()["id"], "sw-core", ports=1)
    port = _port(api, sw["id"], 1)
    assert _put_port(api, sw["id"], port["id"], printed_number=None).status_code == 200
    answers = [
        _put_port(api, sw["id"], port["id"], number_prefix="e"),
        _post_port(api, sw["id"], number=9, printed_number=None, number_prefix="e"),
    ]
    assert [(r.status_code, r.json()["code"]) for r in answers] == [(422, "port_prefix_without_number")] * 2
    r = api.c.put(f"/api/appliances/{sw['id']}/panel", json={
        "panel_layout": {"blocks": [_block(1, 1)]}, "printed_numbers": [_entry(1, "e", None)],
    })
    assert r.status_code == 422, r.text


def test_create_and_update_one_port(api):
    sw = _two_groups(api)
    r = _post_port(api, sw["id"], number=9, printed_number=1, number_prefix=" 1/3/ ")
    assert r.status_code == 201 and r.json()["number_prefix"] == "1/3/", r.text
    port = r.json()
    r = _put_port(api, sw["id"], port["id"], number_prefix="1/2/")
    assert r.status_code == 409 and r.json()["params"]["printed_number"] == "1/2/1", r.text
    r = _put_port(api, sw["id"], port["id"], printed_number=5)
    assert r.status_code == 200 and (r.json()["number_prefix"], r.json()["printed_number"]) == ("1/3/", 5), r.text
    assert _put_port(api, sw["id"], port["id"], number_prefix=None).status_code == 422
    r = _put_port(api, sw["id"], port["id"], printed_number=None)
    assert r.status_code == 200 and r.json()["number_prefix"] == "", r.text


def test_create_without_a_number_takes_the_place_after_its_prefix(api):
    sw = api.appliance(api.site()["id"], "sw-core", ports=3)
    first = _post_port(api, sw["id"], number=10, printed_number=11, number_prefix="e")
    assert first.status_code == 201, first.text
    r = _post_port(api, sw["id"], number=11, number_prefix="e")
    assert (r.json()["number_prefix"], r.json()["printed_number"]) == ("", None), r.text
    r = _post_port(api, sw["id"], number=12, number_prefix="e")
    assert (r.json()["number_prefix"], r.json()["printed_number"]) == ("e", 12), r.text


def test_an_ap_uplink_takes_no_prefix(api):
    ap = api.appliance(api.site()["id"], "ap-hall", kind="ap", ports=1)
    r = _put_port(api, ap["id"], _port(api, ap["id"], 0)["id"], number_prefix="e")
    assert r.status_code == 422 and r.json()["code"] == "ap_uplink_fixed", r.text


def test_the_read_models_say_it(api):
    sw = _two_groups(api)
    port = _port(api, sw["id"], 3)
    host = api.host("desktop")
    iface = api.interface(host["id"], name="enp5s0")
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", json={"peer_interface_id": iface["id"]})
    assert r.status_code == 201, r.text
    cable = api.c.get("/api/hosts/overview").json()[0]["interfaces"][0]["cabled_to"]
    assert (cable["port_number_prefix"], cable["port_printed_number"]) == ("1/2/", 1)
    ports = api.c.get("/api/appliances/overview").json()[0]["ports"]
    assert [p["number_prefix"] for p in ports] == ["1/1/", "1/1/", "1/2/", "1/2/"]


def test_export_and_import_keep_it(api):
    sw = _two_groups(api)
    doc = api.c.get("/api/export").json()
    assert [p["number_prefix"] for p in doc["appliance_ports"]] == ["1/1/", "1/1/", "1/2/", "1/2/"]
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    sw = api.c.get("/api/appliances").json()[0]
    assert _names(api, sw["id"]) == [(1, "1/1/", 1), (2, "1/1/", 2), (3, "1/2/", 1), (4, "1/2/", 2)]


def test_import_checks_the_prefix_and_an_older_document_has_none(api):
    _two_groups(api)
    doc = api.c.get("/api/export").json()
    older = {**doc, "appliance_ports": [
        {**{k: v for k, v in p.items() if k != "number_prefix"}, "printed_number": p["number"]}
        for p in doc["appliance_ports"]
    ]}
    for p, prefix, number in ((3, "1/1/", 2), (3, "1/1/", None)):
        ports = [dict(x) for x in doc["appliance_ports"]]
        ports[p].update(number_prefix=prefix, printed_number=number)
        if number is not None:
            ports[1].update(number_prefix=prefix, printed_number=number)
        assert api.c.post("/api/import", json={**doc, "appliance_ports": ports}).status_code == 422
    assert api.c.post("/api/import", json=older).status_code == 200
    sw = api.c.get("/api/appliances").json()[0]
    assert {p["number_prefix"] for p in _ports(api, sw["id"])} == {""}


def test_a_limited_token_has_one_property_for_the_prefix_and_the_number():
    """Clearing the number clears its prefix, and a name needs both: whoever
    may read or write one may the other."""
    import token_limits as t
    import token_writes as tw

    shown = [f for shape in t.SHAPES.values() for f in [getattr(shape, "fields", shape)] if "number_prefix" in f]
    assert shown and all(f["number_prefix"].needs == f["printed_number"].needs for f in shown)
    for route in (("POST", ""), ("PUT", "/{port_id}")):
        fields = tw.WRITES[route[0], "/api/appliances/{appliance_id}/ports" + route[1]].fields
        assert fields["number_prefix"].needs == fields["printed_number"].needs
    panel = tw.WRITES["PUT", "/api/appliances/{appliance_id}/panel"].fields["printed_numbers"].fields
    assert panel["number_prefix"].needs == panel["printed_number"].needs

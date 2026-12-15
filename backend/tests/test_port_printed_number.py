"""A port's printed number (#519): the number on the device, apart from its
place on the front panel (`number`). Unique per appliance among numbered
ports; NULL means the device prints none."""

from tests.test_panel_sync import _port, _ports


def _post_port(api, appliance_id, **body):
    return api.c.post(f"/api/appliances/{appliance_id}/ports", json=body)


def _put_port(api, appliance_id, port_id, **body):
    return api.c.put(f"/api/appliances/{appliance_id}/ports/{port_id}", json=body)


def test_port_count_ports_print_their_number(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    assert [p["printed_number"] for p in _ports(api, sw["id"])] == [1, 2, 3]


def test_an_ap_uplink_has_no_printed_number(api):
    site = api.site()
    ap = api.appliance(site["id"], "ap-hall", kind="ap", ports=2)
    assert _port(api, ap["id"], 0)["printed_number"] is None
    assert _port(api, ap["id"], 1)["printed_number"] == 1


def test_create_without_printed_number_takes_the_number(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=None)
    r = _post_port(api, sw["id"], number=9)
    assert r.status_code == 201, r.text
    assert r.json()["printed_number"] == 9


def test_create_without_it_on_a_taken_number_is_unnumbered(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=2)
    first = _port(api, sw["id"], 1)
    assert _put_port(api, sw["id"], first["id"], printed_number=9).status_code == 200
    r = _post_port(api, sw["id"], number=9)
    assert r.status_code == 201, r.text
    assert r.json()["printed_number"] is None


def test_create_with_null_is_unnumbered(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=None)
    r = _post_port(api, sw["id"], number=9, printed_number=None)
    assert r.status_code == 201, r.text
    assert r.json()["printed_number"] is None


def test_create_with_a_taken_printed_number_is_409(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=2)
    r = _post_port(api, sw["id"], number=9, printed_number=1)
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    assert [p["number"] for p in _ports(api, sw["id"])] == [1, 2]


def test_update_printed_number_leaves_the_place(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    p = _port(api, sw["id"], 2)
    r = _put_port(api, sw["id"], p["id"], printed_number=7)
    assert r.status_code == 200, r.text
    assert (r.json()["number"], r.json()["printed_number"]) == (2, 7)


def test_update_number_carries_the_printed_number_while_equal(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    p = _port(api, sw["id"], 3)
    r = _put_port(api, sw["id"], p["id"], number=10)
    assert r.status_code == 200, r.text
    assert (r.json()["number"], r.json()["printed_number"]) == (10, 10)
    assert _put_port(api, sw["id"], p["id"], printed_number=4).status_code == 200
    r = _put_port(api, sw["id"], p["id"], number=11)
    assert r.status_code == 200, r.text
    assert (r.json()["number"], r.json()["printed_number"]) == (11, 4)


def test_update_number_with_printed_number_sent_moves_independently(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    p = _port(api, sw["id"], 3)
    r = _put_port(api, sw["id"], p["id"], number=10, printed_number=3)
    assert r.status_code == 200, r.text
    assert (r.json()["number"], r.json()["printed_number"]) == (10, 3)


def test_update_to_a_taken_printed_number_is_409(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=2)
    p = _port(api, sw["id"], 1)
    r = _put_port(api, sw["id"], p["id"], printed_number=2)
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    assert _port(api, sw["id"], 1)["printed_number"] == 1


def test_carried_printed_number_that_is_taken_is_409(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=2)
    first, second = _ports(api, sw["id"])
    assert _put_port(api, sw["id"], second["id"], printed_number=9).status_code == 200
    r = _put_port(api, sw["id"], first["id"], number=9)
    assert r.status_code == 409 and r.json()["code"] == "port_printed_number_taken", r.text
    assert (_port(api, sw["id"], 1)["printed_number"]) == 1


def test_printed_number_bounds(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=1)
    p = _port(api, sw["id"], 1)
    assert _put_port(api, sw["id"], p["id"], printed_number=-1).status_code == 422
    assert _put_port(api, sw["id"], p["id"], printed_number=65536).status_code == 422
    r = _put_port(api, sw["id"], p["id"], printed_number=None)
    assert r.status_code == 200 and r.json()["printed_number"] is None, r.text


def test_an_ap_uplink_never_takes_a_printed_number(api):
    """It is named "Uplink", like the panel save refuses (#519)."""
    site = api.site()
    ap = api.appliance(site["id"], "ap-hall", kind="ap", ports=1)
    up = _port(api, ap["id"], 0)
    r = _put_port(api, ap["id"], up["id"], printed_number=4)
    assert r.status_code == 422 and r.json()["code"] == "ap_uplink_fixed", r.text
    r = _put_port(api, ap["id"], up["id"], printed_number=None, label="uplink")
    assert r.status_code == 200, r.text

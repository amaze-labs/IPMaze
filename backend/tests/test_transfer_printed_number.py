"""Export / import carry a port's printed number (#519). A document from
before it has no key: its ports print their number, as the upgrade did."""

from tests.test_panel_sync import _port, _ports
from tests.test_transfer import _import_as_new_user


def _put(api, appliance_id, port_id, **body):
    r = api.c.put(f"/api/appliances/{appliance_id}/ports/{port_id}", json=body)
    assert r.status_code == 200, r.text


def _printed(client):
    r = client.get("/api/appliances/overview")
    assert r.status_code == 200, r.text
    return {
        (a["name"], p["number"]): p["printed_number"]
        for a in r.json()
        for p in a["ports"]
    }


def _setup(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", ports=3)
    _put(api, sw["id"], _port(api, sw["id"], 2)["id"], printed_number=None)
    _put(api, sw["id"], _port(api, sw["id"], 3)["id"], printed_number=42)
    api.appliance(site["id"], "ap-hall", kind="ap", ports=1)
    return sw


def test_export_carries_printed_number(api):
    _setup(api)
    doc = api.c.get("/api/export").json()
    names = {a["_ref"]: a["name"] for a in doc["appliances"]}
    got = {(names[p["appliance_ref"]], p["number"]): p["printed_number"] for p in doc["appliance_ports"]}
    assert got == {
        ("sw-core", 1): 1, ("sw-core", 2): None, ("sw-core", 3): 42,
        ("ap-hall", 0): None, ("ap-hall", 1): 1,
    }


def test_an_old_document_imports_with_the_number(api, make_client):
    _setup(api)
    doc = api.c.get("/api/export").json()
    for p in doc["appliance_ports"]:
        del p["printed_number"]
    other, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 200, r.text
    assert _printed(other) == {
        ("sw-core", 1): 1, ("sw-core", 2): 2, ("sw-core", 3): 3,
        ("ap-hall", 0): None, ("ap-hall", 1): 1,
    }


def test_null_survives_a_round_trip(api, make_client):
    _setup(api)
    before = _printed(api.c)
    other, r = _import_as_new_user(make_client, api.c.get("/api/export").json())
    assert r.status_code == 200, r.text
    assert _printed(other) == before


def test_a_duplicate_printed_number_is_422_before_any_write(api, make_client):
    _setup(api)
    doc = api.c.get("/api/export").json()
    sw_ref = next(a["_ref"] for a in doc["appliances"] if a["name"] == "sw-core")
    for p in doc["appliance_ports"]:
        if p["appliance_ref"] == sw_ref and p["number"] == 2:
            p["printed_number"] = 42
    other, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 422 and r.json()["code"] == "import_port_printed_number_duplicate", r.text
    assert other.get("/api/appliances").json() == []


def test_an_absent_key_counts_against_a_sent_one(api, make_client):
    """Port 1 without the key prints 1: another port sending 1 collides."""
    _setup(api)
    doc = api.c.get("/api/export").json()
    sw_ref = next(a["_ref"] for a in doc["appliances"] if a["name"] == "sw-core")
    for p in doc["appliance_ports"]:
        if p["appliance_ref"] == sw_ref and p["number"] == 1:
            del p["printed_number"]
        if p["appliance_ref"] == sw_ref and p["number"] == 2:
            p["printed_number"] = 1
    other, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 422 and r.json()["code"] == "import_port_printed_number_duplicate", r.text

"""Front-panel layout of an appliance: blocks of port-number ranges, stored as
JSON on the appliance, validated on write, round-tripped by export/import.
NULL means the default drawing. Plus the `mgmt` port role it draws apart."""

import pytest

LAYOUT = {
    "blocks": [
        {"first": 0, "last": 0, "rows": 1, "align": "middle", "gap_after": True},
        {"first": 1, "last": 12, "rows": 2, "order": "columns"},
        # Odd ports on the lower row (#193).
        {"first": 13, "last": 24, "order": "columns_odd_bottom"},
    ]
}
# What the API stores and returns: every key, defaults filled in.
STORED = {
    "blocks": [
        {"first": 0, "last": 0, "rows": 1, "order": "columns", "align": "middle", "gap_after": True, "holes": []},
        {"first": 1, "last": 12, "rows": 2, "order": "columns", "align": None, "gap_after": True, "holes": []},
        {"first": 13, "last": 24, "rows": 2, "order": "columns_odd_bottom", "align": None, "gap_after": True, "holes": []},
    ]
}


def _overview(api, appliance_id):
    r = api.c.get("/api/appliances/overview", params={"appliance_id": appliance_id})
    assert r.status_code == 200, r.text
    return r.json()[0]


def test_layout_defaults_to_null_and_round_trips(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=24)
    assert sw["panel_layout"] is None
    assert _overview(api, sw["id"])["panel_layout"] is None

    r = api.c.put(f"/api/appliances/{sw['id']}", json={"panel_layout": LAYOUT})
    assert r.status_code == 200, r.text
    assert r.json()["panel_layout"] == STORED
    assert api.c.get(f"/api/appliances/{sw['id']}").json()["panel_layout"] == STORED
    assert _overview(api, sw["id"])["panel_layout"] == STORED

    # An unrelated edit leaves it alone; null goes back to the default.
    assert api.c.put(f"/api/appliances/{sw['id']}", json={"name": "sw-core"}).json()["panel_layout"] == STORED
    assert api.c.put(f"/api/appliances/{sw['id']}", json={"panel_layout": None}).json()["panel_layout"] is None


def test_layout_on_create(api):
    site = api.site()
    r = api.c.post(
        "/api/appliances",
        json={"site_id": site["id"], "name": "sw", "kind": "switch", "port_count": 24, "panel_layout": LAYOUT},
    )
    assert r.status_code == 201, r.text
    assert r.json()["panel_layout"] == STORED


@pytest.mark.parametrize(
    "blocks",
    [
        [{"first": 1, "last": 12}, {"first": 12, "last": 24}],  # overlap
        [{"first": 12, "last": 1}],  # backwards
        [{"first": 1, "last": 12, "rows": 2, "align": "middle"}],  # align needs one row
        [{"first": 1, "last": 12, "rows": 3}],
        [{"first": 1, "last": 12, "order": "diagonal"}],
        [{"first": 1, "last": 1, "rows": 1, "align": "left"}],
        [],
    ],
)
def test_invalid_layouts_are_refused(api, blocks):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=24)
    r = api.c.put(f"/api/appliances/{sw['id']}", json={"panel_layout": {"blocks": blocks}})
    assert r.status_code == 422, r.text


def test_a_mgmt_port(api):
    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=2)
    r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 0, "label": "MGMT", "role": "mgmt"})
    assert r.status_code == 201, r.text
    assert r.json()["role"] == "mgmt"


def test_export_import_keeps_the_layout(api, make_client):
    from tests.conftest import login, register

    site = api.site()
    sw = api.appliance(site["id"], "sw", ports=24)
    api.c.put(f"/api/appliances/{sw['id']}", json={"panel_layout": LAYOUT})
    doc = api.c.get("/api/export").json()
    assert doc["appliances"][0]["panel_layout"] == STORED

    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [row] = other.get("/api/appliances/overview").json()
    assert row["panel_layout"] == STORED

    # A hand-edited document is held to the same rules.
    doc["appliances"][0]["panel_layout"] = {"blocks": [{"first": 5, "last": 1}]}
    third = make_client()
    register(third, "dave")
    login(third, "dave")
    assert third.post("/api/import", json=doc).status_code == 422

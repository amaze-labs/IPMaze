"""A port's speed and PoE follow its media (#295): one table of what each
media can run at (`PORT_MEDIA_SPEEDS`), PoE on copper only, and a NULL speed
or media goes with anything. Enforced on port create, on the panel save's
defaults and on an update over the combination it would store."""

import pytest

from models import PORT_MEDIA_SPEEDS


def _post_port(api, appliance_id, **fields):
    return api.c.post(
        f"/api/appliances/{appliance_id}/ports", json={"number": 1, **fields}
    )


@pytest.fixture
def sw(api):
    return api.appliance(api.site()["id"], name="sw1", ports=None)


@pytest.mark.parametrize(
    "fields",
    [
        {"media": "QSFP28", "speed": "100M"},
        {"media": "QSFP", "speed": "10G"},
        {"media": "RJ45", "speed": "25G"},
        {"media": "SFP", "speed": "10G"},
        {"media": "SFP+", "poe": True},
        {"media": "QSFP28", "speed": "100G", "poe": True},
    ],
)
def test_an_impossible_combination_is_refused(api, sw, fields):
    r = _post_port(api, sw["id"], **fields)
    assert r.status_code == 422, (fields, r.text)


@pytest.mark.parametrize(
    "fields",
    [
        # What cages really take, not only their nominal speed.
        {"media": "SFP", "speed": "100M"},
        {"media": "SFP+", "speed": "1G"},
        {"media": "QSFP28", "speed": "40G"},
        {"media": "RJ45", "speed": "10G", "poe": True},
        # Not recorded goes with anything.
        {"speed": "100G", "poe": True},
        {"media": "QSFP"},
    ],
)
def test_a_real_combination_is_accepted(api, sw, fields):
    r = _post_port(api, sw["id"], **fields)
    assert r.status_code == 201, (fields, r.text)


def test_every_media_has_its_speeds_in_the_allowed_set():
    from models import ALLOWED_PORT_MEDIA, ALLOWED_PORT_SPEEDS

    assert set(PORT_MEDIA_SPEEDS) == ALLOWED_PORT_MEDIA
    for speeds in PORT_MEDIA_SPEEDS.values():
        assert set(speeds) <= ALLOWED_PORT_SPEEDS


def test_an_update_is_checked_over_the_combination_it_stores(api, sw):
    port = _post_port(api, sw["id"], media="RJ45", speed="1G").json()
    url = f"/api/appliances/{sw['id']}/ports/{port['id']}"
    # Media alone: 1G stays, and a QSFP28 can't run at it.
    r = api.c.put(url, json={"media": "QSFP28"})
    assert r.status_code == 422, r.text
    # Media and speed together are fine.
    r = api.c.put(url, json={"media": "QSFP28", "speed": "100G"})
    assert r.status_code == 200, r.text
    # PoE alone, on the cage it is now.
    r = api.c.put(url, json={"poe": True})
    assert r.status_code == 422, r.text
    assert api.c.get(url.rsplit("/", 2)[0]).json()["ports"][0]["speed"] == "100G"


def test_a_port_stored_before_the_rule_still_reads_and_renames(api, make_client):
    """Import doesn't apply the rule: an old backup restores as it is. Such a
    row must still read, and take an edit that doesn't touch the combination."""
    from tests.conftest import login, register

    api.appliance(api.site()["id"], name="sw1", ports=1)
    doc = api.c.get("/api/export").json()
    doc["appliance_ports"][0].update({"media": "QSFP28", "speed": "100M", "poe": True})
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [imported] = other.get("/api/appliances").json()
    [port] = imported["ports"]
    assert (port["media"], port["speed"], port["poe"]) == ("QSFP28", "100M", True)

    url = f"/api/appliances/{imported['id']}/ports/{port['id']}"
    assert other.put(url, json={"label": "uplink"}).status_code == 200
    assert other.put(url, json={"poe": False}).status_code == 422  # still 100M
    r = other.put(url, json={"speed": "100G", "poe": False})
    assert r.status_code == 200, r.text


def test_the_panel_save_checks_its_defaults_before_any_write(api, sw):
    layout = {"blocks": [{"first": 1, "last": 4}]}
    for body in (
        {"port_defaults": {"media": "QSFP", "speed": "1G"}},
        {"range_defaults": [{"first": 1, "last": 4, "media": "SFP+", "poe": True}]},
    ):
        r = api.c.put(
            f"/api/appliances/{sw['id']}/panel", json={"panel_layout": layout, **body}
        )
        assert r.status_code == 422, (body, r.text)
    assert api.c.get(f"/api/appliances/{sw['id']}").json()["ports"] == []

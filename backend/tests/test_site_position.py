"""A site's position is optional (#572): latitude and longitude are both set
or both null, on the row as it is stored — never one without the other."""

import pytest

PLACED = {"name": "site-a", "latitude": 45.0, "longitude": 9.0}


def _position(site: dict) -> tuple:
    return site["latitude"], site["longitude"]


def _incomplete(r) -> None:
    assert r.status_code == 422, r.text
    assert "site_position_incomplete" in r.text


@pytest.mark.parametrize("body", [{}, {"latitude": None, "longitude": None}])
def test_a_site_needs_no_position(user_client, body):
    r = user_client.post("/api/sites", json={"name": "site-a", **body})
    assert r.status_code == 201, r.text
    assert _position(r.json()) == (None, None)
    assert _position(user_client.get(f"/api/sites/{r.json()['id']}").json()) == (None, None)
    assert user_client.get("/api/sites/overview").status_code == 200


@pytest.mark.parametrize("body", [{"latitude": 45.0}, {"longitude": 9.0}, {"latitude": 0.0, "longitude": None}])
def test_one_coordinate_alone_is_refused_on_create(user_client, body):
    _incomplete(user_client.post("/api/sites", json={"name": "site-a", **body}))
    assert user_client.get("/api/sites").json() == []


def test_an_update_is_judged_on_the_resulting_row(user_client):
    site = user_client.post("/api/sites", json=PLACED).json()
    url = f"/api/sites/{site['id']}"

    # One coordinate of a placed site moves it.
    r = user_client.put(url, json={"latitude": 46.0})
    assert r.status_code == 200, r.text
    assert _position(r.json()) == (46.0, 9.0)

    # Clearing one alone would leave half a position.
    _incomplete(user_client.put(url, json={"longitude": None}))
    assert _position(user_client.get(url).json()) == (46.0, 9.0)

    # Both null removes it, and another field leaves it alone.
    r = user_client.put(url, json={"latitude": None, "longitude": None})
    assert r.status_code == 200, r.text
    assert _position(r.json()) == (None, None)
    r = user_client.put(url, json={"description": "warehouse"})
    assert _position(r.json()) == (None, None)

    # One alone on a site without a position, then both: 0 is a coordinate.
    _incomplete(user_client.put(url, json={"latitude": 0.0}))
    r = user_client.put(url, json={"latitude": 0.0, "longitude": 0.0})
    assert _position(r.json()) == (0.0, 0.0)


def test_no_position_round_trips(user_client):
    user_client.post("/api/sites", json=PLACED)
    user_client.post("/api/sites", json={"name": "site-b"})
    doc = user_client.get("/api/export").json()
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert {s["name"]: _position(s) for s in user_client.get("/api/sites").json()} == {
        "site-a": (45.0, 9.0), "site-b": (None, None),
    }


def test_an_import_with_half_a_position_is_refused_naming_the_site(user_client):
    user_client.post("/api/sites", json=PLACED)
    doc = user_client.get("/api/export").json()
    doc["sites"][0].pop("longitude")
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    assert "site-a" in r.text and "latitude and longitude" in r.text
    # Refused before anything was replaced.
    assert _position(user_client.get("/api/sites").json()[0]) == (45.0, 9.0)


def test_half_a_position_stored_around_the_api_still_reads(user_client):
    from sqlmodel import Session, text

    from dependencies import engine

    site = user_client.post("/api/sites", json=PLACED).json()
    with Session(engine) as session:
        session.execute(text("UPDATE site SET longitude = NULL"))
        session.commit()
    r = user_client.get(f"/api/sites/{site['id']}")
    assert r.status_code == 200, r.text
    assert _position(r.json()) == (45.0, None)

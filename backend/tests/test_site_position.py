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


# ------------------------------------------------------- region and zone (#717)

CLOUD = {"name": "cloud-a", "cloud": True, "region": "eu-north-9", "zone": "eu-north-9b"}


def _place(site):
    return site["region"], site["zone"]


@pytest.mark.parametrize("sent, stored", [
    ({}, (None, None)),
    ({"region": "eu-north-9"}, ("eu-north-9", None)),
    ({"zone": "eu-north-9b"}, (None, "eu-north-9b")),
    ({"region": " eu-north-9 ", "zone": "eu-north-9b"}, ("eu-north-9", "eu-north-9b")),
    ({"region": "", "zone": "   "}, (None, None)),
    ({"region": None, "zone": None}, (None, None)),
])
@pytest.mark.parametrize("cloud", [True, False])
def test_a_region_and_a_zone_are_each_optional_on_any_site(user_client, sent, stored, cloud):
    created = user_client.post("/api/sites", json={"name": "site-a", "cloud": cloud, **sent})
    assert created.status_code == 201 and _place(created.json()) == stored, created.text
    other = user_client.post("/api/sites", json={**CLOUD, "cloud": cloud}).json()
    # Omitted = unchanged, on an update.
    r = user_client.put(f"/api/sites/{other['id']}", json=sent)
    kept = tuple(new if key in sent else CLOUD[key] for key, new in zip(("region", "zone"), stored))
    assert r.status_code == 200 and _place(r.json()) == kept, r.text
    # Neither is a position: that is the two coordinates, never guessed at.
    assert _position(r.json()) == (None, None)


def test_a_region_too_long_is_refused(user_client):
    site = user_client.post("/api/sites", json=CLOUD).json()
    for field in ("region", "zone"):
        assert user_client.post("/api/sites", json={"name": "b", field: "x" * 1000}).status_code == 422
        assert user_client.put(f"/api/sites/{site['id']}", json={field: "x" * 1000}).status_code == 422


def test_a_site_no_longer_a_cloud_one_keeps_its_region(user_client):
    site = user_client.post("/api/sites", json=CLOUD).json()
    r = user_client.put(f"/api/sites/{site['id']}", json={"cloud": False})
    assert r.status_code == 200 and _place(r.json()) == ("eu-north-9", "eu-north-9b"), r.text


def test_a_region_goes_there_and_back_and_an_older_document_has_none(user_client):
    user_client.post("/api/sites", json=CLOUD)
    user_client.post("/api/sites", json=PLACED)
    doc = user_client.get("/api/export").json()
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert {s["name"]: _place(s) for s in user_client.get("/api/sites").json()} == {
        "cloud-a": ("eu-north-9", "eu-north-9b"), "site-a": (None, None),
    }
    for site in doc["sites"]:
        del site["region"], site["zone"]
    doc["sites"][1]["region"] = " "
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert {_place(s) for s in user_client.get("/api/sites").json()} == {(None, None)}

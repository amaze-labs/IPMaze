"""Input nobody can store is refused by name, never a 500 (#562)."""

import pytest

H = {"Content-Type": "application/json"}


def _doc(api, last_seen):
    o = api.c.post("/api/overlays", json={"name": "mesh", "provider": "x"}).json()
    r = api.c.post(f"/api/overlays/{o['id']}/members", json={"name": "phone", "last_seen": "2026-08-01T10:00:00+02:00"})
    assert r.status_code == 201, r.text
    doc = api.c.get("/api/export").json()
    assert doc["overlay_members"][0]["last_seen"]
    doc["overlay_members"][0]["last_seen"] = last_seen
    return doc


@pytest.mark.parametrize("value", ["yesterday", "2026-13-01T00:00:00Z", "0001-01-01T00:00:00+14:00", "9999-12-31T23:59:59-14:00"])
def test_an_import_refuses_a_last_seen_that_is_no_date(api, value):
    r = api.c.post("/api/import", json=_doc(api, value))
    assert r.status_code == 422, r.text
    assert "last_seen" in r.text


@pytest.mark.parametrize("value,stored", [
    ("2026-08-01T10:00:00+02:00", "2026-08-01T08:00:00Z"),
    ("2026-08-01T08:00:00", "2026-08-01T08:00:00Z"),
    ("", None),
    (None, None),
])
def test_an_import_keeps_a_last_seen_that_is_one(api, value, stored):
    r = api.c.post("/api/import", json=_doc(api, value))
    assert r.status_code == 200, r.text
    o = api.c.get("/api/overlays").json()[0]
    got = api.c.get(f"/api/overlays/{o['id']}/members").json()[0]["last_seen"]
    assert (got and got.replace("+00:00", "Z")) == stored


def test_a_member_refuses_a_last_seen_out_of_range(api):
    o = api.c.post("/api/overlays", json={"name": "mesh", "provider": "x"}).json()
    r = api.c.post(f"/api/overlays/{o['id']}/members", json={"name": "p", "last_seen": "0001-01-01T00:00:00+14:00"})
    assert r.status_code == 422, r.text


@pytest.mark.parametrize("body", [
    r'{"name": "\ud800", "latitude": 45, "longitude": 9}',
    r'{"name": "a", "latitude": "\ud800", "longitude": 9}',
    r'{"name": "a", "latitude": {"\udfff": 1}, "longitude": 9}',
    r'{"name": "a", "\ud800": 1}',
])
def test_half_a_surrogate_pair_is_a_422(api, body):
    r = api.c.post("/api/sites", headers=H, content=body)
    assert r.status_code == 422, r.text


def test_an_import_with_one_is_a_422(api):
    doc = _doc(api, None)
    doc["overlay_members"][0]["name"] = "@@"
    import json

    r = api.c.post("/api/import", headers=H, content=json.dumps(doc).replace("@@", r"\ud800"))
    assert r.status_code == 422, r.text


def test_a_path_that_is_no_file_name(tmp_path):
    from main import _spa_file

    (tmp_path / "logo.svg").write_text("x")
    assert _spa_file(tmp_path, "logo.svg").name == "logo.svg"
    assert _spa_file(tmp_path, "hosts/1") is None
    assert _spa_file(tmp_path, "") is None
    from api_errors import ApiError

    with pytest.raises(ApiError) as e:
        _spa_file(tmp_path, "../secret")
    assert e.value.status_code == 404
    # No file: the app's own page or a 404, as this Python's pathlib has it.
    for bad in ("\0", "a\0b", "x" * 5000, "\ud800"):
        try:
            assert _spa_file(tmp_path, bad) is None
        except ApiError as e:
            assert e.status_code == 404


def test_a_long_server_name_does_not_cost_the_measurement(api):
    site = api.site()
    r = api.c.post(f"/api/sites/{site['id']}/agent/report", json={
        "download_mbps": 900, "upload_mbps": 300, "server": "s" * 200, "isp": "i" * 121,
    })
    assert r.status_code in (200, 201), r.text
    assert (r.json()["server"], r.json()["isp"]) == ("s" * 120, "i" * 120)


def test_one_that_no_field_check_catches_is_a_422(client):
    r = client.post("/api/login", headers=H, content=r'{"username": "\ud800", "password": "\udfff"}')
    assert r.status_code in (401, 422), r.text
    r = client.post("/api/register", headers=H, content=r'{"username": "bob", "password": "long enough pass \ud800"}')
    assert r.status_code == 422, r.text

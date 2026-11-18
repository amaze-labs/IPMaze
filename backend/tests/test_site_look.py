"""A site's look is an emoji OR a photo, never both: create with both is a
422, an update that sets one clears the other, and the emoji must be exactly
one emoji grapheme. An import carrying both keeps the photo (a backup must
restore, never 422)."""

import base64

import pytest

# Magic bytes are all the validator sniffs — a real decoder never sees it.
JPEG = base64.b64encode(b"\xff\xd8\xff\xe0" + b"\x00" * 32).decode()
PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32).decode()


def _put(api, site_id, **body):
    return api.c.put(f"/api/sites/{site_id}", json=body)


def _site(api, site_id):
    r = api.c.get(f"/api/sites/{site_id}")
    assert r.status_code == 200, r.text
    return r.json()


def test_create_with_an_emoji(api):
    site = api.site(icon_emoji="🏠")
    assert site["icon_emoji"] == "🏠"
    assert site["image_base64"] is None


def test_create_without_a_look_stores_nothing(api):
    site = api.site()
    assert site["icon_emoji"] is None
    assert site["image_base64"] is None


def test_blank_emoji_is_stored_as_null(api):
    site = api.site(icon_emoji="   ")
    assert site["icon_emoji"] is None


def test_emoji_is_stripped(api):
    assert api.site(icon_emoji=" 🏢 ")["icon_emoji"] == "🏢"


def test_create_with_emoji_and_photo_is_422(api):
    r = api.c.post(
        "/api/sites",
        json={
            "name": "Home", "latitude": 45.0, "longitude": 9.0,
            "icon_emoji": "🏠", "image_base64": JPEG,
        },
    )
    assert r.status_code == 422, r.text


def test_setting_the_emoji_clears_the_photo(api):
    site = api.site(image_base64=JPEG)
    assert site["image_base64"] == JPEG
    r = _put(api, site["id"], icon_emoji="🏭")
    assert r.status_code == 200, r.text
    assert r.json()["icon_emoji"] == "🏭"
    assert r.json()["image_base64"] is None
    assert _site(api, site["id"])["image_base64"] is None


def test_setting_the_photo_clears_the_emoji(api):
    site = api.site(icon_emoji="🏭")
    r = _put(api, site["id"], image_base64=PNG)
    assert r.status_code == 200, r.text
    assert r.json()["image_base64"] == PNG
    assert r.json()["icon_emoji"] is None


def test_update_with_both_is_422_and_changes_nothing(api):
    site = api.site(icon_emoji="🏭")
    r = _put(api, site["id"], icon_emoji="🏠", image_base64=JPEG)
    assert r.status_code == 422, r.text
    after = _site(api, site["id"])
    assert after["icon_emoji"] == "🏭"
    assert after["image_base64"] is None


def test_update_without_look_fields_keeps_the_look(api):
    site = api.site(icon_emoji="🏭")
    r = _put(api, site["id"], name="Renamed")
    assert r.status_code == 200, r.text
    assert r.json()["icon_emoji"] == "🏭"


def test_clearing_both_goes_back_to_the_map(api):
    site = api.site(image_base64=JPEG)
    r = _put(api, site["id"], icon_emoji=None, image_base64=None)
    assert r.status_code == 200, r.text
    assert r.json()["icon_emoji"] is None
    assert r.json()["image_base64"] is None


@pytest.mark.parametrize(
    "value", ["ab", "🏠🏢", "1", "#", "a🏠", "🇮", "🇮🇹🇨🇭", "🏠 🏢", "👩‍", 5],
)
def test_invalid_emoji_is_422(api, value):
    r = api.c.post(
        "/api/sites",
        json={"name": "Home", "latitude": 45.0, "longitude": 9.0,
              "icon_emoji": value},
    )
    assert r.status_code == 422, r.text
    site = api.site("Other")
    assert _put(api, site["id"], icon_emoji=value).status_code == 422


@pytest.mark.parametrize(
    "value",
    [
        "🇮🇹",            # flag: two regional indicators
        "👩‍💻",      # ZWJ sequence
        "👍🏽",            # skin tone
        "🏗️",             # VS16
        "1️⃣",             # keycap
        "🏳️‍🌈",     # VS16 inside a ZWJ chain
        "🏴\U000e0067\U000e0062\U000e0065\U000e006e\U000e0067\U000e007f",
        "⚡",
    ],
)
def test_single_emoji_graphemes_are_accepted(api, value):
    assert api.site(icon_emoji=value)["icon_emoji"] == value


def test_export_import_round_trip_keeps_the_emoji(api, make_client):
    from tests.conftest import login, register

    api.site("Home", icon_emoji="👩‍💻")
    api.site("Office", image_base64=JPEG)
    doc = api.c.get("/api/export").json()
    by_name = {s["name"]: s for s in doc["sites"]}
    assert by_name["Home"]["icon_emoji"] == "👩‍💻"
    assert by_name["Office"]["icon_emoji"] is None

    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    sites = {s["name"]: s for s in other.get("/api/sites").json()}
    assert sites["Home"]["icon_emoji"] == "👩‍💻"
    assert sites["Home"]["image_base64"] is None
    assert sites["Office"]["image_base64"] == JPEG
    assert sites["Office"]["icon_emoji"] is None


def test_import_with_both_keeps_the_photo_and_drops_the_emoji(api):
    api.site("Home")
    doc = api.c.get("/api/export").json()
    doc["sites"][0]["icon_emoji"] = "🏠"
    doc["sites"][0]["image_base64"] = JPEG
    doc["sites"][0]["name"] = "Restored"
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    sites = {s["name"]: s for s in api.c.get("/api/sites").json()}
    assert sites["Restored"]["image_base64"] == JPEG
    assert sites["Restored"]["icon_emoji"] is None


def test_clearing_the_emoji_keeps_the_photo(api):
    site = api.site(image_base64=JPEG)
    r = _put(api, site["id"], icon_emoji=None)
    assert r.status_code == 200, r.text
    assert r.json()["image_base64"] == JPEG
    assert r.json()["icon_emoji"] is None


def test_import_drops_an_invalid_emoji(api):
    """Decoration is lenient on import: a value PUT would reject is stored
    as NULL rather than failing the whole restore."""
    api.site("Home")
    doc = api.c.get("/api/export").json()
    doc["sites"][0]["icon_emoji"] = "ab"
    doc["sites"][0]["name"] = "Restored"
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    sites = {s["name"]: s for s in api.c.get("/api/sites").json()}
    assert sites["Restored"]["icon_emoji"] is None


def test_a_backup_with_many_site_photos_restores(user_client):
    """Each photo at its cap: six of them are past the 2 MB body limit, and
    the import still takes the document (#396). Every other route doesn't."""
    import os

    photo = base64.b64encode(b"\xff\xd8\xff\xe0" + os.urandom(374_000)).decode()[:499_996]
    for i in range(6):
        r = user_client.post(
            "/api/sites",
            json={"name": f"site-{i}", "latitude": 45.0, "longitude": 9.0, "image_base64": photo},
        )
        assert r.status_code == 201, r.text
    doc = user_client.get("/api/export").content
    assert len(doc) > 2 * 1024 * 1024
    r = user_client.post("/api/import", content=doc, headers={"Content-Type": "application/json"})
    assert r.status_code == 200, r.text
    r = user_client.post("/api/sites", content=doc, headers={"Content-Type": "application/json"})
    assert r.status_code == 413

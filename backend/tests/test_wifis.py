"""Wifi password/security coherence.

A PSK with no encryption scheme is contradictory — and it made the join
QR code guess a `T:` value — while a security type with no passphrase
describes a network nobody can join from what we store. An Enterprise
(802.1X) type is the other way round: no shared password exists (#518).
Three shapes are accepted: a PSK type + its password, an Enterprise type
alone, or neither.
"""

from uuid import UUID

import pytest
from sqlmodel import Session, select

OPEN = {"ssid": "guest"}
SECURED = {"ssid": "home", "password": "hunter2hunter2", "security": "WPA3"}
ENTERPRISE = {"ssid": "corp", "security": "WPA2/WPA3-Enterprise"}


def _create(client, body):
    return client.post("/api/wifis", json=body)


def test_open_network_needs_neither(user_client):
    r = _create(user_client, OPEN)
    assert r.status_code == 201, r.text
    assert r.json()["password"] is None
    assert r.json()["security"] is None


def test_password_with_security_is_accepted(user_client):
    r = _create(user_client, SECURED)
    assert r.status_code == 201, r.text
    assert r.json()["security"] == "WPA3"


def test_password_without_security_is_rejected(user_client):
    r = _create(user_client, {"ssid": "home", "password": "hunter2hunter2"})
    assert r.status_code == 422
    assert "security is required" in r.text.lower()


def test_security_without_password_is_rejected(user_client):
    r = _create(user_client, {"ssid": "home", "security": "WPA2"})
    assert r.status_code == 422
    assert "password is required" in r.text.lower()


@pytest.mark.parametrize(
    "patch, expected",
    [
        # Clearing one half alone leaves the row contradictory …
        ({"password": None}, 422),
        ({"security": None}, 422),
        # … clearing both together is fine: it turns into an open network.
        ({"password": None, "security": None}, 200),
        # Unrelated edits keep working.
        ({"description": "kitchen AP"}, 200),
    ],
)
def test_update_is_checked_on_the_merged_row(user_client, patch, expected):
    wifi = _create(user_client, SECURED).json()
    r = user_client.put(f"/api/wifis/{wifi['id']}", json=patch)
    assert r.status_code == expected, r.text


def test_update_can_add_a_password_only_with_a_security_type(user_client):
    wifi = _create(user_client, OPEN).json()

    r = user_client.put(f"/api/wifis/{wifi['id']}", json={"password": "s3cret-passw0rd"})
    assert r.status_code == 422

    r = user_client.put(
        f"/api/wifis/{wifi['id']}",
        json={"password": "s3cret-passw0rd", "security": "WPA2"},
    )
    assert r.status_code == 200, r.text


def test_a_rejected_update_leaves_the_row_untouched(user_client):
    wifi = _create(user_client, SECURED).json()
    user_client.put(
        f"/api/wifis/{wifi['id']}",
        json={"description": "kitchen", "security": None},
    )
    after = user_client.get(f"/api/wifis/{wifi['id']}").json()
    assert after["security"] == "WPA3"
    assert after["description"] is None


def test_a_row_stored_before_the_rule_fails_on_its_next_edit(user_client):
    """Grandfathering: rows already in the contradictory state are left in
    the DB, but the first edit forces a fix — the scheme cannot be inferred
    from a stored passphrase, so no backfill is possible."""
    from dependencies import engine
    from models import Wifi

    wifi = _create(user_client, SECURED).json()
    with Session(engine) as s:  # bypass the API to recreate a legacy row
        row = s.exec(select(Wifi).where(Wifi.id == UUID(wifi["id"]))).one()
        row.security = None
        s.add(row)
        s.commit()

    r = user_client.put(f"/api/wifis/{wifi['id']}", json={"description": "legacy"})
    assert r.status_code == 422
    assert "security is required" in r.text.lower()

    r = user_client.put(f"/api/wifis/{wifi['id']}", json={"security": "WPA2"})
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("security", ["WPA2-Enterprise", "WPA3-Enterprise", "WPA2/WPA3-Enterprise"])
def test_enterprise_network_has_no_password(user_client, security):
    r = _create(user_client, {"ssid": "corp", "security": security})
    assert r.status_code == 201, r.text
    assert r.json()["security"] == security
    assert r.json()["password"] is None


def test_enterprise_network_refuses_a_password(user_client):
    r = _create(user_client, {**ENTERPRISE, "password": "hunter2hunter2"})
    assert r.status_code == 422
    assert r.json()["detail"][0]["type"] == "wifi_password_enterprise"


@pytest.mark.parametrize(
    "patch, expected",
    [
        # A PSK network turned Enterprise must drop its password with it …
        ({"security": "WPA3-Enterprise"}, 422),
        ({"security": "WPA3-Enterprise", "password": None}, 200),
    ],
)
def test_psk_to_enterprise_drops_the_password(user_client, patch, expected):
    wifi = _create(user_client, SECURED).json()
    r = user_client.put(f"/api/wifis/{wifi['id']}", json=patch)
    assert r.status_code == expected, r.text


def test_enterprise_to_psk_needs_a_password(user_client):
    wifi = _create(user_client, ENTERPRISE).json()
    r = user_client.put(f"/api/wifis/{wifi['id']}", json={"security": "WPA2"})
    assert r.status_code == 422
    r = user_client.put(f"/api/wifis/{wifi['id']}", json={"security": "WPA2", "password": "s3cret-passw0rd"})
    assert r.status_code == 200, r.text


def test_enterprise_network_imports_without_a_password(user_client):
    doc = user_client.get("/api/export").json()
    doc["wifis"] = [{"_ref": "w_0", **ENTERPRISE}]
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    (wifi,) = user_client.get("/api/wifis").json()
    assert wifi["security"] == "WPA2/WPA3-Enterprise"

    doc["wifis"] = [{"_ref": "w_0", **ENTERPRISE, "password": "hunter2hunter2"}]
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text

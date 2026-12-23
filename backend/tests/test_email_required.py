"""EMAIL_REQUIRED (#585): every local account carries an email — asked at
sign-up, changeable but not removable, and said in /api/auth/config. API
tokens and OIDC mode are untouched."""

import dataclasses

import pytest

import routers.users as users_router
from tests.conftest import PASSWORD, login, register

CODE = "email_required"


@pytest.fixture
def required(monkeypatch):
    monkeypatch.setattr(users_router, "EMAIL_REQUIRED", True)


def _oidc(monkeypatch):
    settings = type("S", (), {"button_label": "SSO", "profile_editing_enabled": True})()
    monkeypatch.setattr(
        users_router, "auth_config",
        dataclasses.replace(users_router.auth_config, mode="oidc", oidc=settings),
    )


def _signup(client, **extra):
    return client.post(
        "/api/register", json={"username": "alice", "password": PASSWORD, **extra}
    )


def _account(client, email=None) -> str:
    extra = {"email": email} if email else {}
    assert _signup(client, **extra).status_code == 200
    login(client, "alice")
    return client.get("/api/users/me").json()["id"]


def test_off_by_default(client):
    uid = _account(client, "alice@example.com")
    assert client.get("/api/auth/config").json()["email_required"] is False
    r = client.put(f"/api/users/{uid}", json={"email": None, "current_password": PASSWORD})
    assert r.status_code == 200 and r.json()["email"] is None
    register(client, "bob")


def test_config_says_it(client, required):
    assert client.get("/api/auth/config").json()["email_required"] is True


@pytest.mark.parametrize("extra", [{}, {"email": None}, {"email": ""}, {"email": "   "}])
def test_sign_up_needs_an_email(client, required, extra):
    r = _signup(client, **extra)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == CODE
    assert client.post("/api/login", json={"username": "alice", "password": PASSWORD}).status_code == 401


def test_sign_up_with_an_email(client, required):
    assert _signup(client, email="alice@example.com").status_code == 200


@pytest.mark.parametrize("blank", [None, "", "  "])
def test_an_email_cannot_be_removed(client, required, blank):
    uid = _account(client, "alice@example.com")
    r = client.put(f"/api/users/{uid}", json={"email": blank, "current_password": PASSWORD})
    assert r.status_code == 422, r.text
    assert r.json()["code"] == CODE
    assert client.get("/api/users/me").json()["email"] == "alice@example.com"


def test_an_email_can_be_changed(client, required):
    uid = _account(client, "alice@example.com")
    r = client.put(
        f"/api/users/{uid}", json={"email": "a@example.org", "current_password": PASSWORD}
    )
    assert r.status_code == 200 and r.json()["email"] == "a@example.org"


def test_an_account_without_one_still_saves_the_rest(client, monkeypatch):
    uid = _account(client)
    monkeypatch.setattr(users_router, "EMAIL_REQUIRED", True)
    r = client.put(f"/api/users/{uid}", json={"language": "it", "email": None})
    assert r.status_code == 200, r.text
    assert r.json()["language"] == "it"


def test_setting_one_keeps_the_rules(client, make_client, monkeypatch):
    uid = _account(client)
    token = client.post("/api/users/me/api-tokens", json={"name": "t", "scope": "read-write"}).json()["token"]
    monkeypatch.setattr(users_router, "EMAIL_REQUIRED", True)
    body = {"email": "alice@example.com"}
    assert client.put(f"/api/users/{uid}", json=body).json()["code"] == "current_password_required_email"
    script = make_client()
    script.headers["Authorization"] = f"Bearer {token}"
    r = script.put(f"/api/users/{uid}", json={**body, "current_password": PASSWORD})
    assert r.json()["code"] == "account_identity_browser_only"
    # The token itself keeps working without an email on the account.
    assert script.get("/api/users/me").status_code == 200
    assert script.get("/api/sites").status_code == 200
    r = client.put(f"/api/users/{uid}", json={**body, "current_password": PASSWORD})
    assert r.status_code == 200, r.text


def test_ignored_with_oidc(client, required, monkeypatch):
    uid = _account(client, "alice@example.com")
    _oidc(monkeypatch)
    assert client.get("/api/auth/config").json()["email_required"] is False
    r = client.put(f"/api/users/{uid}", json={"email": None, "current_password": PASSWORD})
    assert r.status_code == 200, r.text

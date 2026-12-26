"""Deleting your own account (#681): what goes with it and what stays, said
before anything is confirmed."""

from __future__ import annotations

import pytest

from tests._soft_authenticator import SoftAuthenticator, add_passkey
from tests.conftest import give_email, join, login, register
from tests.test_identity_proof import _change
from tests.test_mfa import _enrol
from tests.test_passkey_login import ES256, RP_ID, URL
from tests.test_password_reset import smtp as _smtp

DELETION = "/api/users/me/deletion"


@pytest.fixture
def mail(_smtp):  # noqa: F811
    """Mail is configured; what is sent ends up in this list."""
    return _smtp


@pytest.fixture
def no_mail(monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)


def _workspace(client, name: str) -> str:
    r = client.post("/api/tenants", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _member(make_client, admin, tenant_id: str, username: str, role: str):
    c = make_client()
    register(c, username)
    login(c, username)
    join(admin, c, tenant_id, username, role)
    return c


def _preview(client) -> dict:
    r = client.get(DELETION)
    assert r.status_code == 200, r.text
    return r.json()


def _fates(client) -> list[tuple]:
    return [
        (w["name"], w["outcome"], w["other_members"]) for w in _preview(client)["workspaces"]
    ]


def test_the_preview_says_what_goes_and_what_stays(user_client, make_client):
    _workspace(user_client, "solo")
    team, shared = _workspace(user_client, "team"), _workspace(user_client, "shared")
    bob = _member(make_client, user_client, team, "bob", "viewer")
    join(user_client, bob, shared, "bob", "admin")

    assert _fates(user_client) == [
        ("shared", "kept", 1), ("solo", "deleted", 0), ("team", "deleted", 1),
    ]
    assert {w["name"]: w["id"] for w in _preview(user_client)["workspaces"]}["team"] == team


def test_a_workspace_where_i_am_not_admin_is_kept(user_client, make_client):
    team = _workspace(user_client, "team")
    bob = _member(make_client, user_client, team, "bob", "manager")
    assert _fates(bob) == [("team", "kept", 1)]


def test_without_workspaces_there_is_nothing_to_list(user_client):
    assert _preview(user_client) == {"workspaces": [], "steps": ["password"]}


def test_the_preview_is_for_a_browser_session(user_client, make_client):
    r = user_client.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read"})
    assert r.status_code == 201, r.text
    r = make_client().get(DELETION, headers={"Authorization": f"Bearer {r.json()['token']}"})
    assert (r.status_code, r.json()["code"]) == (403, "account_delete_browser_only")


@pytest.mark.parametrize(
    ("factors", "steps"),
    [
        ((), ["password"]),
        (("totp",), ["password", "code"]),
        (("totp", "passkey"), ["password", "code"]),
        (("passkey",), ["password", "passkey"]),
    ],
)
def test_the_steps_follow_the_second_factor(user_client, no_mail, factors, steps):
    if "totp" in factors:
        _enrol(user_client)
    if "passkey" in factors:
        add_passkey("alice", SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL))
    assert _preview(user_client)["steps"] == steps


@pytest.mark.parametrize(
    ("confirmed", "steps"), [(True, ["password", "email"]), (False, ["password"])]
)
def test_only_a_confirmed_address_is_asked(user_client, mail, confirmed, steps):
    give_email("alice", "alice@example.com", confirmed=confirmed)
    assert _preview(user_client)["steps"] == steps


def test_every_step_together(user_client, mail):
    _enrol(user_client)
    give_email("alice", "alice@example.com")
    assert _preview(user_client)["steps"] == ["password", "code", "email"]


def test_an_account_without_a_password_types_its_username(user_client, mail):
    """An identity provider's account: its address was never confirmed here."""
    give_email("alice", "alice@example.com", confirmed=False)
    _change("alice", password_hash=None)
    assert _preview(user_client)["steps"] == ["username", "email"]


def test_an_account_without_a_password_or_mail(user_client, no_mail):
    give_email("alice", "alice@example.com", confirmed=False)
    _change("alice", password_hash=None)
    assert _preview(user_client)["steps"] == ["username"]


def test_a_factor_of_an_account_without_a_password_is_not_asked(user_client, no_mail):
    _enrol(user_client)
    _change("alice", password_hash=None)
    assert _preview(user_client)["steps"] == ["username"]

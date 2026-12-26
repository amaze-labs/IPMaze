"""Deleting your own account (#681): what goes with it and what stays, said
before anything is confirmed, then the deletion itself. The confirmations are
in `test_account_deletion_proof.py`."""

from __future__ import annotations

import pytest
from sqlmodel import Session, select

from dependencies import ACCESS_TOKEN_COOKIE, engine
from models import AuditEvent, Site, Tenant, User
from tests._soft_authenticator import SoftAuthenticator, add_passkey
from tests.conftest import (
    PASSWORD,
    delete_account,
    give_email,
    join,
    login,
    prove_deletion,
    register,
)
from tests.test_identity_proof import _change, _said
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
    seen = _preview(user_client)
    assert (seen["workspaces"], seen["steps"]) == ([], ["password"])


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


# ---------------------------------------------------------------------
# The deletion
# ---------------------------------------------------------------------

CHANGED = (409, "account_deletion_changed")


def _delete(client, workspace_ids=()):
    return client.request("DELETE", "/api/users/me", json={"workspace_ids": list(workspace_ids)})


def _site(client, name: str, tenant_id: str) -> None:
    r = client.post(
        "/api/sites", json={"name": name, "latitude": 45.0, "longitude": 9.0},
        headers={"X-Tenant-ID": tenant_id},
    )
    assert r.status_code == 201, r.text


def _rows(model) -> list:
    with Session(engine) as s:
        return s.exec(select(model)).all()


def test_a_workspace_without_another_admin_goes_with_the_account(user_client, make_client):
    team = _workspace(user_client, "team")
    bob = _member(make_client, user_client, team, "bob", "manager")
    _site(bob, "site-a", team)
    r = user_client.post(f"/api/tenants/{team}/tokens", json={"name": "agent", "role": "manager"})
    assert r.status_code == 201, r.text

    assert delete_account(user_client, [team]).status_code == 200
    assert bob.get("/api/tenants").json() == []
    assert _rows(Tenant) == _rows(Site) == []
    assert [u.username for u in _rows(User)] == ["bob"]


def test_a_workspace_with_another_admin_stays(user_client, make_client):
    team, solo = _workspace(user_client, "team"), _workspace(user_client, "solo")
    bob = _member(make_client, user_client, team, "bob", "admin")
    _site(user_client, "site-a", team)
    _site(user_client, "site-b", solo)

    assert delete_account(user_client, [solo]).status_code == 200
    assert [t["name"] for t in bob.get("/api/tenants").json()] == ["team"]
    assert [m["username"] for m in bob.get(f"/api/tenants/{team}/members").json()] == ["bob"]
    [site] = _rows(Site)
    assert (site.name, str(site.tenant_id), site.user_id) == ("site-a", team, None)


def test_a_manager_or_viewer_can_always_delete_the_account(user_client, make_client):
    team = _workspace(user_client, "team")
    for name, role in (("bob", "viewer"), ("carol", "manager")):
        member = _member(make_client, user_client, team, name, role)
        assert delete_account(member).status_code == 200
    assert [t.name for t in _rows(Tenant)] == ["team"]


def test_leaving_still_keeps_the_last_admin(user_client):
    team = _workspace(user_client, "team")
    me = user_client.get("/api/users/me").json()["id"]
    assert _said(user_client.delete(f"/api/tenants/{team}/members/{me}")) == (409, "last_admin")


@pytest.mark.parametrize("body", [None, {}, {"password": PASSWORD}])
def test_without_the_proof_nothing_goes(user_client, body):
    _workspace(user_client, "team")
    r = user_client.request("DELETE", "/api/users/me", json=body)
    assert _said(r) == (403, "account_deletion_proof_required")
    assert r.json()["params"] == {"step": "password"}
    assert user_client.get("/api/users/me").status_code == 200
    assert len(_rows(Tenant)) == 1


def test_a_factor_added_after_the_proof_is_asked_for(user_client, no_mail):
    prove_deletion(user_client)
    # On the row: turning it on in the app signs in again, which loses the proof.
    _change("alice", mfa_enabled=True)
    r = _delete(user_client)
    assert _said(r) == (403, "account_deletion_proof_required")
    assert r.json()["params"] == {"step": "code"}
    assert len(_rows(User)) == 1


def test_a_list_that_is_not_the_current_one_deletes_nothing(user_client, make_client):
    solo, shared = _workspace(user_client, "solo"), _workspace(user_client, "shared")
    _member(make_client, user_client, shared, "bob", "admin")
    prove_deletion(user_client)
    for wrong in ([], [shared], [solo, shared]):
        assert _said(_delete(user_client, wrong)) == CHANGED
    assert len(_rows(Tenant)) == len(_rows(User)) == 2
    # The confirmations still count.
    assert _delete(user_client, [solo]).status_code == 200


def test_the_session_ends_with_the_account(user_client, make_client):
    copied = user_client.cookies.get(ACCESS_TOKEN_COOKIE)
    r = delete_account(user_client)
    assert r.status_code == 200, r.text
    [expired] = [
        c for c in r.headers.get_list("set-cookie") if c.startswith(f"{ACCESS_TOKEN_COOKIE}=")
    ]
    assert "Max-Age=0" in expired
    other = make_client()
    other.cookies.set(ACCESS_TOKEN_COOKIE, copied)
    assert other.get("/api/users/me").status_code == 401


def test_the_deletion_is_audited_with_its_workspaces(user_client, make_client):
    team, shared = _workspace(user_client, "team"), _workspace(user_client, "shared")
    _member(make_client, user_client, shared, "bob", "admin")
    assert delete_account(user_client, [team]).status_code == 200
    [event] = [e for e in _rows(AuditEvent) if e.action == "user.delete"]
    assert (event.actor_label, event.actor_user_id, event.tenant_id) == ("alice", None, None)
    assert event.event_metadata == {"workspaces": [{"id": team, "name": "team"}]}

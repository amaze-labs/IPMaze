"""Workspace invitations (#304): sign up through an invitation link."""

from __future__ import annotations

import re

import pytest
from sqlmodel import Session, select

from dependencies import engine
from models import AuditEvent
from tests.conftest import PASSWORD, invite, login

LINK = "/api/invitations/link"


def _capture(monkeypatch):
    import mailer

    sent: list = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, text: sent.append((to, subject, text)))
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    return sent


def _token(sent) -> str:
    return re.search(r"/invite\?token=([\w-]+)", sent[-1][2]).group(1)


def _tenant(user_client) -> str:
    return user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]


def _members(client, tenant):
    return {m["username"]: m["role"] for m in client.get(f"/api/tenants/{tenant}/members").json()}


def _usernames() -> set[str]:
    from sqlmodel import Session, select

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        return set(s.exec(select(User.username)).all())


def _signup(client, token, username="nina", password=PASSWORD, **extra):
    return client.post(
        f"{LINK}/register",
        json={"token": token, "username": username, "password": password, **extra},
    )


def test_signup_through_the_link_joins_and_signs_in(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "manager")
    anon = make_client()
    r = _signup(anon, _token(sent))
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "nina" and r.json()["tenant_id"] == t
    me = anon.get("/api/users/me").json()
    assert me["username"] == "nina" and me["email"] == "new@example.com"
    assert _members(user_client, t)["nina"] == "manager"


def test_signup_works_with_registration_closed(user_client, make_client, monkeypatch):
    import routers.users as users_router

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    monkeypatch.setattr(users_router, "REGISTRATION_ENABLED", False)
    anon = make_client()
    plain = anon.post("/api/register", json={"username": "zed", "password": PASSWORD})
    assert plain.status_code == 403
    assert _signup(anon, _token(sent)).status_code == 200
    assert _members(user_client, t)["nina"] == "viewer"


def test_a_link_to_a_username_invitation_cannot_sign_up(user_client, make_client, monkeypatch):
    """A username invitation is for that account: its link never creates one."""
    sent = _capture(monkeypatch)
    bob = make_client()
    assert bob.post(
        "/api/register",
        json={"username": "bob", "password": PASSWORD, "email": "bob@example.com"},
    ).status_code == 200
    t = _tenant(user_client)
    invite(user_client, t, "bob", "viewer")
    token = _token(sent)
    anon = make_client()
    assert anon.post(f"{LINK}/lookup", json={"token": token}).json()["can_register"] is False
    r = _signup(anon, token)
    assert r.status_code == 400
    assert r.json()["detail"] == "This invitation can't create an account"
    assert _usernames() == {"alice", "bob"}


@pytest.mark.parametrize("squat_before", [True, False])
def test_a_squatter_on_the_address_cant_keep_its_owner_out(
    user_client, make_client, monkeypatch, squat_before
):
    """#410: an account that put the invitee's address on itself — before or
    after the invitation — neither gets it nor blocks the link's sign-up."""
    sent = _capture(monkeypatch)
    t = _tenant(user_client)

    def squat():
        other = make_client()
        assert other.post(
            "/api/register",
            json={"username": "mallory", "password": PASSWORD, "email": "New@Example.com"},
        ).status_code == 200
        return other

    mallory = squat() if squat_before else None
    invite(user_client, t, "new@example.com", "viewer")
    if mallory is None:
        mallory = squat()
    login(mallory, "mallory")
    assert mallory.get("/api/invitations").json() == []
    token = _token(sent)
    # #612: said first, since the account may be the invitee's own.
    r = _signup(make_client(), token)
    assert r.status_code == 409 and r.json()["code"] == "email_taken", r.text
    assert mallory.get("/api/users/me").json()["email"] == "new@example.com"
    nina = make_client()
    r = _signup(nina, token, take_email=True)
    assert r.status_code == 200, r.text
    assert nina.get("/api/users/me").json()["email"] == "new@example.com"
    assert mallory.get("/api/users/me").json()["email"] is None
    with Session(engine) as s:
        moved = s.exec(select(AuditEvent).where(AuditEvent.action == "user.email.change")).one()
    # Not signed as the account that lost it.
    assert (moved.actor_user_id, moved.actor_label, moved.target_label) == (None, "link holder", "mallory")
    assert _members(user_client, t)["nina"] == "viewer"
    assert "mallory" not in _members(user_client, t)


def test_short_password_is_refused_and_the_link_survives(
    user_client, make_client, monkeypatch
):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    token = _token(sent)
    anon = make_client()
    assert _signup(anon, token, password="short").status_code in (400, 422)
    assert anon.post(f"{LINK}/lookup", json={"token": token}).status_code == 200
    assert _signup(anon, token).status_code == 200


def test_taken_username_leaves_the_link_usable(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    token = _token(sent)
    anon = make_client()
    r = _signup(anon, token, username="alice")
    assert r.status_code == 400 and "Username already exists" in r.text
    assert _signup(anon, token).status_code == 200


def test_invalid_token_is_400_and_a_used_link_cannot_sign_up_twice(
    user_client, make_client, monkeypatch
):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    token = _token(sent)
    anon = make_client()
    assert _signup(anon, "nope").status_code == 400
    assert _signup(anon, token).status_code == 200
    assert _signup(make_client(), token, username="nina2").status_code == 400


def test_signup_is_404_in_oidc_mode(user_client, make_client, monkeypatch):
    from types import SimpleNamespace

    import routers.invitations as inv_router

    monkeypatch.setattr(inv_router, "auth_config", SimpleNamespace(mode="oidc"))
    assert _signup(make_client(), "whatever").status_code == 404


def test_signup_raced_by_another_claim_creates_no_account(
    user_client, make_client, monkeypatch
):
    """Two sign-ups on one link: the one that loses the claim leaves no
    account behind (#304)."""
    from sqlmodel import Session

    import invitations
    from dependencies import engine
    from models import TenantInvitation

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    original = invitations.live_by_token

    def vanish(*args, **kwargs):
        inv = original(*args, **kwargs)
        if inv is not None:
            with Session(engine) as side:
                side.delete(side.get(TenantInvitation, inv.id))
                side.commit()
        return inv

    monkeypatch.setattr(invitations, "live_by_token", vanish)
    r = _signup(make_client(), _token(sent))
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == "This invitation is invalid or has expired."
    assert _usernames() == {"alice"}
    assert set(_members(user_client, t)) == {"alice"}

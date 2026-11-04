"""Resolving what an admin typed into an invitation (#304)."""

from __future__ import annotations

from sqlmodel import Session

from dependencies import engine
from invitations import hash_token, new_token, resolve
from tests.conftest import PASSWORD


def _user(client, username, email):
    r = client.post(
        "/api/register",
        json={"username": username, "password": PASSWORD, "email": email},
    )
    assert r.status_code == 200, r.text


def _resolve(identifier, smtp):
    with Session(engine) as s:
        r = resolve(s, identifier, smtp)
        if r.invitee is not None:
            s.expunge(r.invitee)
        return r


def test_username_binds_the_account(client):
    _user(client, "alice", "alice@example.com")
    r = _resolve("alice", True)
    assert r.invitee.username == "alice"
    assert r.email == "alice@example.com"
    assert not r.signup_allowed


def test_username_without_smtp_sends_nothing(client):
    _user(client, "alice", "alice@example.com")
    r = _resolve("alice", False)
    assert r.invitee.username == "alice"
    assert r.email is None


def test_email_with_one_account_binds_it_any_case(client):
    _user(client, "alice", "alice@example.com")
    r = _resolve("Alice@Example.com", True)
    assert r.invitee.username == "alice"
    assert r.email == "alice@example.com"
    assert not r.signup_allowed


def test_email_shared_by_two_accounts_binds_nobody(client):
    _user(client, "alice", "shared@example.com")
    _user(client, "bob", "shared@example.com")
    r = _resolve("shared@example.com", True)
    assert r.invitee is None
    assert r.email == "shared@example.com"
    assert not r.signup_allowed


def test_unknown_email_allows_signup(client):
    r = _resolve("new@example.com", True)
    assert r.invitee is None
    assert r.email == "new@example.com"
    assert r.signup_allowed


def test_unknown_email_without_smtp(client):
    r = _resolve("new@example.com", False)
    assert r.invitee is None
    assert r.email is None
    assert r.signup_allowed


def test_unknown_username_is_nobody(client):
    r = _resolve("nobody", True)
    assert r.invitee is None
    assert r.email is None
    assert not r.signup_allowed


def test_hash_is_sha256_and_tokens_differ():
    t = new_token()
    assert len(hash_token(t)) == 64
    assert new_token() != t


def test_oidc_unknown_email_sends_nothing(client, monkeypatch):
    from types import SimpleNamespace

    import invitations

    monkeypatch.setattr(invitations, "auth_config", SimpleNamespace(mode="oidc"))
    r = _resolve("new@example.com", True)
    assert r.invitee is None
    assert r.email is None
    assert not r.signup_allowed


def test_oidc_existing_email_still_binds_and_sends(client, monkeypatch):
    from types import SimpleNamespace

    import invitations

    _user(client, "alice", "alice@example.com")
    monkeypatch.setattr(invitations, "auth_config", SimpleNamespace(mode="oidc"))
    r = _resolve("alice@example.com", True)
    assert r.invitee.username == "alice"
    assert r.email == "alice@example.com"
    assert not r.signup_allowed

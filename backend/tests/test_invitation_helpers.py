"""Resolving what an admin typed into an invitation (#304)."""

from __future__ import annotations

from sqlmodel import Session

from dependencies import engine
from api_errors import ApiError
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


def test_an_email_never_binds_the_account_that_carries_it(client):
    """#410: a profile email is unverified — anyone can put someone else's
    address on their account. The link goes to the address, unbound."""
    _user(client, "mallory", "alice@example.com")
    r = _resolve("Alice@Example.com", True)
    assert r.invitee is None
    assert r.email == "alice@example.com"
    assert r.signup_allowed


def test_an_email_shared_by_two_accounts_binds_nobody_either(client):
    _user(client, "alice", "shared@example.com")
    _user(client, "bob", "SHARED@example.com")
    r = _resolve("shared@example.com", True)
    assert r.invitee is None
    assert r.email == "shared@example.com"
    assert r.signup_allowed


def test_unknown_email_allows_signup(client):
    r = _resolve("new@example.com", True)
    assert r.invitee is None
    assert r.email == "new@example.com"
    assert r.signup_allowed


def test_an_email_without_smtp_is_refused_whoever_has_it(client):
    """No mail, no link: refused for a known and an unknown address alike,
    so the answer says nothing about the accounts."""
    _user(client, "mallory", "alice@example.com")
    for ident in ("alice@example.com", "new@example.com"):
        try:
            _resolve(ident, False)
        except ApiError as exc:
            assert exc.code == "invitation_email_needs_mail"
        else:
            raise AssertionError(f"{ident} resolved without mail")


def test_unknown_username_is_nobody(client):
    r = _resolve("nobody", True)
    assert r.invitee is None
    assert r.email is None
    assert not r.signup_allowed


def test_hash_is_sha256_and_tokens_differ():
    t = new_token()
    assert len(hash_token(t)) == 64
    assert new_token() != t


def test_oidc_an_email_is_a_link_without_signup(client, monkeypatch):
    """With SSO the link joins whoever signs in; accounts come from the
    provider, so it never creates one."""
    from types import SimpleNamespace

    import invitations

    _user(client, "alice", "alice@example.com")
    monkeypatch.setattr(invitations, "auth_config", SimpleNamespace(mode="oidc"))
    for ident in ("alice@example.com", "new@example.com"):
        r = _resolve(ident, True)
        assert r.invitee is None
        assert r.email == ident
        assert not r.signup_allowed

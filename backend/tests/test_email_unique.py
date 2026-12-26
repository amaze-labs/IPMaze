"""An email address is one local account's (#612), whatever its case: at
sign-up, in the profile and in the database. Accounts that shared one before
the rule keep signing in; the oldest holds it, the others need another."""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from dependencies import engine
from account_email import claim_own_email
from models import User, email_key
from tests.conftest import PASSWORD, give_email, login
from tests.test_password_reset import REQUEST, smtp  # noqa: F401

TEAM = "team@example.com"


def _signup(client, username, email=None):
    return client.post(
        "/api/register", json={"username": username, "password": PASSWORD, "email": email}
    )


def _signed_in(make_client, username, email=None):
    c = make_client()
    assert _signup(c, username).status_code == 200
    if email:
        give_email(username, email)
    login(c, username)
    return c, c.get("/api/users/me").json()["id"]


def _put_email(client, uid, email, **extra):
    return client.put(f"/api/users/{uid}", json={"email": email, "current_password": PASSWORD, **extra})


def _share(username, email):
    """What the migration leaves on the younger account of a shared address."""
    with engine.begin() as conn:
        conn.execute(text("UPDATE user SET email = :e, email_key = NULL WHERE username = :u"),
                     {"e": email, "u": username})


def _sso(email, **extra):
    with Session(engine) as s:
        user = User(username=f"sso-{uuid4().hex[:6]}", email=email, oidc_sub=uuid4().hex, **extra)
        s.add(user)
        s.commit()
        return user.id


@pytest.mark.parametrize("email", [TEAM, "TEAM@Example.com", f"  {TEAM} "])
def test_sign_up_refuses_a_taken_address(client, email):
    assert _signup(client, "alice", TEAM).status_code == 200
    r = _signup(client, "bob", email)
    assert r.status_code == 409 and r.json()["code"] == "email_taken", r.text
    assert client.post("/api/login", json={"username": "bob", "password": PASSWORD}).status_code == 401


def test_accounts_without_an_address_do_not_clash(client):
    for name in ("alice", "bob"):
        assert _signup(client, name).status_code == 200


def test_the_profile_refuses_a_taken_address(make_client):
    alice, alice_id = _signed_in(make_client, "alice", TEAM)
    bob, bob_id = _signed_in(make_client, "bob")
    r = _put_email(bob, bob_id, "Team@example.com")
    assert r.status_code == 409 and r.json()["code"] == "email_taken", r.text
    # Freed by a change or by a removal.
    assert _put_email(alice, alice_id, "alice@example.com").status_code == 200
    assert _put_email(bob, bob_id, TEAM).status_code == 200
    assert _put_email(bob, bob_id, None).status_code == 200
    assert _put_email(alice, alice_id, TEAM).status_code == 200


def test_a_wrong_password_does_not_say_who_has_it(make_client):
    _signed_in(make_client, "alice", TEAM)
    bob, bob_id = _signed_in(make_client, "bob")
    r = _put_email(bob, bob_id, TEAM, current_password="not the password at all")
    assert r.json()["code"] == "current_password_incorrect"


def test_the_database_refuses_it_too(client):
    """Two requests that both passed the check: only one row is written."""
    assert _signup(client, "alice", TEAM).status_code == 200
    with Session(engine) as s:
        s.add(User(username="bob", email=TEAM, password_hash="x"))
        with pytest.raises(IntegrityError):
            s.commit()


def test_deleting_the_account_frees_the_address(make_client):
    alice, _ = _signed_in(make_client, "alice", TEAM)
    r = alice.request("DELETE", "/api/users/me", json={"password": PASSWORD})
    assert r.status_code in (200, 204), r.text
    assert _signup(make_client(), "bob", TEAM).status_code == 200


def test_sso_accounts_are_left_out(client):
    _sso(TEAM)
    _sso(TEAM)
    assert _signup(client, "alice", TEAM).status_code == 200


def test_sso_sync_keeps_a_linked_account_off_a_taken_address(client, monkeypatch):
    """An account linked to a provider before #410 still has its password."""
    import dataclasses

    from routers import auth_oidc

    assert _signup(client, "alice", TEAM).status_code == 200
    uid = _sso("linked@example.com", password_hash="x")
    settings = type("S", (), {"profile_editing_enabled": False})()
    monkeypatch.setattr(auth_oidc, "auth_config",
                        dataclasses.replace(auth_oidc.auth_config, mode="oidc", oidc=settings))
    with Session(engine) as s:
        user = s.get(User, uid)
        auth_oidc._sync_oidc_profile(s, user, user.username, None, TEAM)
        s.commit()
        assert user.email == "linked@example.com"


def test_an_account_sharing_from_before(make_client):
    alice, alice_id = _signed_in(make_client, "alice", TEAM)
    bob, bob_id = _signed_in(make_client, "bob")
    _share("bob", TEAM)
    assert alice.get("/api/users/me").json()["email_shared"] is False
    assert bob.get("/api/users/me").json()["email_shared"] is True
    login(bob, "bob")
    # The rest of the profile still saves, the address resent or not.
    r = bob.put(f"/api/users/{bob_id}", json={"email": TEAM, "full_name": "Bob"})
    assert r.status_code == 200 and r.json()["email_shared"] is True, r.text
    # Confirming it is refused while the other account holds it...
    assert _put_email(bob, bob_id, TEAM).json()["code"] == "email_taken"
    assert _put_email(bob, bob_id, TEAM, current_password="wrong one").json()["code"] == "current_password_incorrect"
    # ...and it still counts for everyone else once that one moves away.
    assert _put_email(alice, alice_id, "alice@example.com").status_code == 200
    assert _signup(make_client(), "carol", TEAM).json()["code"] == "email_taken"
    r = _put_email(bob, bob_id, TEAM)
    assert r.status_code == 200 and r.json()["email_shared"] is False, r.text


def test_a_sharing_account_takes_another_address(make_client):
    _signed_in(make_client, "alice", TEAM)
    bob, bob_id = _signed_in(make_client, "bob")
    _share("bob", TEAM)
    r = _put_email(bob, bob_id, "bob@example.com")
    assert r.status_code == 200 and r.json()["email_shared"] is False, r.text


@pytest.mark.parametrize("stored, typed", [
    ("user@bücher.example", "User@xn--bcher-kva.example"),   # from before #434
    (" Pad@example.com ", "pad@example.com"),                 # from before the validation
])
@pytest.mark.parametrize("holds_key", [True, False])
def test_an_old_spelling_is_the_same_address(make_client, smtp, monkeypatch, stored, typed, holds_key):  # noqa: F811
    _signed_in(make_client, "alice", None)
    with engine.begin() as conn:
        conn.execute(text("UPDATE user SET email = :e, email_key = :k WHERE username = 'alice'"),
                     {"e": stored, "k": email_key(stored) if holds_key else None})
    with monkeypatch.context() as no_mail:
        no_mail.delenv("SMTP_HOST")
        r = _signup(make_client(), "bob", typed)
    assert r.status_code == 409 and r.json()["code"] == "email_taken", r.text
    make_client().post(REQUEST, json={"identifier": typed})
    assert _asked_for() == {"alice"}


def test_a_claim_loses_to_a_change_of_email(make_client):
    _, bob_id = _signed_in(make_client, "bob")
    _share("bob", TEAM)
    with Session(engine) as s:
        with engine.begin() as conn:
            conn.execute(text("UPDATE user SET email = 'new@example.com', email_key = 'new@example.com' "
                              "WHERE username = 'bob'"))
        assert claim_own_email(s, User(id=UUID(bob_id), email=TEAM, username="bob")) is False
        s.commit()
        assert s.exec(select(User.email_key).where(User.username == "bob")).one() == "new@example.com"


def _asked_for() -> set[str]:
    with Session(engine) as s:
        return set(s.exec(select(User.username).where(User.password_reset_token_hash.is_not(None))))


def test_recovery_by_email_is_one_link(make_client, smtp):  # noqa: F811
    for name in ("alice", "bob"):
        _signed_in(make_client, name, f"{name}@example.com")
    # The holder is the younger one here: the key decides, not the age.
    _share("alice", "bob@example.com")
    c = make_client()
    assert c.post(REQUEST, json={"identifier": "Bob@example.com"}).status_code == 200
    assert len(smtp) == 1 and _asked_for() == {"bob"}
    # By username the other one still gets its own.
    c.post(REQUEST, json={"identifier": "alice"})
    assert len(smtp) == 2 and _asked_for() == {"alice", "bob"}


@pytest.mark.parametrize("typed", ["user@xn--bcher-kva.example", "User@XN--bcher-kva.example"])
def test_recovery_finds_an_international_domain(make_client, smtp, typed):  # noqa: F811
    _signed_in(make_client, "alice", "user@xn--bcher-kva.example")
    make_client().post(REQUEST, json={"identifier": typed})
    assert len(smtp) == 1

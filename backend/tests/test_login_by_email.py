"""`POST /api/login` takes the account's email in place of its username. The
address is one local account's (#612), and nothing in the answer tells an
unknown one from a wrong password."""

import pytest
from sqlalchemy import text
from sqlmodel import Session, select

import rate_limit
from dependencies import engine
from models import AuditEvent
from tests.conftest import PASSWORD, give_email, register
from tests.test_email_unique import _share, _sso
from tests.test_password_reset import smtp  # noqa: F401

ALICE = "alice@example.com"


def _login(c, name, password=PASSWORD):
    return c.post("/api/login", json={"username": name, "password": password})


def _me(c):
    return c.get("/api/users/me").json()["username"]


def _rename(username, to):
    """A name from before `@` was refused."""
    with engine.begin() as conn:
        conn.execute(text("UPDATE user SET username = :t, username_key = :t WHERE username = :u"),
                     {"t": to, "u": username})


@pytest.fixture
def alice(client):
    register(client, "alice")
    give_email("alice", ALICE)
    return client


@pytest.mark.parametrize("typed", ["alice", ALICE, "Alice@Example.COM", f"  {ALICE} "])
def test_the_username_or_the_email(alice, typed):
    r = _login(alice, typed)
    assert r.status_code == 200, r.text
    assert _me(alice) == "alice"


def test_an_email_longer_than_a_username(client):
    long = f"{'a' * 60}@{'b' * 60}.example.com"
    register(client, "alice")
    give_email("alice", long)
    assert _login(client, long).status_code == 200


@pytest.mark.parametrize("typed", ["münchen@bücher.example", "münchen@xn--bcher-kva.example"])
def test_an_international_domain(client, typed):
    register(client, "alice")
    give_email("alice", "münchen@xn--bcher-kva.example")
    assert _login(client, typed).status_code == 200


def test_a_refusal_says_nothing(alice):
    wrong = _login(alice, ALICE, "not the password")
    assert wrong.status_code == 401
    for typed in ("nobody@example.com", "nobody", "@", "alice@", "a@b@example.com"):
        r = _login(alice, typed)
        assert (r.status_code, r.json()) == (401, wrong.json()), typed
    with Session(engine) as s:
        labels = [
            e.actor_label
            for e in s.exec(select(AuditEvent).where(AuditEvent.action == "auth.login.failed"))
        ]
    assert sorted(set(labels)) == ["alice", "unknown user"]


def test_an_address_waiting_for_its_link_does_not_sign_in(client, smtp):  # noqa: F811
    r = client.post("/api/register", json={"username": "alice", "password": PASSWORD, "email": ALICE})
    assert r.status_code == 200, r.text
    assert _login(client, ALICE).status_code == 401
    assert _login(client, "alice").status_code == 200


def test_a_shared_address_is_the_holder_s(alice):
    register(alice, "bob", "another good password")
    _share("bob", ALICE)
    assert _login(alice, ALICE, "another good password").status_code == 401
    assert _login(alice, ALICE).status_code == 200
    assert _me(alice) == "alice"


def test_a_sso_account_has_no_password_to_try(client):
    _sso("sso@example.com")
    assert _login(client, "sso@example.com").status_code == 401


def test_an_old_name_with_an_at_comes_first(alice):
    register(alice, "bob", "another good password")
    _rename("bob", ALICE)
    assert _login(alice, ALICE, "another good password").status_code == 200
    assert _me(alice) == ALICE
    assert _login(alice, ALICE).status_code == 401


def test_a_sso_name_does_not_hide_the_email(alice):
    _sso(None)
    with engine.begin() as conn:
        conn.execute(text("UPDATE user SET username = :e WHERE password_hash IS NULL"), {"e": ALICE})
    assert _login(alice, ALICE).status_code == 200
    assert _me(alice) == "alice"


def test_two_factor_still_asks_for_the_code(alice):
    with engine.begin() as conn:
        conn.execute(text("UPDATE user SET mfa_enabled = :on WHERE username = 'alice'"), {"on": True})
    r = _login(alice, ALICE)
    assert r.status_code == 200 and r.json()["mfa_required"] is True
    assert alice.get("/api/users/me").status_code == 401


def test_the_limit_is_the_address_s_and_not_the_username_s(alice, monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit, "login_ip_limiter", rate_limit.RateLimiter(100, 60.0))
    monkeypatch.setattr(rate_limit, "login_username_limiter", rate_limit.RateLimiter(5, 60.0))
    monkeypatch.setattr(rate_limit, "login_username_overflow_limiter", rate_limit.RateLimiter(0, 60.0))
    # However it is spelled, it is one address...
    for typed in (ALICE, "ALICE@example.com", f" {ALICE}", "Alice@Example.com", ALICE):
        assert _login(alice, typed, "not the password").status_code == 401
    assert _login(alice, ALICE).status_code == 429
    # ...and using it up doesn't say whose it is.
    assert _login(alice, "alice").status_code == 200

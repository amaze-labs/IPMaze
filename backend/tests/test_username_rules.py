"""Username rules (#472). A username used to be any 1–64 characters: `Alice`,
`alice` and `alice ` were three accounts (a look-alike could receive a
username invitation meant for someone else), a newline forged a line in the
text log, and a name with `@` could never be invited or reset by username
(it is read as an email). Now a typed username is trimmed, refuses control
characters and `@`, and is unique regardless of case (`User.username_key`)."""

from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlmodel import Session

from dependencies import engine
from models import User
from tests.conftest import PASSWORD, login, register


def _register(client, name):
    return client.post("/api/register", json={"username": name, "password": PASSWORD})


def test_a_username_differing_only_in_case_is_taken(client):
    register(client, "alice")
    for name in ("Alice", "ALICE", " alice ", "ａｌｉｃｅ"):
        r = _register(client, name)
        assert r.status_code == 400, (name, r.text)
        assert r.json()["code"] == "username_exists"


def test_a_username_is_trimmed(client):
    assert _register(client, "  bob  ").status_code == 200
    login(client, "bob")
    assert client.get("/api/users/me").json()["username"] == "bob"


@pytest.mark.parametrize("name", ["eve\nINFO forged", "e\rve", "eve\u2028x", "e\x00ve", "e\u200bve", "eve@example.com", "   "])
def test_a_username_refuses_control_characters_and_at(client, name):
    r = _register(client, name)
    assert r.status_code == 422, (repr(name), r.text)
    assert r.json()["detail"][0]["type"] == "username_invalid"


def test_renaming_follows_the_same_rules(user_client):
    me = user_client.get("/api/users/me").json()
    register(user_client, "carol")
    r = user_client.put(f"/api/users/{me['id']}", json={"username": "Carol"})
    assert r.status_code == 409 and r.json()["code"] == "username_taken"
    r = user_client.put(f"/api/users/{me['id']}", json={"username": "al@ice"})
    assert r.status_code == 422 and r.json()["code"] == "username_invalid"
    # Changing only the case of one's own name is allowed.
    r = user_client.put(f"/api/users/{me['id']}", json={"username": " Alice "})
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "Alice"


def test_an_unchanged_legacy_name_still_saves(user_client):
    """A name stored before the rules (here with `@`) is not refused while
    the account saves its profile without changing it."""
    me = user_client.get("/api/users/me").json()
    with Session(engine) as s:
        u = s.get(User, UUID(me["id"]))
        u.username = "alice@legacy"
        s.add(u)
        s.commit()
    r = user_client.put(f"/api/users/{me['id']}", json={"username": "alice@legacy", "full_name": "A"})
    assert r.status_code == 200, r.text


def test_a_legacy_duplicate_keeps_the_name_taken(client):
    """Two accounts from before the rule (`dave`, `Dave`): the migration gives
    the key to the oldest only. If that one renames, `DAVE` is still taken by
    the other."""
    register(client, "dave")
    # Written straight to the table, the way the migration left it.
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO user (id, username, password_hash, session_version, mfa_enabled,"
            " created_at, updated_at) VALUES (:id, 'Dave', 'x', 0, 0, :now, :now)"
        ), {"id": uuid4().hex, "now": datetime.now(timezone.utc).isoformat()})
    login(client, "dave")
    me = client.get("/api/users/me").json()
    assert client.put(f"/api/users/{me['id']}", json={"username": "david"}).status_code == 200
    r = _register(client, "DAVE")
    assert r.status_code == 400 and r.json()["code"] == "username_exists"


# ---- #481: the trim holds at sign-in and before the length bounds ---------

def _login(client, name, password=PASSWORD):
    return client.post("/api/login", json={"username": name, "password": password})


def _legacy_user(name: str, password: str) -> None:
    """An account whose name was stored before the rules, as typed."""
    from dependencies import get_password_hash

    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO user (id, username, password_hash, session_version, mfa_enabled,"
            " created_at, updated_at) VALUES (:id, :name, :hash, 0, 0, :now, :now)"
        ), {"id": uuid4().hex, "name": name, "hash": get_password_hash(password),
            "now": datetime.now(timezone.utc).isoformat()})


@pytest.mark.parametrize("typed", ["bob ", " bob", "  bob\t"])
def test_sign_in_drops_the_spaces_registration_dropped(client, typed):
    """Registered as `bob ` (a phone keyboard's trailing space), stored as
    `bob`: the password manager sends back what was typed."""
    assert _register(client, "bob ").status_code == 200
    r = _login(client, typed)
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "bob"


def test_sign_in_prefers_the_exact_name(client):
    """A name stored with its space before the rules still signs in, and is
    not mistaken for the trimmed one's account."""
    register(client, "erin")
    other = "another-long-password-for-the-legacy-one"
    _legacy_user("erin ", other)
    r = _login(client, "erin ", other)
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "erin "
    assert _login(client, "erin ", PASSWORD).status_code == 401
    assert _login(client, "erin", PASSWORD).status_code == 200


def test_spaces_do_not_buy_more_attempts_against_one_account(client, app, monkeypatch):
    """The per-username limit counts the trimmed name: `alice`, `alice ` and
    ` alice` are one budget, not three."""
    import rate_limit
    from fastapi.testclient import TestClient

    register(client, "alice")
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit, "login_ip_limiter", rate_limit.RateLimiter(100, 60.0))
    monkeypatch.setattr(rate_limit, "login_username_limiter", rate_limit.RateLimiter(3, 60.0))
    monkeypatch.setattr(rate_limit, "login_username_overflow_limiter", rate_limit.RateLimiter(0, 60.0))
    attacker = TestClient(app, client=("10.0.0.1", 50000))
    codes = [_login(attacker, name, "wrong-password").status_code
             for name in ("alice", "alice ", " alice", "alice  ")]
    assert codes == [401, 401, 401, 429]


def test_the_length_bounds_measure_the_trimmed_name(client, user_client):
    name = "n" * 64
    r = _register(client, name + " ")
    assert r.status_code == 200, r.text
    r = _register(client, "m" * 65)
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "string_too_long"
    r = _register(client, "")
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "string_too_short"
    # A rename too.
    me = user_client.get("/api/users/me").json()
    r = user_client.put(f"/api/users/{me['id']}", json={"username": " " + "r" * 64 + " "})
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "r" * 64

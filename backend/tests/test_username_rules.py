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

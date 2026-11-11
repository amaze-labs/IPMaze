"""#380: `User.last_login_at` records when a sign-in last completed.

Written where a NEW session is issued (password login without a second
factor, the MFA step, the OIDC callback, the invitation-link sign-up), never
where an existing one is re-issued (sliding refresh, password change,
enabling MFA), never by a failed or half-done login, and never shown or
accepted by the API."""

from __future__ import annotations

import ast
import pathlib
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone

import jwt

from tests.conftest import PASSWORD, invite, login, register
from tests.test_invitations_register import _capture, _signup, _tenant, _token
from tests.test_mfa import _code_for, _enrol, _password_step
from tests.test_migrations_keep_rows import _alembic, _insert

BACKEND = pathlib.Path(__file__).resolve().parent.parent
LONG_AGO = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)

# Every function that calls set_access_token_cookie, and whether it is a
# sign-in. A new caller fails test_every_session_cookie_is_classified until
# it is added here — and, if it IS a sign-in, calls mark_signed_in.
SIGN_INS = {
    ("routers/users.py", "login"),
    ("routers/mfa.py", "login_mfa"),
    ("routers/auth_oidc.py", "_oidc_callback_impl"),
    ("routers/invitations.py", "register_link"),
}
RE_ISSUES = {
    ("dependencies.py", "verify_jwt"),           # sliding-session refresh
    ("routers/users.py", "change_my_password"),  # new sv, same person
    ("routers/mfa.py", "mfa_enable"),            # new sv, same person
}


def _last_login(username: str):
    from sqlmodel import Session, select

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        return s.exec(select(User.last_login_at).where(User.username == username)).one()


def _set_last_login(username: str, value) -> None:
    from sqlmodel import Session, select

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        user.last_login_at = value
        s.add(user)
        s.commit()


def _just_now(value) -> bool:
    return value is not None and datetime.now(timezone.utc) - value < timedelta(seconds=30)


# --- Written by every sign-in ----------------------------------------------


def test_registering_is_not_a_sign_in_but_logging_in_is(client):
    register(client, "alice")
    assert _last_login("alice") is None
    login(client, "alice")
    assert _just_now(_last_login("alice"))


def test_failed_login_leaves_it_alone(client):
    register(client, "alice")
    r = client.post("/api/login", json={"username": "alice", "password": "wrong " + PASSWORD})
    assert r.status_code == 401
    assert _last_login("alice") is None


def test_mfa_login_counts_only_once_the_code_is_right(user_client, make_client):
    secret, _ = _enrol(user_client)
    _set_last_login("alice", LONG_AGO)
    c = make_client()
    assert _password_step(c).json()["mfa_required"] is True
    assert _last_login("alice") == LONG_AGO  # password alone: no session yet
    assert c.post("/api/login/mfa", json={"code": "000000"}).status_code == 401
    assert _last_login("alice") == LONG_AGO
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})
    assert r.status_code == 200, r.text
    assert _just_now(_last_login("alice"))


def test_signing_up_through_an_invitation_link_signs_in(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "manager")
    r = _signup(make_client(), _token(sent))
    assert r.status_code == 200, r.text
    assert _just_now(_last_login("nina"))


# --- Not written by a re-issued session ------------------------------------


def test_password_change_is_not_a_sign_in(user_client):
    _set_last_login("alice", LONG_AGO)
    r = user_client.post(
        "/api/users/me/password",
        json={"old_password": PASSWORD, "new_password": PASSWORD + " again"},
    )
    assert r.status_code == 200, r.text
    assert "access_token" in r.cookies  # the session WAS re-issued
    assert _last_login("alice") == LONG_AGO


def test_enabling_mfa_is_not_a_sign_in(user_client):
    _set_last_login("alice", LONG_AGO)
    _enrol(user_client)
    assert _last_login("alice") == LONG_AGO


def test_sliding_refresh_is_not_a_sign_in(user_client, make_client):
    from dependencies import ALGORITHM, SECRET_KEY

    me = user_client.get("/api/users/me").json()
    _set_last_login("alice", LONG_AGO)
    c = make_client()
    # A session past half its lifetime: the next request re-issues it.
    c.cookies.set("access_token", jwt.encode(
        {"user_id": me["id"], "username": "alice", "sv": 0,
         "exp": datetime.now(timezone.utc) + timedelta(seconds=60)},
        SECRET_KEY, algorithm=ALGORITHM,
    ))
    r = c.get("/api/users/me")
    assert r.status_code == 200, r.text
    assert "access_token" in r.cookies  # refreshed
    assert _last_login("alice") == LONG_AGO


# --- Not part of the API ----------------------------------------------------


def test_the_api_neither_shows_nor_accepts_it(user_client, app):
    assert "last_login_at" not in user_client.get("/api/users/me").json()
    schemas = app.openapi()["components"]["schemas"]
    assert not [name for name, s in schemas.items() if "last_login_at" in s.get("properties", {})]


# --- Every session cookie is classified ---------------------------------------


def _cookie_setters() -> set[tuple[str, str]]:
    """(file, function) for every function calling set_access_token_cookie."""
    found = set()
    for path in [BACKEND / "dependencies.py", *sorted((BACKEND / "routers").glob("*.py"))]:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for fn in ast.walk(tree):
            if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            calls = {
                n.func.id for n in ast.walk(fn)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            }
            if "set_access_token_cookie" in calls and fn.name != "set_access_token_cookie":
                found.add((str(path.relative_to(BACKEND)), fn.name, "mark_signed_in" in calls))
    return found


def test_every_session_cookie_is_classified():
    setters = _cookie_setters()
    assert {(f, n) for f, n, _ in setters} == SIGN_INS | RE_ISSUES
    for f, n, marks in setters:
        assert marks == ((f, n) in SIGN_INS), f"{f}:{n}"


# --- The migration starts from the audit log ---------------------------------


def test_migration_fills_it_from_the_audit_log(tmp_path):
    db = tmp_path / "last-login.db"
    _alembic(db, "upgrade", "d64e6281a4a1")  # the revision before #380

    con = sqlite3.connect(db)
    seen, unseen, failed = (uuid.uuid4().hex for _ in range(3))
    for uid, name in ((seen, "seen-probe"), (unseen, "unseen-probe"), (failed, "failed-probe")):
        _insert(con, "user", id=uid, username=name)
    for uid, action, at in (
        (seen, "auth.login.success", "2026-10-01 08:00:00.000000"),
        (seen, "auth.login.success", "2026-10-03 09:30:00.000000"),
        (seen, "auth.login.failed", "2026-10-05 10:00:00.000000"),
        (failed, "auth.login.failed", "2026-10-05 10:00:00.000000"),
    ):
        _insert(con, "audit_event", id=uuid.uuid4().hex, actor_user_id=uid, action=action,
                category="security", actor_label="probe", created_at=at)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    got = dict(con.execute('SELECT username, last_login_at FROM "user"').fetchall())
    con.close()
    assert got == {"seen-probe": "2026-10-03 09:30:00.000000", "unseen-probe": None, "failed-probe": None}

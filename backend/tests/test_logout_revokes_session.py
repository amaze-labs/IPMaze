"""Signing out ends THAT session on the server (#463). POST /api/logout used
to expire the cookie in the browser only: a copy of it taken before the
sign-out kept working until its `exp` (12 h by default). Logout now revokes
the session's own id (`jti`); the account's other sessions stay signed in —
"Sign out everywhere" is still the way to end them all."""

from datetime import datetime, timedelta, timezone

from sqlmodel import Session, select

from dependencies import ACCESS_TOKEN_COOKIE, decode_access_token, engine
from models import RevokedSession
from tests.conftest import login


def _replay(make_client, cookies):
    c = make_client()
    for k, v in cookies.items():
        c.cookies.set(k, v)
    return c


def test_a_copied_cookie_stops_working_after_sign_out(user_client, make_client):
    copied = dict(user_client.cookies)
    assert _replay(make_client, copied).get("/api/users/me").status_code == 200
    assert user_client.post("/api/logout").status_code == 200
    r = _replay(make_client, copied).get("/api/users/me")
    assert r.status_code == 401
    assert r.json()["code"] == "session_revoked"


def test_sign_out_leaves_the_other_sessions_signed_in(user_client, make_client):
    other = make_client()
    login(other, "alice")
    assert user_client.post("/api/logout").status_code == 200
    assert other.get("/api/users/me").status_code == 200


def test_each_session_has_its_own_id(user_client):
    token = user_client.cookies.get(ACCESS_TOKEN_COOKIE)
    jti = decode_access_token(token)["jti"]
    assert isinstance(jti, str) and len(jti) >= 22


def test_expired_revocations_are_pruned(user_client):
    with Session(engine) as s:
        s.add(RevokedSession(jti="old", expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
        s.commit()
    assert user_client.post("/api/logout").status_code == 200
    with Session(engine) as s:
        assert [r.jti for r in s.exec(select(RevokedSession)).all()] != ["old"]
        assert s.get(RevokedSession, "old") is None
        assert len(s.exec(select(RevokedSession)).all()) == 1

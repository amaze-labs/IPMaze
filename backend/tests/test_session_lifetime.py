"""A browser session lasts ACCESS_TOKEN_EXPIRE_SECONDS from sign-in and is
never renewed (#415): a refresh any caller can trigger would let a stolen
cookie live for ever. A password change signs every session out, the one
it was made from included."""

from __future__ import annotations

from dependencies import ACCESS_TOKEN_COOKIE
from datetime import datetime, timedelta, timezone

import jwt

from tests.conftest import PASSWORD, login


def _claims(client) -> dict:
    from dependencies import ALGORITHM, SECRET_KEY

    return jwt.decode(client.cookies.get(ACCESS_TOKEN_COOKIE), SECRET_KEY, algorithms=[ALGORITHM])


def _session_cookie(user_id: str, *, expires_in: timedelta, sv: int = 0) -> str:
    from dependencies import ALGORITHM, SECRET_KEY

    return jwt.encode(
        {"user_id": user_id, "username": "alice", "sv": sv,
         "exp": datetime.now(timezone.utc) + expires_in},
        SECRET_KEY, algorithm=ALGORITHM,
    )


def test_the_default_lifetime_is_twelve_hours(user_client):
    import dependencies

    assert dependencies.ACCESS_TOKEN_EXPIRE_SECONDS == 43200
    left = _claims(user_client)["exp"] - datetime.now(timezone.utc).timestamp()
    assert 43200 - 60 < left <= 43200


def test_a_session_about_to_expire_is_not_renewed(user_client, make_client):
    me = user_client.get("/api/users/me").json()
    c = make_client()
    c.cookies.set(ACCESS_TOKEN_COOKIE, _session_cookie(me["id"], expires_in=timedelta(seconds=30)))
    for _ in range(3):
        r = c.get("/api/users/me")
        assert r.status_code == 200, r.text
        assert ACCESS_TOKEN_COOKIE not in r.headers.get("set-cookie", "")


def test_an_expired_session_is_refused(user_client, make_client):
    me = user_client.get("/api/users/me").json()
    c = make_client()
    c.cookies.set(ACCESS_TOKEN_COOKIE, _session_cookie(me["id"], expires_in=timedelta(seconds=-1)))
    assert c.get("/api/users/me").status_code == 401


def test_a_password_change_signs_every_session_out(user_client, make_client):
    other = make_client()
    login(other, "alice")
    assert other.get("/api/users/me").status_code == 200

    r = user_client.post(
        "/api/users/me/password",
        json={"old_password": PASSWORD, "new_password": PASSWORD + " again"},
    )
    assert r.status_code == 200, r.text
    assert f'{ACCESS_TOKEN_COOKIE}=""' in r.headers["set-cookie"]     # this browser's cookie cleared
    for c in (user_client, other):
        assert c.get("/api/users/me").status_code == 401
    # The old cookie, replayed, is revoked too — not merely deleted.
    stale = make_client()
    stale.cookies.set(ACCESS_TOKEN_COOKIE, other.cookies.get(ACCESS_TOKEN_COOKIE) or "")
    assert stale.get("/api/users/me").status_code == 401

    fresh = make_client()
    login(fresh, "alice", PASSWORD + " again")
    assert fresh.get("/api/users/me").status_code == 200


def test_static_tokens_survive_a_password_change(user_client, make_client):
    token = user_client.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read"}
    ).json()["token"]
    user_client.post(
        "/api/users/me/password",
        json={"old_password": PASSWORD, "new_password": PASSWORD + " again"},
    )
    c = make_client()
    assert c.get("/api/users/me", headers={"Authorization": f"Bearer {token}"}).status_code == 200

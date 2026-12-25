"""The session cookie can't be tossed in by a sibling domain (#417).

Over HTTPS it is `__Host-ipmaze_session`, a name browsers accept only from
this host, Secure, Path=/ and without Domain. Over http (these tests, dev)
it is `ipmaze_session`. The pre-#417 `access_token` is never read and gets
expired; the session name sent twice is refused, whichever comes first.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from dependencies import ACCESS_TOKEN_COOKIE, LEGACY_SESSION_COOKIE
from tests.conftest import login, register

BACKEND = Path(__file__).resolve().parents[1]


def _token(client) -> str:
    return client.cookies.get(ACCESS_TOKEN_COOKIE)


def _anonymous_get(make_client, cookie_header: str):
    """GET /api/users/me with exactly this Cookie header and no cookie jar."""
    return make_client().get("/api/users/me", headers={"Cookie": cookie_header})


def test_login_sets_the_session_cookie_host_only(client):
    register(client, "alice")
    r = client.post("/api/login", json={"username": "alice", "password": "correct horse battery staple"})
    assert r.status_code == 200, r.text
    set_cookie = r.headers["set-cookie"]
    assert set_cookie.startswith(f"{ACCESS_TOKEN_COOKIE}=")
    assert "HttpOnly" in set_cookie and "Path=/" in set_cookie
    assert "Domain" not in set_cookie
    assert LEGACY_SESSION_COOKIE not in client.cookies


@pytest.mark.parametrize("victim_first", [True, False])
def test_the_session_name_twice_is_refused(user_client, make_client, victim_first):
    """A parent-domain copy arrives next to the real one: neither is trusted,
    whatever the order the browser sends them in."""
    good = _token(user_client)
    tossed = "attacker-session"
    pair = [f"{ACCESS_TOKEN_COOKIE}={good}", f"{ACCESS_TOKEN_COOKIE}={tossed}"]
    if not victim_first:
        pair.reverse()
    r = _anonymous_get(make_client, "; ".join(pair))
    assert r.status_code == 401
    assert r.json()["code"] == "session_cookie_ambiguous"


def test_two_valid_sessions_are_refused_too(user_client, make_client):
    """The attacker's own valid session (login swapping) is no better."""
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    header = f"{ACCESS_TOKEN_COOKIE}={_token(other)}; {ACCESS_TOKEN_COOKIE}={_token(user_client)}"
    r = _anonymous_get(make_client, header)
    assert r.status_code == 401
    assert r.json()["code"] == "session_cookie_ambiguous"


def test_a_malformed_injected_cookie_is_refused(user_client, make_client):
    header = f"{ACCESS_TOKEN_COOKIE}=%%%; {ACCESS_TOKEN_COOKIE}={_token(user_client)}"
    assert _anonymous_get(make_client, header).status_code == 401


def test_the_legacy_cookie_is_never_read_and_is_expired(user_client, make_client):
    """A valid JWT under the old name is not a session — and it is cleared."""
    r = _anonymous_get(make_client, f"{LEGACY_SESSION_COOKIE}={_token(user_client)}")
    assert r.status_code == 401
    assert r.json()["code"] == "not_authenticated"
    assert f'{LEGACY_SESSION_COOKIE}=""' in r.headers.get("set-cookie", "")


def test_a_legacy_cookie_next_to_the_session_cannot_override_it(user_client, make_client):
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    header = f"{LEGACY_SESSION_COOKIE}={_token(other)}; {ACCESS_TOKEN_COOKIE}={_token(user_client)}"
    r = _anonymous_get(make_client, header)
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "alice"
    assert f'{LEGACY_SESSION_COOKIE}=""' in r.headers.get("set-cookie", "")


def test_no_legacy_clearing_without_a_legacy_cookie(user_client):
    r = user_client.get("/api/users/me")
    assert r.status_code == 200
    assert LEGACY_SESSION_COOKIE not in r.headers.get("set-cookie", "")


@pytest.mark.parametrize("path", ["/api/logout", "/api/users/me/logout-all"])
def test_signing_out_expires_the_session_cookie(user_client, path):
    r = user_client.post(path)
    assert r.status_code == 200, r.text
    assert f'{ACCESS_TOKEN_COOKIE}=""' in r.headers["set-cookie"]
    assert user_client.get("/api/users/me").status_code == 401


_SECURE_PROBE = r"""
from fastapi import Response

import dependencies, mfa, passkeys
from routers import auth_oidc

print(dependencies.ACCESS_TOKEN_COOKIE)
print(auth_oidc.OIDC_STATE_COOKIE)
print(mfa.MFA_PENDING_COOKIE)
print(passkeys.CHALLENGE_COOKIE)
r = Response()
dependencies.set_access_token_cookie(r, "tok")
print(r.headers["set-cookie"])
r = Response()
dependencies.clear_access_token_cookie(r)
print(r.headers["set-cookie"])
r = Response()
mfa.clear_pending_cookie(r)
print(r.headers["set-cookie"])
"""


def test_over_https_the_names_carry_browser_enforced_prefixes(tmp_path):
    """COOKIE_SECURE=true is read at import: probed in a fresh interpreter."""
    env = {
        **os.environ,
        "COOKIE_SECURE": "true",
        "COOKIE_SAMESITE": "strict",
        "DATABASE_FILE": str(tmp_path / "probe.db"),
    }
    out = subprocess.run(
        [sys.executable, "-c", _SECURE_PROBE],
        cwd=BACKEND, env=env, capture_output=True, text=True, check=True,
    ).stdout.splitlines()
    session, oidc_state, mfa_pending, passkey, set_session, clear_session, clear_mfa = out
    assert session == "__Host-ipmaze_session"
    assert oidc_state == "__Host-ipmaze_oidc_state"
    # Their paths are narrower: `__Host-` needs Path=/, `__Secure-` doesn't.
    assert mfa_pending == "__Secure-ipmaze_mfa_pending"
    assert passkey == "__Secure-ipmaze_passkey"
    # What a browser needs to accept a `__Host-` cookie at all.
    for header in (set_session, clear_session):
        assert header.startswith("__Host-ipmaze_session=")
        assert "Secure" in header and "Path=/" in header and "Domain" not in header
    # An expiry without Secure would be ignored for a prefixed name.
    assert clear_mfa.startswith("__Secure-ipmaze_mfa_pending=") and "Secure" in clear_mfa

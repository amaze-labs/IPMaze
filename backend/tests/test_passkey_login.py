"""Signing in with a passkey (#663): no username, no password, no code. Every
refusal looks the same from outside, and a challenge works once."""

from __future__ import annotations

import ast
import dataclasses
import json
import logging
import pathlib
import threading
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from fastapi import Response
from sqlmodel import Session, select
from starlette.requests import Request
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

import passkeys
import rate_limit
from dependencies import (
    ACCESS_TOKEN_COOKIE,
    ALGORITHM,
    SECRET_KEY,
    create_access_token,
    decode_access_token,
    engine,
    verify_jwt,
)
from models import AuditEvent, UsedChallenge, User, UserPasskey
from passkeys import PasskeyRefused
from tests._soft_authenticator import SoftAuthenticator, add_passkey
from tests.conftest import PASSWORD, login, register
from tests.test_mfa import _code_for, _enrol, _password_step

URL = "https://ipam.example.com"
RP_ID = "ipam.example.com"
OPTIONS, ANSWER = "/api/login/passkey/options", "/api/login/passkey"
ES256 = -7


@pytest.fixture(autouse=True)
def _public_url(monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", URL)
    monkeypatch.delenv("PASSKEY_DISABLED_ALGORITHMS", raising=False)


@pytest.fixture
def authenticator(client) -> SoftAuthenticator:
    """The one with alice's passkey; `client` stays signed out."""
    register(client, "alice")
    found = SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
    add_passkey("alice", found)
    return found


def _options(c) -> dict:
    r = c.post(OPTIONS)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def _answer(c, credential):
    return c.post(ANSWER, json={"credential": credential})


def _sign_in(c, authenticator, **kw):
    return _answer(c, authenticator.get(_options(c), **kw))


def _refused(c, r) -> None:
    assert (r.status_code, r.json()["code"]) == (401, "passkey_login_failed"), r.text
    assert r.headers["cache-control"] == "no-store"
    assert ACCESS_TOKEN_COOKIE not in c.cookies


def _all(model) -> list:
    with Session(engine) as s:
        return list(s.exec(select(model)).all())


def _audit(action: str) -> list[AuditEvent]:
    """The events of that action, the oldest first."""
    with Session(engine) as s:
        return list(s.exec(
            select(AuditEvent).where(AuditEvent.action == action).order_by(AuditEvent.created_at)
        ).all())


def _user(username: str) -> User:
    with Session(engine) as s:
        return s.exec(select(User).where(User.username == username)).one()


# --- Signing in ---------------------------------------------------------------


@pytest.mark.parametrize("alg", [-49, -50, -48, -35, -257, ES256])
def test_a_passkey_signs_in_without_username_password_or_code(user_client, make_client, alg):
    _enrol(user_client)  # a second factor is on: still no code
    authenticator = SoftAuthenticator(alg, rp_id=RP_ID, origin=URL)
    passkey_id = add_passkey("alice", authenticator, backed_up=False)
    with Session(engine) as s:
        alice = s.get(User, _user("alice").id)
        alice.last_login_at = None
        s.add(alice)
        s.commit()

    c = make_client()
    r = _sign_in(c, authenticator, sign_count=4)
    assert r.status_code == 200, r.text
    assert r.json() == {"detail": "Logged in successfully", "username": "alice"}
    assert r.headers["cache-control"] == "no-store"
    assert c.get("/api/sites").status_code == 200
    assert decode_access_token(c.cookies[ACCESS_TOKEN_COOKIE])["how"] == "passkey"
    assert passkeys.CHALLENGE_COOKIE not in c.cookies

    now = datetime.now(timezone.utc)
    assert now - _user("alice").last_login_at < timedelta(seconds=30)
    with Session(engine) as s:
        row = s.get(UserPasskey, passkey_id)
        assert (row.sign_count, row.backed_up) == (4, True)
        assert now - row.last_used_at < timedelta(seconds=30)
    event = _audit("auth.login.success")[-1]
    assert (event.actor_label, event.event_metadata) == ("alice", {"method": "passkey"})
    assert _audit("auth.passkey.counter_not_increasing") == []


def test_the_options_name_nobody(client, authenticator):
    before = len(_all(AuditEvent))
    r = client.post(OPTIONS)
    options = r.json()
    assert not options.get("allowCredentials")
    assert options["userVerification"] == "required"
    assert options["rpId"] == RP_ID
    assert options["timeout"] == 300_000
    assert len(base64url_to_bytes(options["challenge"])) == 32
    assert options["challenge"] != _options(client)["challenge"]
    # The cookie outlives the challenge, so that a late answer can be told so.
    cookie = r.headers["set-cookie"]
    assert cookie.startswith(f"{passkeys.CHALLENGE_COOKIE}=")
    for attribute in ("HttpOnly", "Path=/api/login/passkey", "Max-Age=600"):
        assert attribute in cookie
    assert _all(UsedChallenge) == []
    assert len(_all(AuditEvent)) == before


# --- Refused ------------------------------------------------------------------

REASONS = {
    "no_uv": "user_verification",
    "other_origin": "origin",
    "other_rp_id": "rp_id",
    "old_address": "rp_id",
    "unknown_credential": "unknown_credential",
    "user_handle_of_another": "user_handle",
    "no_user_handle": "user_handle",
    "bad_signature": "signature",
    "algorithm_disabled": "algorithm",
    "another_challenge": "challenge",
    "register_challenge": "challenge",
    "forged_challenge": "challenge",
    "no_cookie": "challenge",
}


def _challenge(kind: str, user: User | None = None) -> tuple[bytes, str]:
    """The challenge and the cookie of a ceremony of this kind."""
    response = Response()
    challenge = passkeys.start_challenge(response, kind, user)
    return challenge, response.headers["set-cookie"].split("=", 1)[1].split(";", 1)[0]


def _put_cookie(c, value: str) -> None:
    c.cookies.clear()
    c.cookies.set(passkeys.CHALLENGE_COOKIE, value, path=ANSWER)


@pytest.mark.parametrize("case", list(REASONS))
def test_refused_with_one_answer(client, make_client, authenticator, monkeypatch, caplog, case):
    caplog.set_level(logging.DEBUG)
    register(make_client(), "bob")
    options, kw = _options(client), {}
    if case == "no_uv":
        kw["uv"] = False
    elif case == "other_origin":
        authenticator.origin = "https://ipam.example.net"
    elif case == "other_rp_id":
        authenticator.rp_id = "ipam.example.net"
    elif case == "old_address":
        with Session(engine) as s:
            row = s.exec(select(UserPasskey)).one()
            row.rp_id = "old.example.com"
            s.add(row)
            s.commit()
    elif case == "unknown_credential":
        kw["user_handle"] = authenticator.user_handle
        authenticator = SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
    elif case == "user_handle_of_another":
        kw["user_handle"] = _user("bob").id.bytes
    elif case == "bad_signature":
        real, authenticator = authenticator, SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
        authenticator.credential_id = real.credential_id
        authenticator.user_handle = real.user_handle
    elif case == "algorithm_disabled":
        monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", "ES256")
    elif case == "another_challenge":
        options["challenge"] = bytes_to_base64url(bytes(32))
    elif case == "register_challenge":
        challenge, cookie = _challenge("register", _user("alice"))
        options["challenge"] = bytes_to_base64url(challenge)
        _put_cookie(client, cookie)
    elif case == "forged_challenge":
        good = client.cookies[passkeys.CHALLENGE_COOKIE]
        claims = jwt.decode(good, SECRET_KEY, algorithms=[ALGORITHM])
        _put_cookie(client, jwt.encode(claims, "x" * 64, algorithm=ALGORITHM))
    elif case == "no_cookie":
        client.cookies.clear()

    credential = authenticator.get(options, **kw)
    if case == "no_user_handle":
        del credential["response"]["userHandle"]
    r = _answer(client, credential)
    _refused(client, r)
    assert "set-cookie" not in r.headers

    (event,) = _audit("auth.login.failed")
    assert event.event_metadata == {"method": "passkey", "reason": REASONS[case]}
    assert (event.actor_user_id, event.actor_label) == (None, "unknown user")
    assert _all(UserPasskey)[0].last_used_at is None
    # Neither who it was nor anything of the ceremony is written down.
    written = caplog.text + event.model_dump_json()
    for secret in ("alice", "bob", options["challenge"], credential["id"],
                   credential["response"]["signature"], str(_user("alice").id)):
        assert secret not in written


@pytest.mark.parametrize("reason,change", [
    ("malformed", lambda c: c.clear()),
    ("malformed", lambda c: c.update(id=7)),
    ("malformed", lambda c: c.update(rawId="é")),
    ("malformed", lambda c: c.update(type="password")),
    ("malformed", lambda c: c.update(response="text")),
    ("malformed", lambda c: c["response"].update(signature="A" * 1_000_000)),
    ("malformed", lambda c: c["response"].update(userHandle=["x"])),
    # Read only by the library, which refuses them.
    ("invalid", lambda c: c["response"].update(clientDataJSON=bytes_to_base64url(b"[" * 9_000))),
    ("invalid", lambda c: c["response"].update(clientDataJSON=bytes_to_base64url(b'{"type": "\xff"}'))),
    ("invalid", lambda c: c["response"].update(
        clientDataJSON=bytes_to_base64url(b'{"type": 1, "challenge": 2, "origin": 3}'))),
    ("invalid", lambda c: c["response"].update(authenticatorData="AAAA")),
    # Extensions said to be there (0x80), then nested without end.
    ("invalid", lambda c: c["response"].update(
        authenticatorData=bytes_to_base64url(bytes(32) + b"\x85" + bytes(4) + b"\x81" * 9_000))),
], ids=[
    "empty", "id_number", "raw_id_text", "type", "response_text", "long_field", "user_handle_list",
    "client_data_nested", "client_data_not_text", "client_data_types", "short_data", "nested_cbor",
])
def test_an_answer_that_makes_no_sense_is_refused_too(client, authenticator, reason, change):
    credential = authenticator.get(_options(client))
    change(credential)
    _refused(client, _answer(client, credential))
    (event,) = _audit("auth.login.failed")
    assert event.event_metadata["reason"] == reason


def test_an_answer_that_is_no_object_is_a_422(client):
    for body in ({}, {"credential": None}, {"credential": "text"}, {"credential": [1]}):
        assert client.post(ANSWER, json=body).status_code == 422


@pytest.mark.parametrize("mode,url,code", [
    ("local", "", "passkey_unavailable"),
    ("local", "http://ipam.example.com", "passkey_unavailable"),
    ("oidc", URL, "passkey_managed_by_idp"),
])
def test_where_passkeys_cannot_be_used(client, authenticator, monkeypatch, mode, url, code):
    options = _options(client)
    monkeypatch.setenv("PUBLIC_BASE_URL", url)
    monkeypatch.setattr(passkeys, "auth_config", dataclasses.replace(passkeys.auth_config, mode=mode))
    for r in (client.post(OPTIONS), _answer(client, authenticator.get(options))):
        assert (r.status_code, r.json()["code"]) == (403, code)
    assert ACCESS_TOKEN_COOKIE not in client.cookies


# --- One challenge, one answer ------------------------------------------------


def test_a_challenge_works_once(client, make_client, authenticator):
    options = _options(client)
    cookie = client.cookies[passkeys.CHALLENGE_COOKIE]
    right = authenticator.get(options)
    assert _answer(client, right).status_code == 200
    # A copy of the cookie and of the answer.
    copy = make_client()
    _put_cookie(copy, cookie)
    _refused(copy, _answer(copy, right))

    # A wrong answer uses it up too.
    other = make_client()
    options = _options(other)
    _refused(other, _answer(other, authenticator.get(options, uv=False)))
    _refused(other, _answer(other, authenticator.get(options)))
    assert [e.event_metadata["reason"] for e in _audit("auth.login.failed")] == [
        "challenge_used", "user_verification", "challenge_used",
    ]


def test_an_expired_challenge(client, authenticator, monkeypatch):
    monkeypatch.setattr(passkeys, "CHALLENGE_TTL_SECONDS", -1)
    r = _sign_in(client, authenticator)
    assert (r.status_code, r.json()["code"]) == (401, "passkey_challenge_expired")
    assert ACCESS_TOKEN_COOKIE not in client.cookies
    # Of another kind it is only a wrong one.
    _put_cookie(client, _challenge("register", _user("alice"))[1])
    _refused(client, _answer(client, {}))


def test_two_answers_at_once_open_one_session(client, make_client, authenticator):
    options = _options(client)
    cookie, right = client.cookies[passkeys.CHALLENGE_COOKIE], authenticator.get(options)
    clients, barrier, answers = [make_client() for _ in range(4)], threading.Barrier(4), []
    for c in clients:
        _put_cookie(c, cookie)

    def send(c):
        barrier.wait()
        answers.append(_answer(c, right))

    threads = [threading.Thread(target=send, args=(c,)) for c in clients]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert sorted(r.status_code for r in answers) == [200, 401, 401, 401]
    assert sum(ACCESS_TOKEN_COOKIE in c.cookies for c in clients) == 1
    assert {e.event_metadata["reason"] for e in _audit("auth.login.failed")} == {"challenge_used"}


def test_used_challenges_are_dropped_once_their_cookie_is_gone(client, authenticator):
    now = datetime.now(timezone.utc)
    with Session(engine) as s:
        s.add(UsedChallenge(jti="old", expires_at=now - timedelta(seconds=1)))
        s.add(UsedChallenge(jti="recent", expires_at=now + timedelta(seconds=60)))
        s.commit()
    assert _sign_in(client, authenticator).status_code == 200
    rows = {row.jti: row.expires_at for row in _all(UsedChallenge)}
    assert "old" not in rows and "recent" in rows and len(rows) == 2
    # Kept longer than the challenge itself can be answered.
    del rows["recent"]
    assert timedelta(seconds=590) < rows.popitem()[1] - now < timedelta(seconds=630)


def test_a_challenge_is_of_one_user_and_one_kind(client, make_client, authenticator):
    """What the ceremonies of a signed-in user rely on."""
    register(make_client(), "bob")
    alice, bob = _user("alice"), _user("bob")

    def take(cookie: str, kind: str, user: User | None) -> bytes:
        header = f"{passkeys.CHALLENGE_COOKIE}={cookie}".encode()
        request = Request({"type": "http", "headers": [(b"cookie", header)]})
        with Session(engine) as s:
            return passkeys.take_challenge(request, Response(), s, kind, user)

    challenge, cookie = _challenge("proof", alice)
    for kind, user in (("proof", bob), ("proof", None), ("register", alice), ("login", None)):
        with pytest.raises(PasskeyRefused, match="^challenge$"):
            take(cookie, kind, user)
    assert take(cookie, "proof", alice) == challenge
    with pytest.raises(PasskeyRefused, match="^challenge_used$"):
        take(cookie, "proof", alice)


def test_a_known_user_answers_with_their_own_passkey(client, make_client, authenticator):
    register(make_client(), "bob")
    challenge = bytes(range(32))
    credential = authenticator.get({"challenge": bytes_to_base64url(challenge)})
    with Session(engine) as s:
        with pytest.raises(PasskeyRefused, match="^unknown_credential$"):
            passkeys.check_assertion(s, credential, challenge, user=_user("bob"))
        # A security key may leave out the user handle when the site named
        # the passkeys it accepts.
        del credential["response"]["userHandle"]
        user, row = passkeys.check_assertion(s, credential, challenge, user=_user("alice"))
        assert (user.username, row.credential_id) == ("alice", authenticator.credential_id)


# --- The counter ----------------------------------------------------------------


@pytest.mark.parametrize("stored,sent,recorded", [
    (5, 5, True), (5, 3, True), (5, 0, True), (5, 6, False), (0, 0, False), (0, 1, False),
])
def test_a_counter_that_does_not_grow_signs_in_and_is_recorded(client, stored, sent, recorded):
    register(client, "alice")
    authenticator = SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
    passkey_id = add_passkey("alice", authenticator, sign_count=stored)
    assert _sign_in(client, authenticator, sign_count=sent).status_code == 200
    events = _audit("auth.passkey.counter_not_increasing")
    assert len(events) == recorded
    for event in events:
        assert event.actor_label == "alice" and event.target_id == str(passkey_id)
        assert event.event_metadata == {"stored": stored, "received": sent}
    assert _all(UserPasskey)[0].sign_count == sent


# --- The session ------------------------------------------------------------------


def test_the_challenge_cookie_is_never_a_session(client, make_client, authenticator):
    challenge = _challenge("login")[1]
    proof = _challenge("proof", _user("alice"))[1]
    for value in (challenge, proof):
        c = make_client()
        c.cookies.set(ACCESS_TOKEN_COOKIE, value)
        r = c.get("/api/sites")
        assert (r.status_code, r.json()["code"]) == (401, "invalid_token")


def _signed_in_with(cookie: str | None = None, token: str | None = None):
    """What `verify_jwt` leaves on the request, whose answer keeps its shape."""
    from fastapi.security import HTTPAuthorizationCredentials

    request = Request({"type": "http", "method": "GET", "headers": []})
    header = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token) if token else None
    with Session(engine) as s:
        assert set(verify_jwt(request, cookie, header, s)) == {"user_id", "username"}
    return request.state.signed_in_with


def test_password_and_mfa_sessions_do_not_say_passkey(user_client, make_client):
    assert _signed_in_with(user_client.cookies[ACCESS_TOKEN_COOKIE]) is None
    secret, _ = _enrol(user_client)
    assert _signed_in_with(user_client.cookies[ACCESS_TOKEN_COOKIE]) is None
    c = make_client()
    _password_step(c)
    assert c.post("/api/login/mfa", json={"code": _code_for(secret, 1)}).status_code == 200
    assert _signed_in_with(c.cookies[ACCESS_TOKEN_COOKIE]) is None


def test_only_the_exact_claim_says_passkey(user_client):
    alice = _user("alice")
    claims = passkeys.session_claims(alice, passkey=True)
    assert claims == {
        "user_id": alice.id, "username": "alice", "sv": alice.session_version, "how": "passkey",
    }
    assert "how" not in passkeys.session_claims(alice, passkey=False)
    assert _signed_in_with(create_access_token(claims)) == "passkey"
    for how in (True, "Passkey", "password", ["passkey"], None):
        assert _signed_in_with(create_access_token(claims | {"how": how})) is None


def test_an_api_token_is_no_passkey_session(client, authenticator):
    assert _sign_in(client, authenticator).status_code == 200
    r = client.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read"})
    assert r.status_code == 201, r.text
    cookie = client.cookies[ACCESS_TOKEN_COOKIE]
    assert _signed_in_with(cookie) == "passkey"
    assert _signed_in_with(cookie, r.json()["token"]) is None


def test_turning_mfa_on_keeps_how_the_session_was_opened(client, authenticator):
    """It re-issues the caller's own session: same person, same proof."""
    assert _sign_in(client, authenticator).status_code == 200
    before = client.cookies[ACCESS_TOKEN_COOKIE]
    # The password alone doesn't start it on an account with a passkey.
    proof = authenticator.get(client.post("/api/users/me/passkeys/proof-options").json())
    r = client.post("/api/users/me/mfa/setup", json={"passkey": proof})
    assert r.status_code == 200, r.text
    r = client.post("/api/users/me/mfa/enable", json={"code": _code_for(r.json()["secret"])})
    assert r.status_code == 200, r.text
    after = client.cookies[ACCESS_TOKEN_COOKIE]
    assert after != before
    assert _signed_in_with(after) == "passkey"


def test_every_caller_builds_its_claims_with_session_claims():
    """A literal dict would forget how the session was opened."""
    found = 0
    for path in (pathlib.Path(__file__).resolve().parents[1] / "routers").glob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not (isinstance(node, ast.Call) and getattr(node.func, "id", None) == "create_access_token"):
                continue
            found += 1
            claims = node.args[0]
            assert isinstance(claims, ast.Call) and claims.func.id == "session_claims", (
                f"{path.name}:{node.lineno}"
            )
    assert found >= 6


# --- Limits -----------------------------------------------------------------------


def test_too_many_attempts_from_one_address(client, authenticator, monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    for limiter in (rate_limit.passkey_options_limiter, rate_limit.passkey_login_limiter):
        monkeypatch.setattr(limiter, "_buckets", {})
    for _ in range(10):
        options = _options(client)
    r = client.post(OPTIONS)
    assert (r.status_code, r.json()["code"]) == (429, "rate_limited")
    assert int(r.headers["retry-after"]) > 0
    # The answers have their own ten.
    assert _answer(client, authenticator.get(options)).status_code == 200
    for _ in range(9):
        assert _answer(client, {}).status_code == 401
    assert _answer(client, {}).status_code == 429


def test_password_sign_in_is_untouched(client, authenticator):
    assert login(client, "alice", PASSWORD) == {
        "detail": "Logged in successfully", "username": "alice",
    }

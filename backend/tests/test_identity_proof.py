"""One rule for "prove it is you" before a way to sign in changes (#663): the
strongest proof the account has. The recovery codes are the account's, not
TOTP's."""

from __future__ import annotations

import dataclasses
import logging
import threading

import pytest
from fastapi import Response
from sqlmodel import Session, delete, select
from starlette.requests import Request
from webauthn.helpers import bytes_to_base64url

import mfa
import passkeys
import rate_limit
from api_errors import ApiError
from db_lock import hold_and_refresh
from dependencies import ACCESS_TOKEN_COOKIE, engine, get_password_hash
from identity_proof import (
    IdentityProof,
    drop_recovery_codes_if_unused,
    has_strong_factor,
    require_proof,
)
from models import UsedChallenge, User, UserPasskey
from tests._soft_authenticator import SoftAuthenticator, add_passkey
from tests.conftest import PASSWORD, login, register
from tests.test_mfa import _code_for, _enrol, _password_step, _race_first_call
from tests.test_mfa_encryption import KEY_A, KEY_B, use_keys  # noqa: F401
from tests.test_passkey_login import (  # noqa: F401
    ES256,
    RP_ID,
    URL,
    _audit,
    _public_url,
    _user,
)

PROOF_OPTIONS = "/api/users/me/passkeys/proof-options"
MFA = "/api/users/me/mfa"
WRONG = "not the password at all"

NOTHING_SENT = (403, "identity_proof_required")
FACTOR_MISSING = (403, "factor_proof_required")
WRONG_PASSWORD = (403, "mfa_password_incorrect")
WRONG_CODE = (403, "mfa_invalid_code")
WRONG_PASSKEY = (403, "passkey_proof_failed")


def _authenticator(username: str = "alice", **columns) -> SoftAuthenticator:
    """A new passkey of this account."""
    made = SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
    add_passkey(username, made, **columns)
    return made


def _change(username: str, **columns) -> None:
    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        for name, value in columns.items():
            setattr(user, name, value)
        s.add(user)
        s.commit()


def _give_codes(username: str = "alice") -> list[str]:
    """Recovery codes, as the first strong factor gives them."""
    codes = mfa.generate_recovery_codes()
    _change(username, mfa_recovery_codes=mfa.serialize_recovery_hashes(
        [mfa.hash_recovery_code(code) for code in codes]
    ))
    return codes


SESSION_OVER = (401, "session_revoked")
CHALLENGE_OVER = (401, "mfa_challenge_expired")
SIGN_OUT_EVERYWHERE = "/api/users/me/logout-all"
RESET_PASSWORD = "a different long password"


def _same_session(make_client, c):
    """Another client with this one's cookies."""
    copy = make_client()
    copy.cookies.update(c.cookies)
    return copy


def _ending(how: str, make_client, c):
    """What ends alice's session, to run in the middle of a request: a password
    reset, or a POST to the path `how`."""
    if how == "reset":
        return lambda: _change(
            "alice", password_hash=get_password_hash(RESET_PASSWORD),
            session_version=_user("alice").session_version + 1,
        )
    copy = _same_session(make_client, c)

    def end():
        assert copy.post(how).status_code == 200

    return end


def _right_after(monkeypatch, module, name: str, then) -> None:
    """Run `then` once `module.name` has returned for the first time."""
    original, ran = getattr(module, name), []

    def wrapper(*args, **kwargs):
        result = original(*args, **kwargs)
        if not ran:
            ran.append(True)
            then()
        return result

    monkeypatch.setattr(module, name, wrapper)


def _codes_left(username: str = "alice") -> int | None:
    raw = _user(username).mfa_recovery_codes
    return None if raw is None else len(mfa.load_recovery_hashes(raw))


def _answer(c, authenticator: SoftAuthenticator, **kw) -> dict:
    """The passkey's answer to a new challenge of the signed-in client."""
    r = c.post(PROOF_OPTIONS)
    assert r.status_code == 200, r.text
    return authenticator.get(r.json(), **kw)


def _said(r) -> tuple[int, str]:
    return r.status_code, r.json().get("code")


def _prove(username: str = "alice", **proof):
    """What `require_proof` makes of a proof without a passkey."""
    request = Request({"type": "http", "headers": []})
    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        request.state.session_token = passkeys.session_claims(user, passkey=False)
        try:
            method = require_proof(request, Response(), s, user, IdentityProof(**proof))
        except ApiError as refused:
            return refused.status_code, refused.code
        s.commit()
        return method


# --- Asking a passkey -----------------------------------------------------------


def test_the_options_name_only_the_callers_usable_passkeys(user_client, make_client, monkeypatch):
    register(make_client(), "bob")
    _authenticator("bob")
    first = _authenticator(transports='["internal", "hybrid", "not-a-transport"]')
    second = _authenticator()
    _authenticator(rp_id="old.example.com")
    _authenticator(algorithm=-257)
    monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", "RS256")

    r = user_client.post(PROOF_OPTIONS)
    assert r.status_code == 200, r.text
    options = r.json()
    named = {c["id"]: c for c in options["allowCredentials"]}
    assert named == {
        bytes_to_base64url(first.credential_id): {
            "id": bytes_to_base64url(first.credential_id), "type": "public-key",
            "transports": ["internal", "hybrid"],
        },
        bytes_to_base64url(second.credential_id): {
            "id": bytes_to_base64url(second.credential_id), "type": "public-key",
        },
    }
    assert (options["rpId"], options["userVerification"]) == (RP_ID, "required")
    assert options["timeout"] == 300_000
    cookie = r.headers["set-cookie"]
    assert cookie.startswith(f"{passkeys.CHALLENGE_COOKIE}=")
    assert "Path=/api/users/me;" in cookie and "HttpOnly" in cookie


def test_no_usable_passkey_to_ask(user_client):
    assert _said(user_client.post(PROOF_OPTIONS)) == (404, "passkey_not_found")
    _authenticator(rp_id="old.example.com")
    assert _said(user_client.post(PROOF_OPTIONS)) == (404, "passkey_not_found")


def test_who_cannot_ask_a_passkey(user_client, make_client, monkeypatch):
    _authenticator()
    assert make_client().post(PROOF_OPTIONS).status_code == 401
    token = user_client.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}
    ).json()["token"]
    script = make_client()
    script.headers["Authorization"] = f"Bearer {token}"
    assert _said(script.post(PROOF_OPTIONS)) == (403, "passkey_browser_only")

    with monkeypatch.context() as m:
        m.setenv("PUBLIC_BASE_URL", "")
        assert _said(user_client.post(PROOF_OPTIONS)) == (403, "passkey_unavailable")
    with monkeypatch.context() as m:
        m.setattr(passkeys, "auth_config", dataclasses.replace(passkeys.auth_config, mode="oidc"))
        assert _said(user_client.post(PROOF_OPTIONS)) == (403, "passkey_managed_by_idp")
    _change("alice", password_hash=None)
    assert _said(user_client.post(PROOF_OPTIONS)) == (403, "passkey_local_only")


def test_asking_and_proving_share_the_limit_of_the_settings(user_client, monkeypatch):
    _authenticator()
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit.mfa_manage_limiter, "_buckets", {})
    for _ in range(5):
        assert user_client.post(PROOF_OPTIONS).status_code == 200
        assert user_client.post(f"{MFA}/setup", json={"password": WRONG}).status_code == 403
    assert _said(user_client.post(PROOF_OPTIONS)) == (429, "rate_limited")
    assert user_client.post(f"{MFA}/setup", json={"password": PASSWORD}).status_code == 429


# --- The rule -------------------------------------------------------------------


def test_password_alone_is_enough_only_without_a_strong_factor(user_client):
    assert _prove(password=PASSWORD) == "password"
    # Nothing to check a code against: it is ignored.
    assert _prove(password=PASSWORD, code="000000") == "password"
    assert _prove(password=WRONG) == WRONG_PASSWORD
    assert _prove() == _prove(code="000000") == NOTHING_SENT

    _enrol(user_client)
    assert _prove(password=PASSWORD) == FACTOR_MISSING
    assert _prove(password=WRONG) == WRONG_PASSWORD


@pytest.mark.parametrize("columns", [{}, {"rp_id": "old.example.com"}])
def test_any_passkey_is_a_strong_factor(user_client, columns):
    """One made for the old address too: moving the installation must not
    make the password enough again."""
    _authenticator(**columns)
    codes = _give_codes()
    assert _prove(password=PASSWORD) == FACTOR_MISSING
    assert _prove(password=PASSWORD, code=codes[0]) == "recovery_code"


def test_password_and_totp__password_and_recovery_code__or_a_passkey_with_uv(user_client):
    secret, codes = _enrol(user_client)
    code = _code_for(secret, 1)
    assert _prove(password=PASSWORD, code=code) == "totp"
    assert _prove(password=PASSWORD, code=code) == WRONG_CODE
    assert _prove(password=PASSWORD, code=codes[0]) == "recovery_code"
    assert _prove(password=PASSWORD, code=codes[0]) == WRONG_CODE
    # A code without the password is one factor.
    assert _prove(code=codes[1]) == NOTHING_SENT
    assert _codes_left() == 9

    authenticator = _authenticator()
    new_codes = f"{MFA}/recovery-codes"
    no_uv = _answer(user_client, authenticator, uv=False)
    assert _said(user_client.post(new_codes, json={"passkey": no_uv})) == WRONG_PASSKEY
    right = _answer(user_client, authenticator, sign_count=3)
    cookie = user_client.cookies[passkeys.CHALLENGE_COOKIE]
    assert user_client.post(new_codes, json={"passkey": right}).status_code == 200
    assert passkeys.CHALLENGE_COOKIE not in user_client.cookies
    with Session(engine) as s:
        row = s.exec(select(UserPasskey)).one()
        assert row.sign_count == 3 and row.last_used_at is not None
    user_client.cookies.set(passkeys.CHALLENGE_COOKIE, cookie, path="/api/users/me")
    assert _said(user_client.post(new_codes, json={"passkey": right})) == WRONG_PASSKEY


def test_another_accounts_passkey_is_refused(user_client, make_client, caplog):
    caplog.set_level(logging.DEBUG)
    register(make_client(), "bob")
    bobs = _authenticator("bob")
    _authenticator()
    codes = _give_codes()
    answer = _answer(user_client, bobs)
    r = user_client.post(f"{MFA}/setup", json={"passkey": answer})
    assert _said(r) == WRONG_PASSKEY
    assert "unknown_credential" in caplog.text
    for secret in (answer["id"], answer["response"]["signature"]):
        assert secret not in caplog.text and secret not in r.text
    # A passkey decides alone: the right password and code don't make up for it.
    r = user_client.post(f"{MFA}/setup", json={
        "passkey": _answer(user_client, bobs), "password": PASSWORD, "code": codes[0],
    })
    assert _said(r) == WRONG_PASSKEY
    assert _codes_left() == 10 and _user("alice").mfa_secret is None


def test_only_a_challenge_asked_for_a_proof(user_client):
    authenticator = _authenticator()
    options = user_client.post("/api/login/passkey/options").json()
    value = user_client.cookies[passkeys.CHALLENGE_COOKIE]
    user_client.cookies.delete(passkeys.CHALLENGE_COOKIE)
    user_client.cookies.set(passkeys.CHALLENGE_COOKIE, value, path="/api/users/me")
    r = user_client.post(f"{MFA}/setup", json={"passkey": authenticator.get(options)})
    assert _said(r) == WRONG_PASSKEY
    user_client.cookies.delete(passkeys.CHALLENGE_COOKIE)
    for passkey in (authenticator.get(options), {}):
        r = user_client.post(f"{MFA}/setup", json={"passkey": passkey})
        assert _said(r) == WRONG_PASSKEY


def test_an_expired_challenge_does_not_look_like_signed_out(user_client, monkeypatch):
    """A 401 on a signed-in route sends the web app to the login (#455)."""
    authenticator = _authenticator()
    monkeypatch.setattr(passkeys, "CHALLENGE_TTL_SECONDS", -1)
    r = user_client.post(f"{MFA}/setup", json={"passkey": _answer(user_client, authenticator)})
    assert _said(r) == (403, "passkey_challenge_expired")


def test_a_wrong_password_with_a_right_code_spends_no_code(user_client):
    secret, codes = _enrol(user_client)
    totp = _code_for(secret, 1)
    for code in (totp, codes[0]):
        assert _prove(password=WRONG, code=code) == WRONG_PASSWORD
    assert _codes_left() == 10
    assert _prove(password=PASSWORD, code=totp) == "totp"
    assert _prove(password=PASSWORD, code=codes[0]) == "recovery_code"


def test_an_enrolment_left_halfway_proves_nothing(user_client):
    """Whoever started it with a stolen password has its codes."""
    secret = user_client.post(f"{MFA}/setup", json={"password": PASSWORD}).json()["secret"]
    _authenticator()
    _give_codes()
    code = _code_for(secret)
    assert _prove(password=PASSWORD, code=code) == WRONG_CODE
    assert _said(user_client.post(f"{MFA}/recovery-codes", json={"code": code})) == WRONG_CODE
    r = user_client.post(f"{MFA}/setup", json={"password": PASSWORD, "code": code})
    assert _said(r) == WRONG_CODE
    assert _user("alice").mfa_last_used_step is None and _codes_left() == 10


def test_wrong_codes_in_the_settings_do_not_lock_the_sign_in(user_client, monkeypatch):
    """Else a hijacked session could shut the owner out."""
    _enrol(user_client)
    counted = []
    monkeypatch.setattr(rate_limit.mfa_lockout, "failed", counted.append)
    disable = {"password": PASSWORD, "code": "abcdef"}
    assert _said(user_client.post(f"{MFA}/disable", json=disable)) == WRONG_CODE
    assert _said(user_client.post(f"{MFA}/disable", json=disable | {"code": "000000"})) == WRONG_CODE
    assert _said(user_client.post(f"{MFA}/recovery-codes", json={"code": "000000"})) == WRONG_CODE
    assert counted == []


# --- Turning TOTP on and off -----------------------------------------------------


def test_turning_totp_on_with_a_passkey_present_needs_the_passkey_or_a_recovery_code(user_client):
    authenticator = _authenticator()
    codes = _give_codes()
    setup = f"{MFA}/setup"
    assert _said(user_client.post(setup, json={"password": PASSWORD})) == FACTOR_MISSING
    assert _said(user_client.post(setup, json={})) == NOTHING_SENT
    assert _user("alice").mfa_secret is None

    r = user_client.post(setup, json={"password": PASSWORD, "code": codes[0]})
    assert r.status_code == 200, r.text
    by_code = r.json()["secret"]
    r = user_client.post(setup, json={"passkey": _answer(user_client, authenticator)})
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    assert secret != by_code

    # The account has its codes already: they stay, and are not shown again.
    r = user_client.post(f"{MFA}/enable", json={"code": _code_for(secret)})
    assert (r.status_code, r.json()) == (200, {"recovery_codes": []})
    assert _codes_left() == 9
    assert _prove(password=PASSWORD, code=codes[1]) == "recovery_code"


def test_turning_totp_on_gives_codes_to_an_account_that_has_none_left(user_client):
    authenticator = _authenticator()
    _change("alice", mfa_recovery_codes="[]")
    r = user_client.post(f"{MFA}/setup", json={"passkey": _answer(user_client, authenticator)})
    r = user_client.post(f"{MFA}/enable", json={"code": _code_for(r.json()["secret"])})
    assert len(r.json()["recovery_codes"]) == _codes_left() == 10


def test_turning_totp_on_while_the_last_passkey_goes_gives_codes(user_client, monkeypatch):
    """The codes went with that passkey after this request read the account:
    it must not say that they are still there."""
    secret = user_client.post(f"{MFA}/setup", json={"password": PASSWORD}).json()["secret"]
    _give_codes()
    monkeypatch.setattr(
        "routers.mfa.throttle_proofs", lambda user: _change(user.username, mfa_recovery_codes=None)
    )
    r = user_client.post(f"{MFA}/enable", json={"code": _code_for(secret)})
    assert len(r.json()["recovery_codes"]) == _codes_left() == 10


def test_turning_totp_off_keeps_the_recovery_codes_while_a_passkey_exists(user_client):
    _, codes = _enrol(user_client)
    authenticator = _authenticator()
    disable = f"{MFA}/disable"
    assert _said(user_client.post(disable, json={"password": PASSWORD})) == FACTOR_MISSING
    r = user_client.post(disable, json={"passkey": _answer(user_client, authenticator)})
    assert r.status_code == 200, r.text
    alice = _user("alice")
    assert (alice.mfa_enabled, alice.mfa_secret, alice.mfa_last_used_step) == (False, None, None)
    assert _codes_left() == 10
    assert _prove(password=PASSWORD, code=codes[0]) == "recovery_code"


def test_the_codes_go_with_the_last_strong_factor(user_client):
    _enrol(user_client)
    _authenticator()
    with Session(engine) as s:
        user = s.exec(select(User)).one()
        assert has_strong_factor(s, user)
        drop_recovery_codes_if_unused(s, user)
        s.commit()
        assert user.mfa_enabled and user.mfa_recovery_codes is not None
        # TOTP is turned off by another request after this one read the row.
        _change("alice", mfa_enabled=False)
        s.exec(delete(UserPasskey))
        drop_recovery_codes_if_unused(s, user)
        s.commit()
        assert not has_strong_factor(s, user)
    assert _codes_left() is None


# --- Recovery codes --------------------------------------------------------------


def test_new_recovery_codes_with_a_passkey(user_client):
    authenticator = _authenticator()
    old = _give_codes()
    # The password isn't needed, so a wrong one changes nothing.
    r = user_client.post(f"{MFA}/recovery-codes", json={
        "passkey": _answer(user_client, authenticator), "password": WRONG,
    })
    assert r.status_code == 200, r.text
    new = r.json()["recovery_codes"]
    assert len(new) == 10 and not set(new) & set(old)
    assert _prove(password=PASSWORD, code=old[0]) == WRONG_CODE
    assert _prove(password=PASSWORD, code=new[0]) == "recovery_code"


def test_a_recovery_code_never_makes_new_recovery_codes(user_client):
    url = f"{MFA}/recovery-codes"
    _authenticator()
    codes = _give_codes()

    def refused():
        for body in ({"code": codes[0]}, {"code": codes[0], "password": PASSWORD}):
            assert _said(user_client.post(url, json=body)) == WRONG_CODE
        assert _said(user_client.post(url, json={"password": PASSWORD})) == FACTOR_MISSING
        assert _said(user_client.post(url, json={})) == NOTHING_SENT
        assert _codes_left() == 10

    refused()
    with Session(engine) as s:
        s.exec(delete(UserPasskey))
        s.commit()
    _change("alice", mfa_recovery_codes=None)
    _, codes = _enrol(user_client)
    refused()


def test_reset_unreadable_keeps_the_codes_of_an_account_with_a_passkey(make_client, use_keys):  # noqa: F811
    use_keys(KEY_A)
    codes = {}
    for name in ("ann", "ben"):
        c = make_client()
        register(c, name)
        login(c, name)
        codes[name] = _enrol(c)[1]
    _authenticator("ann")
    use_keys(KEY_B)
    with Session(engine) as s:
        assert mfa.reset_unreadable(s) == 2
    assert not _user("ann").mfa_enabled and not _user("ben").mfa_enabled
    assert (_codes_left("ann"), _codes_left("ben")) == (10, None)
    assert _prove("ann", password=PASSWORD, code=codes["ann"][0]) == "recovery_code"


def test_the_status_counts_the_codes_of_a_passkey_only_account(user_client):
    _authenticator()
    _give_codes()
    assert user_client.get(MFA).json() == {
        "enabled": False, "enabled_at": None, "recovery_codes_remaining": 10,
    }


def test_an_account_without_passkeys_sees_no_change(user_client):
    url = f"{MFA}/recovery-codes"
    r = user_client.post(url, json={"code": "000000"})
    assert _said(r) == (409, "mfa_not_enabled")
    r = user_client.post(f"{MFA}/setup", json={"password": PASSWORD})
    assert set(r.json()) == {"secret", "otpauth_uri"}
    secret = r.json()["secret"]
    r = user_client.post(f"{MFA}/enable", json={"code": _code_for(secret, -1)})
    codes = r.json()["recovery_codes"]
    assert len(codes) == 10
    r = user_client.post(url, json={"code": _code_for(secret)})
    new = r.json()["recovery_codes"]
    assert r.status_code == 200 and len(new) == 10 and not set(new) & set(codes)
    r = user_client.post(f"{MFA}/disable", json={"password": PASSWORD, "code": _code_for(secret, 1)})
    assert (r.status_code, r.json()) == (200, {"detail": "Two-factor authentication disabled"})
    assert user_client.get(MFA).json() == {
        "enabled": False, "enabled_at": None, "recovery_codes_remaining": None,
    }
    assert _codes_left() is None
    with Session(engine) as s:
        assert s.exec(select(UsedChallenge)).all() == []


# --- Two requests at once ---------------------------------------------------------
# `_race_first_call`: another request changes the account right after this one
# looked at it. The proof is decided on the account as it is when it is held.


def _turn_totp_on(_result, u):
    u.mfa_enabled, u.mfa_last_used_step = True, 1


def _turn_totp_off(_result, u):
    u.mfa_enabled = False
    u.mfa_secret = u.mfa_last_used_step = u.mfa_recovery_codes = None


def test_totp_turned_on_during_the_password_check(user_client, monkeypatch):
    user_client.post(f"{MFA}/setup", json={"password": PASSWORD})
    before = _user("alice").mfa_secret
    _race_first_call(monkeypatch, "verify_password", _turn_totp_on)
    r = user_client.post(f"{MFA}/setup", json={"password": PASSWORD})
    assert _said(r) == FACTOR_MISSING
    alice = _user("alice")
    assert alice.mfa_enabled and alice.mfa_secret == before


def test_the_first_passkey_added_while_the_password_was_enough(user_client, monkeypatch):
    _race_first_call(monkeypatch, "has_strong_factor", lambda _result, _u: _authenticator())
    r = user_client.post(f"{MFA}/setup", json={"password": PASSWORD})
    assert _said(r) == FACTOR_MISSING
    assert _user("alice").mfa_secret is None


def test_a_code_sent_with_the_password_counts_once_a_factor_appears(user_client, monkeypatch):
    codes = _give_codes()
    _race_first_call(monkeypatch, "has_strong_factor", lambda _result, _u: _authenticator())
    assert _prove(password=PASSWORD, code=codes[0]) == "recovery_code"
    assert _codes_left() == 9


def test_the_password_changed_during_its_check(user_client, monkeypatch):
    """That change signs every session out, this one too."""
    def change(_result, u):
        u.password_hash = "another one"

    _race_first_call(monkeypatch, "verify_password", change)
    r = user_client.post(f"{MFA}/setup", json={"password": PASSWORD})
    assert _said(r) == WRONG_PASSWORD
    assert _user("alice").mfa_secret is None


def test_the_password_changed_while_a_code_is_checked_spends_no_code(user_client, monkeypatch):
    _, codes = _enrol(user_client)

    def change(_result, u):
        u.password_hash = "another one"

    _race_first_call(monkeypatch, "consume_recovery_code", change)
    r = user_client.post(f"{MFA}/disable", json={"password": PASSWORD, "code": codes[0]})
    assert _said(r) == WRONG_PASSWORD
    assert _user("alice").mfa_enabled and _codes_left() == 10


@pytest.mark.parametrize("on, path, refused", [
    (True, "setup", (409, "mfa_already_enabled_turn_off_first")),
    (False, "disable", (409, "mfa_not_enabled")),
])
def test_totp_turned_on_or_off_during_the_proof(user_client, monkeypatch, on, path, refused):
    """The proof is good, but there is nothing left to do: no code is spent."""
    _authenticator()
    codes = _give_codes()
    _change("alice", mfa_enabled=not on)

    def change(_result, u):
        u.mfa_enabled = on

    _race_first_call(monkeypatch, "consume_recovery_code", change)
    r = user_client.post(f"{MFA}/{path}", json={"password": PASSWORD, "code": codes[0]})
    assert _said(r) == refused
    assert _codes_left() == 10


def test_a_totp_of_a_secret_replaced_during_its_check(user_client, monkeypatch):
    secret, _ = _enrol(user_client)

    def replace(_step, u):
        u.mfa_secret = mfa.seal_secret(u.id, mfa.generate_secret())
        u.mfa_last_used_step = 1

    _race_first_call(monkeypatch, "verify_totp", replace)
    assert _prove(password=PASSWORD, code=_code_for(secret, 1)) == WRONG_CODE


def test_new_codes_while_totp_is_turned_off(user_client, monkeypatch):
    secret, _ = _enrol(user_client)
    with monkeypatch.context() as m:
        _race_first_call(m, "verify_totp", _turn_totp_off)
        r = user_client.post(f"{MFA}/recovery-codes", json={"code": _code_for(secret, 1)})
    assert _codes_left() is None
    assert _said(r) == WRONG_CODE
    # Codes left behind would come back here as an empty list: never shown.
    secret = user_client.post(f"{MFA}/setup", json={"password": PASSWORD}).json()["secret"]
    r = user_client.post(f"{MFA}/enable", json={"code": _code_for(secret)})
    assert len(r.json()["recovery_codes"]) == 10


def test_new_codes_while_the_last_passkey_goes(user_client, monkeypatch):
    """The removal waits for this request, then takes the new codes too."""
    authenticator = _authenticator()
    _give_codes()
    answer = _answer(user_client, authenticator)

    def remove_the_passkey():
        with Session(engine) as s:
            user = s.exec(select(User)).one()
            hold_and_refresh(s, user)  # before the passkey, like the route
            s.exec(delete(UserPasskey))
            drop_recovery_codes_if_unused(s, user)
            s.commit()

    removal = threading.Thread(target=remove_the_passkey)
    verify = passkeys.verify_authentication_response
    waited = []

    def while_verifying(**kwargs):
        removal.start()
        removal.join(1)
        waited.append(removal.is_alive())
        return verify(**kwargs)

    monkeypatch.setattr(passkeys, "verify_authentication_response", while_verifying)
    r = user_client.post(f"{MFA}/recovery-codes", json={"passkey": answer})
    removal.join(30)
    assert waited == [True]
    assert r.status_code == 200, r.text
    assert _codes_left() is None


# --- The session ends in the middle -----------------------------------------------


@pytest.mark.parametrize("how", ["reset", SIGN_OUT_EVERYWHERE, "/api/logout"])
@pytest.mark.parametrize("route,given", [
    ("setup", "password"),
    ("enable", "totp"),
    ("disable", "password+totp"),
    ("disable", "password+recovery"),
    ("disable", "passkey"),
    ("recovery-codes", "totp"),
    ("recovery-codes", "passkey"),
    ("options", "password"),
    ("options", "passkey"),
])
def test_nothing_changes_once_the_session_is_over(
    user_client, make_client, monkeypatch, how, route, given
):
    """`verify_jwt` accepted it, and it ended before the user's row was held."""
    import identity_proof
    import routers.mfa

    authenticator = _authenticator() if given == "passkey" else None
    if route == "enable":
        secret = user_client.post(f"{MFA}/setup", json={"password": PASSWORD}).json()["secret"]
        proof = {"code": _code_for(secret)}
    elif route in ("disable", "recovery-codes") and not authenticator:
        secret, codes = _enrol(user_client)
        proof = {"code": codes[0] if "recovery" in given else _code_for(secret, 1)}
    elif route == "disable":
        secret = user_client.post(
            f"{MFA}/setup", json={"passkey": _answer(user_client, authenticator)}
        ).json()["secret"]
        assert user_client.post(f"{MFA}/enable", json={"code": _code_for(secret)}).status_code == 200
        proof = {}
    else:
        proof = {}
    if "password" in given:
        proof["password"] = PASSWORD
    if authenticator:
        proof["passkey"] = _answer(user_client, authenticator)

    # The last step before the row is held.
    module, name = (
        (passkeys, "take_challenge") if authenticator
        else (identity_proof, "verify_password") if "password" in proof
        else (routers.mfa, "throttle_proofs")
    )
    _right_after(monkeypatch, module, name, _ending(how, make_client, user_client))
    own = {"password_hash", "session_version", "updated_at"}  # what ends it writes
    before = _user("alice").model_dump(exclude=own)
    path = "/api/users/me/passkeys/options" if route == "options" else f"{MFA}/{route}"
    r = user_client.post(path, json=proof)
    assert _said(r) == SESSION_OVER
    assert ACCESS_TOKEN_COOKIE not in r.headers.get("set-cookie", "")
    assert _user("alice").model_dump(exclude=own) == before
    assert _said(user_client.get("/api/users/me")) == SESSION_OVER


# --- The challenge ends in the middle of the two-factor step ------------------------


@pytest.mark.parametrize("given", ["recovery code", "totp"])
def test_the_challenge_is_judged_again_once_the_code_is_spent(
    user_client, make_client, monkeypatch, given
):
    """The version is the one on the row held. A refusal leaves nothing
    written: the same code still signs in."""
    import identity_proof

    secret, codes = _enrol(user_client)
    check, code = (
        ("verify_totp", _code_for(secret, 1)) if given == "totp"
        else ("consume_recovery_code", codes[0])
    )
    c = make_client()
    _password_step(c)
    own = {"password_hash", "session_version", "updated_at"}  # what the reset writes
    before = _user("alice").model_dump(exclude=own)
    signed_in, forgotten = len(_audit("auth.login.success")), []
    with monkeypatch.context() as m:
        m.setattr(rate_limit.mfa_lockout, "succeeded", forgotten.append)
        _right_after(m, identity_proof, check, _ending("reset", make_client, c))
        r = c.post("/api/login/mfa", json={"code": code})
    assert _said(r) == CHALLENGE_OVER
    assert ACCESS_TOKEN_COOKIE not in c.cookies
    assert _user("alice").model_dump(exclude=own) == before
    assert len(_audit("auth.login.success")) == signed_in and forgotten == []

    login(c, "alice", RESET_PASSWORD)
    assert c.post("/api/login/mfa", json={"code": code}).status_code == 200


def test_totp_turned_off_during_the_two_factor_step(user_client, make_client, monkeypatch):
    """The account has a passkey, so its recovery codes stay and this one is
    good: the challenge isn't."""
    import identity_proof

    _, codes = _enrol(user_client)
    proof = {"passkey": _answer(user_client, _authenticator())}
    c, off = make_client(), []
    _password_step(c)
    _right_after(monkeypatch, identity_proof, "consume_recovery_code", lambda: off.append(
        user_client.post(f"{MFA}/disable", json=proof).status_code
    ))
    r = c.post("/api/login/mfa", json={"code": codes[0]})
    assert off == [200] and _said(r) == CHALLENGE_OVER
    assert ACCESS_TOKEN_COOKIE not in c.cookies
    assert _codes_left() == 10

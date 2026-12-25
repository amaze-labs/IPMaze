"""Adding, naming and removing passkeys (#663): what is stored, what is
refused, and what happens to the sessions, the recovery codes and the TOTP
enrolment of the account."""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlmodel import insert
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

import mailer
import mfa
import passkeys
from dependencies import ACCESS_TOKEN_COOKIE, RequestSession, decode_access_token
from models import NAME_MAX, RevokedSession, UserPasskey
from tests._soft_authenticator import EDDSA, RS256, SoftAuthenticator
from tests.conftest import PASSWORD, give_email, invite, login, register
from tests.test_identity_proof import (
    CHALLENGE_OVER,
    FACTOR_MISSING,
    MFA,
    NOTHING_SENT,
    PROOF_OPTIONS,
    RESET_PASSWORD,
    SESSION_OVER,
    SIGN_OUT_EVERYWHERE,
    WRONG_PASSWORD,
    _answer,
    _authenticator,
    _change,
    _codes_left,
    _ending,
    _give_codes,
    _right_after,
    _said,
    _same_session,
)
from tests.test_invitations_register import _capture, _signup, _tenant, _token
from tests.test_mfa import _code_for, _enrol, _password_step, _race_first_call
from tests.test_passkey_login import (  # noqa: F401
    ES256,
    RP_ID,
    URL,
    _all,
    _audit,
    _public_url,
    _sign_in,
    _signed_in_with,
    _user,
)
from tests.test_password_reset import REQUEST as RESET
from tests.test_password_reset import smtp as _smtp

PASSKEYS = "/api/users/me/passkeys"
OPTIONS = f"{PASSKEYS}/options"

REFUSED = (422, "passkey_registration_failed")
NOT_FOUND = (404, "passkey_not_found")
WITH_PASSWORD = {"password": PASSWORD}


@pytest.fixture
def smtp(_smtp, monkeypatch):  # noqa: F811
    monkeypatch.setenv("PUBLIC_BASE_URL", URL)
    return _smtp


def _new(alg: int = ES256, **kw) -> SoftAuthenticator:
    return SoftAuthenticator(alg, **{"rp_id": RP_ID, "origin": URL} | kw)


def _options(c, proof: dict = WITH_PASSWORD) -> dict:
    r = c.post(OPTIONS, json=proof)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def _send(c, credential: dict, name: str = "Laptop"):
    return c.post(PASSKEYS, json={"name": name, "credential": credential})


def _add(c, authenticator: SoftAuthenticator, name: str = "Laptop", proof: dict = WITH_PASSWORD) -> dict:
    r = _send(c, authenticator.create(_options(c, proof)), name)
    assert r.status_code == 201, r.text
    return r.json()


def _remove(c, passkey_id, proof: dict):
    return c.post(f"{PASSKEYS}/{passkey_id}/remove", json=proof)


def _names() -> list[str]:
    return [row.name for row in _all(UserPasskey)]


def _another_browser(make_client, username: str = "alice"):
    c = make_client()
    login(c, username)
    return c


# --- Add, list, rename, remove ----------------------------------------------------


def test_add_list_rename_remove(user_client):
    assert user_client.get(PASSKEYS).json() == []
    options = _options(user_client)
    alice = _user("alice")
    assert options["rp"]["id"] == RP_ID
    assert base64url_to_bytes(options["user"]["id"]) == alice.id.bytes
    assert options["user"]["name"] == "alice"
    assert [p["alg"] for p in options["pubKeyCredParams"]] == [-49, -50, -48, -35, -257, -7]
    assert options["attestation"] == "none" and options["timeout"] == 300_000
    assert options["authenticatorSelection"] | {
        "residentKey": "required", "requireResidentKey": True, "userVerification": "required",
    } == options["authenticatorSelection"]
    assert options["excludeCredentials"] == []
    assert len(base64url_to_bytes(options["challenge"])) == 32

    authenticator = _new()
    r = _send(user_client, authenticator.create(options), "  Laptop ")
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    assert len(r.json()["recovery_codes"]) == 10
    made = r.json()["passkey"]
    row = _all(UserPasskey)[0]
    assert made == {
        "id": str(row.id), "name": "Laptop", "algorithm": ES256, "created_at": made["created_at"],
        "last_used_at": None, "backed_up": True, "usable": True, "unusable_reason": None,
    }
    assert (row.user_id, row.credential_id) == (alice.id, authenticator.credential_id)
    assert (row.rp_id, row.sign_count, row.transports) == (RP_ID, 0, '["internal", "hybrid"]')
    assert row.backup_eligible and row.backed_up
    # It signs in.
    options = user_client.post("/api/login/passkey/options").json()
    r = user_client.post("/api/login/passkey", json={"credential": authenticator.get(options)})
    assert r.status_code == 200, r.text

    r = user_client.get(PASSKEYS)
    listed = r.json()[0]
    assert listed.pop("last_used_at") is not None
    assert listed == {k: v for k, v in made.items() if k != "last_used_at"}
    for secret in (row.credential_id, row.public_key):
        assert bytes_to_base64url(secret) not in r.text

    r = user_client.patch(f"{PASSKEYS}/{row.id}", json={"name": " Work laptop "})
    assert (r.status_code, r.json()["name"]) == (200, "Work laptop"), r.text
    assert _names() == ["Work laptop"]

    r = _remove(user_client, row.id, {"passkey": _answer(user_client, authenticator)})
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"detail"}
    assert user_client.get(PASSKEYS).json() == []

    # The audit log names it by its row id.
    for action, more in (
        ("added", {"name": "Laptop"}),
        ("renamed", {"name": "Work laptop", "previous_name": "Laptop"}),
        ("removed", {"name": "Work laptop"}),
    ):
        (event,) = _audit(f"auth.passkey.{action}")
        assert (event.actor_user_id, event.actor_label) == (alice.id, "alice")
        assert event.event_metadata == {"passkey_id": str(row.id)} | more


@pytest.mark.parametrize("alg", [-49, -50, -48, -35, -257, ES256])
def test_the_algorithm_stored_is_the_keys_own(user_client, alg):
    assert _add(user_client, _new(alg))["passkey"]["algorithm"] == alg
    assert _all(UserPasskey)[0].algorithm == alg


@pytest.mark.parametrize("name", ["", "   ", "x" * (NAME_MAX + 1), "a\nb", "a\x00b", "a\u2028b", None])
def test_a_name_is_checked(user_client, name):
    r = _send(user_client, _new().create(_options(user_client)), name)
    assert r.status_code == 422, r.text
    passkey_id = _add(user_client, _new())["passkey"]["id"]
    assert user_client.patch(f"{PASSKEYS}/{passkey_id}", json={"name": name}).status_code == 422
    assert _names() == ["Laptop"]


def test_the_name_is_measured_once_trimmed(user_client):
    longest = "x" * NAME_MAX
    assert _add(user_client, _new(), f"  {longest}  ")["passkey"]["name"] == longest


@pytest.mark.parametrize("sent,stored", [
    (["usb", "carrier-pigeon", "usb", 7, ["nfc"], None], '["usb"]'),
    (["internal"] * 5000 + ["x" * 5000], '["internal"]'),
    ([], None),
    ("internal", None),
    ({"usb": 1}, None),
    (None, None),
])
def test_only_known_transports_are_kept_once_each(user_client, sent, stored):
    credential = _new().create(_options(user_client))
    credential["response"]["transports"] = sent
    assert _send(user_client, credential).status_code == 201
    assert _all(UserPasskey)[0].transports == stored


def test_a_registration_without_transports(user_client):
    credential = _new().create(_options(user_client))
    del credential["response"]["transports"]
    assert _send(user_client, credential).status_code == 201
    assert _all(UserPasskey)[0].transports is None


# --- The proof --------------------------------------------------------------------


def test_adding_and_removing_ask_for_a_proof(user_client):
    assert _said(user_client.post(OPTIONS, json={})) == NOTHING_SENT
    assert _said(user_client.post(OPTIONS, json={"password": "not it"})) == WRONG_PASSWORD
    passkey_id = _add(user_client, _new())["passkey"]["id"]
    assert _said(_remove(user_client, passkey_id, {})) == NOTHING_SENT
    assert _said(_remove(user_client, passkey_id, WITH_PASSWORD)) == FACTOR_MISSING
    assert _names() == ["Laptop"]


def test_a_stolen_password_cannot_add_one(user_client):
    _authenticator()
    r = user_client.post(OPTIONS, json=WITH_PASSWORD)
    assert _said(r) == FACTOR_MISSING
    assert passkeys.CHALLENGE_COOKIE not in user_client.cookies


def test_a_code_given_for_the_options_is_spent(user_client):
    _authenticator()
    codes = _give_codes()
    proof = WITH_PASSWORD | {"code": codes[0]}
    _options(user_client, proof)
    assert _codes_left() == 9
    assert _said(user_client.post(OPTIONS, json=proof)) == (403, "mfa_invalid_code")


def test_a_passkey_proves_it_for_another_one(user_client):
    """Its challenge and the one of the registration share a cookie."""
    first = _authenticator()
    _add(user_client, _new(), "Phone", {"passkey": _answer(user_client, first)})
    assert _names() == ["Laptop", "Phone"]


@pytest.mark.parametrize("factor", ["totp", "passkey"])
def test_a_factor_added_after_the_options_makes_the_password_too_little(
    user_client, make_client, factor
):
    """The options may have been asked for with a stolen password."""
    credential = _new().create(_options(user_client))
    if factor == "totp":
        _enrol(user_client)
    else:
        _add(_another_browser(make_client), _new(), "The owner's")
    before = _names()
    r = _send(user_client, credential)
    assert _said(r) == FACTOR_MISSING, r.text
    assert _names() == before and _audit("auth.passkey.added")[len(before):] == []


def test_the_code_given_with_the_password_counts_when_it_is_stored(user_client):
    secret, _ = _enrol(user_client)
    proof = WITH_PASSWORD | {"code": _code_for(secret, 1)}
    assert _add(user_client, _new(), proof=proof)["recovery_codes"] == []
    assert _user("alice").mfa_enabled and _codes_left() == 10


# --- Sessions ---------------------------------------------------------------------


def test_adding_makes_this_session_a_passkey_session(user_client, make_client):
    other = _another_browser(make_client)
    copy = _same_session(make_client, user_client)
    before = user_client.cookies[ACCESS_TOKEN_COOKIE]
    signed_in = _user("alice").last_login_at
    assert _signed_in_with(before) is None
    _add(user_client, _new())
    after = user_client.cookies[ACCESS_TOKEN_COOKIE]
    assert _signed_in_with(after) == "passkey"
    assert decode_access_token(after)["jti"] != decode_access_token(before)["jti"]
    assert user_client.get("/api/users/me").status_code == 200
    # It takes the old one's place: a copy of that cookie is over, as after a
    # sign-out.
    assert _said(copy.get("/api/users/me")) == SESSION_OVER
    old = decode_access_token(before)
    (revoked,) = _all(RevokedSession)
    assert (revoked.jti, revoked.expires_at.timestamp()) == (old["jti"], old["exp"])
    # The others stay, and stay what they were.
    assert other.get("/api/users/me").status_code == 200
    assert _signed_in_with(other.cookies[ACCESS_TOKEN_COOKIE]) is None
    assert _user("alice").last_login_at == signed_in


@pytest.mark.parametrize("with_passkey", [True, False])
def test_removing_ends_every_other_session(user_client, make_client, with_passkey):
    authenticator = _new()
    added = _add(user_client, authenticator)
    other = _another_browser(make_client)
    signed_in = _user("alice").last_login_at
    if with_passkey:
        proof = {"passkey": _answer(user_client, authenticator)}
    else:
        proof = WITH_PASSWORD | {"code": added["recovery_codes"][0]}
    r = _remove(user_client, added["passkey"]["id"], proof)
    assert r.status_code == 200, r.text
    assert _said(other.get("/api/users/me")) == (401, "session_revoked")
    assert user_client.get("/api/users/me").status_code == 200
    how = _signed_in_with(user_client.cookies[ACCESS_TOKEN_COOKIE])
    assert how == ("passkey" if with_passkey else None)
    assert _user("alice").last_login_at == signed_in


def _nothing_added(r) -> None:
    assert _said(r) == SESSION_OVER
    assert ACCESS_TOKEN_COOKIE not in r.headers.get("set-cookie", "")
    assert _names() == [] and _codes_left() is None
    assert _audit("auth.passkey.added") == []


@pytest.mark.parametrize("how", ["reset", SIGN_OUT_EVERYWHERE, "/api/logout"])
def test_adding_once_the_session_is_over(user_client, make_client, monkeypatch, how):
    credential = _new().create(_options(user_client))
    _right_after(
        monkeypatch, passkeys, "check_registration", _ending(how, make_client, user_client)
    )
    _nothing_added(_send(user_client, credential))
    assert _said(user_client.get("/api/users/me")) == SESSION_OVER


def test_a_sign_out_that_commits_while_the_passkey_is_stored(user_client, monkeypatch):
    """On PostgreSQL a sign-out doesn't wait for the user's row: its own row
    comes up only when this request writes the same one."""
    import routers.passkeys as routes

    credential = _new().create(_options(user_client))
    claims = decode_access_token(user_client.cookies[ACCESS_TOKEN_COOKIE])
    hold = routes.hold_while_signed_in

    def wrapper(request, session, user):
        hold(request, session, user)
        session.exec(insert(RevokedSession).values(
            jti=claims["jti"], expires_at=datetime.fromtimestamp(claims["exp"], timezone.utc)
        ))

    monkeypatch.setattr(routes, "hold_while_signed_in", wrapper)
    _nothing_added(_send(user_client, credential))


def test_one_session_adds_two_at_once(user_client, make_client, monkeypatch):
    """The first to store its passkey replaces the session of both."""
    copy = _same_session(make_client, user_client)
    ready = [_new().create(_options(c)) for c in (user_client, copy)]
    _right_after(
        monkeypatch, passkeys, "check_registration", lambda: _send(copy, ready[1], "Phone")
    )
    assert _said(_send(user_client, ready[0])) == SESSION_OVER
    assert _names() == ["Phone"]
    assert copy.get("/api/users/me").status_code == 200


@pytest.mark.parametrize("how", ["reset", SIGN_OUT_EVERYWHERE, "/api/logout"])
@pytest.mark.parametrize("with_passkey", [True, False])
def test_removing_once_the_session_is_over(
    user_client, make_client, monkeypatch, how, with_passkey
):
    import identity_proof

    authenticator = _new()
    added = _add(user_client, authenticator)
    if with_passkey:
        proof = {"passkey": _answer(user_client, authenticator)}
        step = (passkeys, "take_challenge")
    else:
        proof = WITH_PASSWORD | {"code": added["recovery_codes"][0]}
        step = (identity_proof, "verify_password")
    _right_after(monkeypatch, *step, _ending(how, make_client, user_client))
    r = _remove(user_client, added["passkey"]["id"], proof)
    assert _said(r) == SESSION_OVER
    assert ACCESS_TOKEN_COOKIE not in r.headers.get("set-cookie", "")
    assert _names() == ["Laptop"] and _codes_left() == 10
    assert _said(user_client.get("/api/users/me")) == SESSION_OVER


def _once_committed(monkeypatch, action: str, then) -> list:
    """Run `then` as soon as the request that audits `action` has committed."""
    commit, before, ran = RequestSession.commit, len(_audit(action)), []

    def wrapper(session):
        commit(session)
        if not ran and len(_audit(action)) > before:
            ran.append(True)
            then()

    monkeypatch.setattr(RequestSession, "commit", wrapper)
    return ran


@pytest.mark.parametrize("route", [
    "add", "remove", "enable", "disable", "sign in", "two-factor step", "sign up",
])
def test_a_reset_right_after_the_commit_ends_the_session_handed_out(
    user_client, make_client, monkeypatch, route
):
    """The new cookie carries the version its request wrote, never one that is
    read once the row is free again."""
    c, username = user_client, "alice"
    if route == "add":
        credential = _new().create(_options(c))
        action, request = "auth.passkey.added", lambda: _send(c, credential)
    elif route == "remove":
        added = _add(c, _new())
        proof = WITH_PASSWORD | {"code": added["recovery_codes"][0]}
        action = "auth.passkey.removed"
        request = lambda: _remove(c, added["passkey"]["id"], proof)  # noqa: E731
    elif route == "enable":
        secret = c.post(f"{MFA}/setup", json=WITH_PASSWORD).json()["secret"]
        code = {"code": _code_for(secret)}
        action, request = "auth.mfa.enabled", lambda: c.post(f"{MFA}/enable", json=code)
    elif route == "disable":  # hands out none: the cookie it was called with
        _, codes = _enrol(c)
        proof = WITH_PASSWORD | {"code": codes[0]}
        action, request = "auth.mfa.disabled", lambda: c.post(f"{MFA}/disable", json=proof)
    elif route == "sign in":
        authenticator, c = _authenticator(), make_client()
        action, request = "auth.login.success", lambda: _sign_in(c, authenticator)
    elif route == "two-factor step":
        code, c = {"code": _enrol(c)[1][0]}, make_client()
        _password_step(c)
        action, request = "auth.login.success", lambda: c.post("/api/login/mfa", json=code)
    else:
        sent = _capture(monkeypatch)
        invite(user_client, _tenant(user_client), "new@example.com", "manager")
        c, username, token = make_client(), "nina", _token(sent)
        action, request = "invitation.accept", lambda: _signup(c, token)
    version = _user(username).session_version if route != "sign up" else 0
    wrote = version + (route in ("remove", "enable"))
    ran = _once_committed(
        monkeypatch, action, lambda: _change(username, session_version=wrote + 1)
    )
    r = request()
    assert r.status_code in (200, 201), r.text
    assert ran and _user(username).session_version == wrote + 1
    assert (ACCESS_TOKEN_COOKIE in r.headers.get("set-cookie", "")) == (route != "disable")
    assert _said(c.get("/api/users/me")) == SESSION_OVER


def test_a_reset_right_after_the_password_step_ends_its_challenge(
    user_client, make_client, monkeypatch
):
    """The challenge carries the version read with the password that was
    checked."""
    _, codes = _enrol(user_client)
    c = make_client()
    ran = _once_committed(
        monkeypatch, "auth.login.mfa_pending", _ending("reset", make_client, c)
    )
    _password_step(c)
    r = c.post("/api/login/mfa", json={"code": codes[0]})
    assert ran and _said(r) == CHALLENGE_OVER
    assert ACCESS_TOKEN_COOKIE not in c.cookies and _codes_left() == 10


def _enabling(c):
    secret = c.post(f"{MFA}/setup", json=WITH_PASSWORD).json()["secret"]
    code = {"code": _code_for(secret)}
    return lambda: c.post(f"{MFA}/enable", json=code)


def _removing(c):
    authenticator = _authenticator()
    (row,) = _all(UserPasskey)
    proof = {"passkey": _answer(c, authenticator)}
    return lambda: _remove(c, row.id, proof)


@pytest.mark.parametrize("prepare", [_enabling, _removing])
def test_signing_out_everywhere_ends_a_session_issued_meanwhile(
    user_client, make_client, monkeypatch, prepare
):
    """The other request commits first: the version moves once for each, and
    this one goes through although its own session has just ended."""
    import routers.users as routes

    other = _another_browser(make_client)
    request, answers = prepare(other), []
    before = _user("alice").session_version

    def meanwhile():
        answers.append(request())
        assert other.get("/api/users/me").status_code == 200

    # Once the route has read the account, not when the session is checked.
    _right_after(monkeypatch, routes, "require_browser_session", lambda: _right_after(
        monkeypatch, RequestSession, "get", meanwhile
    ))
    r = user_client.post(SIGN_OUT_EVERYWHERE)
    assert (r.status_code, r.json()) == (200, {"detail": "All sessions revoked"})
    assert answers[0].status_code == 200, answers[0].text
    assert _user("alice").session_version == before + 2
    assert _said(other.get("/api/users/me")) == SESSION_OVER


@pytest.mark.parametrize("how", ["remove", "reset", SIGN_OUT_EVERYWHERE, "/api/logout"])
def test_a_password_change_once_the_session_is_over(user_client, make_client, monkeypatch, how):
    """It ends while the new password is hashed: the row isn't held yet."""
    import routers.users as routes

    if how == "remove":
        other = _another_browser(make_client)
        end = _removing(other)
    else:
        end = _ending(how, make_client, user_client)
    _right_after(monkeypatch, routes, "get_password_hash", end)
    new = "a new passphrase, never stored"
    r = user_client.post(
        "/api/users/me/password", json={"old_password": PASSWORD, "new_password": new}
    )
    assert _said(r) == SESSION_OVER
    assert _audit("auth.password_change") == []
    monkeypatch.undo()
    stays = RESET_PASSWORD if how == "reset" else PASSWORD
    assert _said(make_client().post("/api/login", json={"username": "alice", "password": new}))[0] == 401
    login(make_client(), "alice", stays)
    if how == "remove":
        assert _names() == [] and other.get("/api/users/me").status_code == 200


# --- Recovery codes and TOTP --------------------------------------------------------


def test_the_first_factor_gives_recovery_codes_and_removing_the_last_drops_them(user_client):
    first, second = _new(), _new()
    added = _add(user_client, first)
    assert len(set(added["recovery_codes"])) == 10 and _codes_left() == 10
    again = _add(user_client, second, "Phone", {"passkey": _answer(user_client, first)})
    assert again["recovery_codes"] == [] and _codes_left() == 10

    for made, authenticator, left in ((added, second, 10), (again, second, None)):
        proof = {"passkey": _answer(user_client, authenticator)}
        assert _remove(user_client, made["passkey"]["id"], proof).status_code == 200
        assert _codes_left() == left


def test_removing_the_last_passkey_keeps_the_codes_while_totp_is_on(user_client):
    authenticator = _authenticator()
    _enrol_with(user_client, authenticator)
    (row,) = _all(UserPasskey)
    r = _remove(user_client, row.id, {"passkey": _answer(user_client, authenticator)})
    assert r.status_code == 200, r.text
    assert _codes_left() == 10


def _enrol_with(c, authenticator) -> str:
    """TOTP turned on by an account that has a passkey."""
    r = c.post(f"{MFA}/setup", json={"passkey": _answer(c, authenticator)})
    secret = r.json()["secret"]
    assert c.post(f"{MFA}/enable", json={"code": _code_for(secret)}).status_code == 200
    return secret


def test_lost_only_passkey_password_plus_recovery_code_replaces_it(user_client, make_client):
    lost = _add(user_client, _new())
    c = _another_browser(make_client)
    codes = lost["recovery_codes"]
    replacement = _new()
    added = _add(c, replacement, "Phone", WITH_PASSWORD | {"code": codes[0]})
    assert added["recovery_codes"] == [] and _codes_left() == 9
    proof = {"passkey": _answer(c, replacement)}
    assert _remove(c, lost["passkey"]["id"], proof).status_code == 200
    assert _names() == ["Phone"] and _codes_left() == 9


def test_the_last_recovery_code_spent_brings_new_ones(user_client):
    _authenticator()
    code = _give_codes()[0]
    _change("alice", mfa_recovery_codes=mfa.serialize_recovery_hashes([mfa.hash_recovery_code(code)]))
    added = _add(user_client, _new(), proof=WITH_PASSWORD | {"code": code})
    assert len(added["recovery_codes"]) == 10 and _codes_left() == 10


def test_adding_drops_a_totp_enrolment_left_halfway(user_client):
    """Whoever started it, with a stolen password, could still finish it."""
    secret = user_client.post(f"{MFA}/setup", json=WITH_PASSWORD).json()["secret"]
    assert _user("alice").mfa_secret is not None
    _add(user_client, _new())
    assert _user("alice").mfa_secret is None
    r = user_client.post(f"{MFA}/enable", json={"code": _code_for(secret)})
    assert _said(r) == (400, "mfa_setup_required")


def test_adding_keeps_totp_that_is_on(user_client):
    secret, _ = _enrol(user_client)
    _add(user_client, _new(), proof=WITH_PASSWORD | {"code": _code_for(secret, 1)})
    alice = _user("alice")
    assert alice.mfa_enabled and alice.mfa_secret is not None


def test_a_passkey_added_while_a_totp_enrolment_starts(user_client, make_client, monkeypatch):
    """The other order: the password was checked before the passkey came."""
    owner = _another_browser(make_client)
    credential = _new().create(_options(owner))
    added = []
    _race_first_call(
        monkeypatch, "verify_password", lambda *_: added.append(_send(owner, credential).status_code)
    )
    r = user_client.post(f"{MFA}/setup", json=WITH_PASSWORD)
    assert added == [201]
    assert _said(r) == FACTOR_MISSING
    assert _user("alice").mfa_secret is None


# --- Two requests at once -------------------------------------------------------------


def _while_it_holds_the_user(monkeypatch, other) -> tuple[list, threading.Thread]:
    """Start `other` once the first request holds the user's row, and say
    whether it had to wait."""
    import routers.passkeys as routes

    waited, hold = [], routes.hold_while_signed_in
    thread = threading.Thread(target=other)

    def wrapper(request, session, user):
        hold(request, session, user)
        if threading.current_thread() is not thread and not waited:
            waited.append(None)
            thread.start()
            thread.join(1)
            waited[0] = thread.is_alive()

    monkeypatch.setattr(routes, "hold_while_signed_in", wrapper)
    return waited, thread


def test_two_registrations_at_once_stop_at_twenty(user_client, make_client, monkeypatch):
    mine = _authenticator()
    for _ in range(18):
        _authenticator()
    second = _another_browser(make_client)
    ready = [
        _new().create(_options(c, {"passkey": _answer(c, mine)})) for c in (user_client, second)
    ]
    answers = []
    waited, thread = _while_it_holds_the_user(
        monkeypatch, lambda: answers.append(_send(second, ready[1]))
    )
    first = _send(user_client, ready[0])
    thread.join(30)
    assert waited == [True]
    assert first.status_code == 201, first.text
    assert _said(answers[0]) == (409, "passkey_limit_reached")
    assert len(_names()) == 20


@pytest.mark.parametrize("before,refusal", [
    (0, (403, "factor_proof_required")),
    (19, (409, "passkey_limit_reached")),
])
def test_a_passkey_stored_just_before_the_row_is_held_counts(user_client, monkeypatch, before, refusal):
    """What decides is read once the user's row is held, never before."""
    import routers.passkeys as routes

    others = [_authenticator() for _ in range(before)]
    proof = {"passkey": _answer(user_client, others[0])} if others else WITH_PASSWORD
    credential = _new().create(_options(user_client, proof))
    hold = routes.hold_while_signed_in

    def wrapper(request, session, user):
        _authenticator()  # committed by another session
        hold(request, session, user)

    monkeypatch.setattr(routes, "hold_while_signed_in", wrapper)
    assert _said(_send(user_client, credential)) == refusal
    assert len(_names()) == before + 1


def test_the_last_two_factors_removed_at_once_leave_no_codes(user_client, make_client, monkeypatch):
    authenticator = _authenticator()
    secret = _enrol_with(user_client, authenticator)
    (row,) = _all(UserPasskey)
    second = make_client()
    assert second.post("/api/login", json={"username": "alice"} | WITH_PASSWORD).json()["mfa_required"]
    code = _code_for(secret, 1)
    assert second.post("/api/login/mfa", json={"code": code}).status_code == 200
    _change("alice", mfa_last_used_step=None)
    proof = {"passkey": _answer(second, authenticator)}

    # Turning TOTP off leaves the other session signed in; removing a passkey
    # wouldn't, and the second request would be refused.
    import routers.mfa as routes

    answers, waited, drop = [], [], routes.drop_recovery_codes_if_unused
    thread = threading.Thread(target=lambda: answers.append(_remove(second, row.id, proof)))

    def while_it_drops(session, user):
        drop(session, user)
        thread.start()
        thread.join(1)
        waited.append(thread.is_alive())

    monkeypatch.setattr(routes, "drop_recovery_codes_if_unused", while_it_drops)
    r = user_client.post(f"{MFA}/disable", json=WITH_PASSWORD | {"code": code})
    thread.join(30)
    assert waited == [True]
    assert r.status_code == answers[0].status_code == 200, (r.text, answers[0].text)
    assert not _user("alice").mfa_enabled and _names() == []
    assert _codes_left() is None


# --- Refusals ---------------------------------------------------------------------------


def test_the_same_authenticator_twice(user_client, make_client):
    authenticator = _new()
    _add(user_client, authenticator)
    _authenticator(rp_id="old.example.com")
    options = _options(user_client, {"passkey": _answer(user_client, authenticator)})
    assert options["excludeCredentials"] == [{
        "id": bytes_to_base64url(authenticator.credential_id), "type": "public-key",
        "transports": ["internal", "hybrid"],
    }]
    taken = (409, "passkey_already_registered")
    r = _send(user_client, authenticator.create(options), "Again")
    assert _said(r) == taken
    # Nothing was stored, so the session wasn't replaced either.
    assert user_client.get("/api/users/me").status_code == 200
    # The same words when it is somebody else's.
    register(make_client(), "bob")
    bob = _another_browser(make_client, "bob")
    r = _send(bob, authenticator.create(_options(bob)))
    assert _said(r) == taken and r.json()["params"] == {}
    assert len(_names()) == 2 and _codes_left("bob") is None


def _with_challenge(make_client, c, challenge: str):
    """alice's session with another challenge cookie."""
    mixed = make_client()
    mixed.cookies.set(ACCESS_TOKEN_COOKIE, c.cookies[ACCESS_TOKEN_COOKIE])
    mixed.cookies.set(passkeys.CHALLENGE_COOKIE, challenge)
    return mixed


@pytest.mark.parametrize("case,reason", [
    ("no_uv", "user_verification"),
    ("eddsa", "algorithm"),
    ("algorithm_disabled", "algorithm"),
    ("rsa_1024", "rsa_size"),
    ("long_id", "credential_id"),
    ("login_challenge", "challenge"),
    ("proof_challenge", "challenge"),
    ("challenge_of_another_user", "challenge"),
    ("no_cookie", "challenge"),
    ("another_challenge", "challenge"),
    ("wrong_origin", "origin"),
    ("wrong_rp_id", "rp_id"),
    ("no_attestation", "malformed"),
    ("field_not_a_string", "malformed"),
    ("field_too_long", "malformed"),
    ("no_response", "malformed"),
    ("garbage", "invalid"),
])
def test_a_registration_is_refused(user_client, make_client, monkeypatch, caplog, case, reason):
    caplog.set_level(logging.WARNING)
    c = user_client
    authenticator = {
        "eddsa": lambda: _new(EDDSA),
        "rsa_1024": lambda: _new(RS256, rsa_bits=1024),
        "wrong_origin": lambda: _new(origin="https://evil.example.com"),
        "wrong_rp_id": lambda: _new(rp_id="evil.example.com"),
    }.get(case, _new)()
    if case == "long_id":
        authenticator.credential_id = bytes(1024)
    options = _options(c)
    if case == "eddsa":
        options["pubKeyCredParams"].append({"type": "public-key", "alg": EDDSA})
    if case == "login_challenge":
        other = make_client()
        options["challenge"] = other.post("/api/login/passkey/options").json()["challenge"]
        c = _with_challenge(make_client, c, other.cookies[passkeys.CHALLENGE_COOKIE])
    if case == "proof_challenge":
        _authenticator()
        options["challenge"] = c.post(PROOF_OPTIONS).json()["challenge"]
    if case == "challenge_of_another_user":
        register(make_client(), "bob")
        bob = _another_browser(make_client, "bob")
        options = _options(bob)
        c = _with_challenge(make_client, c, bob.cookies[passkeys.CHALLENGE_COOKIE])
    if case == "no_cookie":
        c.cookies.delete(passkeys.CHALLENGE_COOKIE)
    if case == "another_challenge":
        options["challenge"] = bytes_to_base64url(bytes(32))
    credential = authenticator.create(options, uv=case != "no_uv")
    if case == "algorithm_disabled":
        monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", "ES256")
    if case == "no_attestation":
        del credential["response"]["attestationObject"]
    if case == "field_not_a_string":
        credential["id"] = 7
    if case == "field_too_long":
        credential["response"]["clientDataJSON"] += "A" * 20_000
    if case == "no_response":
        credential["response"] = "none"
    if case == "garbage":
        credential["response"]["attestationObject"] = "AAAA"
    before = _names()
    caplog.clear()

    r = _send(c, credential)
    assert _said(r) == REFUSED, r.text
    assert r.json()["params"] == {}
    assert _names() == before and _audit("auth.passkey.added") == []
    # Our word, and nothing of what was sent.
    said = [record.getMessage() for record in caplog.records if record.name.endswith("passkeys")]
    assert said == [f"Passkey not registered for user_id={_user('alice').id}: {reason}"]


def test_a_challenge_registers_one_passkey(user_client, make_client):
    options = _options(user_client)
    challenge = user_client.cookies[passkeys.CHALLENGE_COOKIE]
    assert _send(user_client, _new().create(options)).status_code == 201
    c = _with_challenge(make_client, user_client, challenge)
    assert _said(_send(c, _new().create(options))) == REFUSED
    assert len(_names()) == 1


def test_an_answer_too_late(user_client, monkeypatch):
    monkeypatch.setattr(passkeys, "CHALLENGE_TTL_SECONDS", -1)
    credential = _new().create(_options(user_client))
    # 403: a 401 tells the web app it is signed out.
    assert _said(_send(user_client, credential)) == (403, "passkey_challenge_expired")
    assert _names() == []


def test_twenty_at_most(user_client):
    mine = [_authenticator() for _ in range(19)][0]
    _add(user_client, _new(), "The twentieth", {"passkey": _answer(user_client, mine)})
    credential = _new().create(_options(user_client, {"passkey": _answer(user_client, mine)}))
    assert _said(_send(user_client, credential)) == (409, "passkey_limit_reached")
    assert len(_names()) == 20


def test_somebody_elses_passkey_is_a_404(user_client, make_client):
    register(make_client(), "bob")
    _authenticator("bob")
    (theirs,) = _all(UserPasskey)
    mine = _authenticator()
    codes = _give_codes()
    for passkey_id in (theirs.id, uuid4()):
        r = user_client.patch(f"{PASSKEYS}/{passkey_id}", json={"name": "Mine"})
        assert _said(r) == NOT_FOUND
        proof = {"passkey": _answer(user_client, mine)}
        assert _said(_remove(user_client, passkey_id, proof)) == NOT_FOUND
        assert _said(_remove(user_client, passkey_id, WITH_PASSWORD | {"code": codes[0]})) == NOT_FOUND
    assert len(user_client.get(PASSKEYS).json()) == 1
    assert _names() == ["Laptop", "Laptop"]
    assert _codes_left() == 10 and _user("alice").session_version == 0
    assert _audit("auth.passkey.removed") == _audit("auth.passkey.renamed") == []


# --- Who may ----------------------------------------------------------------------------


def _every_route(c) -> list:
    one = f"{PASSKEYS}/{uuid4()}"
    return [
        c.get(PASSKEYS),
        c.post(OPTIONS, json=WITH_PASSWORD),
        c.post(PASSKEYS, json={"name": "Laptop", "credential": {}}),
        c.patch(one, json={"name": "Laptop"}),
        c.post(f"{one}/remove", json=WITH_PASSWORD),
        c.post(PROOF_OPTIONS),
    ]


def test_an_api_token_cannot_do_any_of_it(user_client, make_client):
    made = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"})
    c = make_client()
    c.headers["Authorization"] = f"Bearer {made.json()['token']}"
    for r in _every_route(c):
        assert _said(r) == (403, "passkey_browser_only")


def test_only_local_accounts_have_passkeys(user_client, monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(passkeys, "auth_config", SimpleNamespace(mode="oidc"))
        for r in _every_route(user_client):
            assert _said(r) == (403, "passkey_managed_by_idp")
    _change("alice", password_hash=None)  # provisioned by an identity provider
    for r in _every_route(user_client):
        assert _said(r) == (403, "passkey_local_only")


def test_signed_out_nothing_answers(client):
    for r in _every_route(client):
        assert r.status_code == 401


def test_a_passkey_from_the_old_address_is_listed_not_usable_and_removable(user_client, monkeypatch):
    _authenticator(rp_id="old.example.com", name="Old")
    _authenticator(name="Turned off", algorithm=RS256)
    monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", "RS256")
    codes = _give_codes()
    assert {p["name"]: p["usable"] for p in user_client.get(PASSKEYS).json()} == {
        "Old": False, "Turned off": False,
    }
    # Not even with no address at all, where none can be added.
    monkeypatch.delenv("PUBLIC_BASE_URL")
    proof = WITH_PASSWORD | {"code": codes[0]}
    assert _said(user_client.post(OPTIONS, json=proof)) == (403, "passkey_unavailable")
    assert _said(_send(user_client, {})) == (403, "passkey_unavailable")
    assert _codes_left() == 10  # a code isn't spent on what can't work
    listed = user_client.get(PASSKEYS).json()
    assert [p["name"] for p in listed] == ["Old", "Turned off"]
    r = user_client.patch(f"{PASSKEYS}/{listed[0]['id']}", json={"name": "Older"})
    assert (r.status_code, r.json()["usable"]) == (200, False)
    assert _remove(user_client, listed[0]["id"], proof).status_code == 200
    assert _names() == ["Turned off"]


def test_the_list_says_why_a_passkey_is_not_usable(user_client, monkeypatch):
    _authenticator(name="Good")
    _authenticator(rp_id="old.example.com", name="Old")
    _authenticator(name="Turned off", algorithm=RS256)
    _authenticator(rp_id="old.example.com", name="Both", algorithm=RS256)

    def reasons() -> dict:
        listed = user_client.get(PASSKEYS).json()
        assert all(p["usable"] is (p["unusable_reason"] is None) for p in listed)
        return {p["name"]: p["unusable_reason"] for p in listed}

    assert reasons() == {"Good": None, "Old": "address", "Turned off": None, "Both": "address"}
    monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", "RS256")
    assert reasons() == {"Good": None, "Old": "address", "Turned off": "algorithm", "Both": "address"}
    # No passkeys on this installation at all: it is the address that is missing.
    monkeypatch.delenv("PUBLIC_BASE_URL")
    assert set(reasons().values()) == {"address"}


def test_the_proofs_have_one_limit(user_client, monkeypatch):
    import rate_limit

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(
        "identity_proof.mfa_manage_limiter", rate_limit.RateLimiter(capacity=2, window_seconds=60.0)
    )
    wrong = {"password": "not it"}
    assert _said(user_client.post(OPTIONS, json=wrong)) == WRONG_PASSWORD
    assert _said(_remove(user_client, uuid4(), wrong)) == WRONG_PASSWORD
    assert user_client.post(OPTIONS, json=wrong).status_code == 429
    assert _remove(user_client, uuid4(), wrong).status_code == 429


# --- Emails -------------------------------------------------------------------------------


def test_adding_and_removing_send_an_email_when_smtp_is_on(user_client, smtp):
    authenticator = _new()
    # An account without an address: nobody to write to.
    first = _add(user_client, authenticator)["passkey"]["id"]
    assert smtp == []
    give_email("alice", "alice@example.com")
    name = "Bcc: eve@example.com"
    second = _add(user_client, _new(), name, {"passkey": _answer(user_client, authenticator)})
    r = _remove(user_client, first, {"passkey": _answer(user_client, authenticator)})
    assert r.status_code == 200, r.text

    assert [m["Subject"] for m in smtp] == [
        "A passkey was added to your IPMaze account",
        "A passkey was removed from your IPMaze account",
    ]
    for message, named in zip(smtp, (name, "Laptop")):
        assert message["To"] == "alice@example.com" and message["Bcc"] is None
        text = message.get_content()
        assert "alice" in text and named in text
        assert " UTC" in text
        assert "://" not in text and RP_ID not in text
    when = second["passkey"]["created_at"]
    assert f"{when[:10]} {when[11:16]} UTC" in smtp[0].get_content()
    # What to do about it, and who can help when Settings wants a code they
    # don't have.
    added, removed = (" ".join(m.get_content().split()) for m in smtp)
    assert (
        "If it wasn't you, change your password and remove the passkey in Settings. If Settings "
        "asks for something you don't have, whoever runs the installation can remove it for you."
    ) in added
    assert (
        "If it wasn't you, change your password and check your passkeys in Settings: remove any "
        "you don't recognise. If Settings asks for something you don't have, whoever runs the "
        "installation can remove it for you."
    ) in removed


def test_a_mail_that_cannot_go_out_fails_nothing(user_client, smtp, monkeypatch):
    def broken(message):
        raise OSError("no route to the mail server")

    monkeypatch.setattr(mailer, "deliver", broken)
    give_email("alice", "alice@example.com")
    authenticator = _new()
    added = _add(user_client, authenticator)
    proof = {"passkey": _answer(user_client, authenticator)}
    assert _remove(user_client, added["passkey"]["id"], proof).status_code == 200


def test_without_smtp_nothing_is_sent(user_client, monkeypatch):
    sent = []
    monkeypatch.delenv("SMTP_HOST", raising=False)
    monkeypatch.setattr(mailer, "deliver", sent.append)
    give_email("alice", "alice@example.com")
    _add(user_client, _new())
    assert sent == []


def test_the_emails_have_a_budget(user_client, smtp, monkeypatch):
    import rate_limit

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setitem(rate_limit._MAIL_LIMITS["passkey"], "recipient",
                        rate_limit.RateLimiter(capacity=1, window_seconds=3600.0))
    give_email("alice", "alice@example.com")
    authenticator = _new()
    _add(user_client, authenticator)
    _add(user_client, _new(), proof={"passkey": _answer(user_client, authenticator)})
    assert len(smtp) == 1 and len(_names()) == 2


def _reset_text(c, smtp) -> str:
    assert c.post(RESET, json={"identifier": "alice"}).status_code == 200
    return smtp[-1].get_content()


def test_a_password_reset_keeps_the_passkeys_and_its_email_counts_them(user_client, smtp):
    give_email("alice", "alice@example.com")
    assert "passkey" not in _reset_text(user_client, smtp)
    authenticator = _authenticator()
    assert (
        "Your account has 1 passkey that will still sign in after the reset. If there is one you "
        "don't recognise, remove it in Settings. If Settings asks for something you don't have, "
        "whoever runs the installation can remove it for you."
    ) in " ".join(_reset_text(user_client, smtp).split())
    _authenticator()
    body = _reset_text(user_client, smtp)
    assert "2 passkeys " in body

    token = body.split("token=")[1].split()[0]
    r = user_client.post("/api/auth/password-reset/confirm", json={
        "token": token, "new_password": "another correct horse battery",
    })
    assert r.status_code == 200, r.text
    assert len(_names()) == 2
    options = user_client.post("/api/login/passkey/options").json()
    r = user_client.post("/api/login/passkey", json={"credential": authenticator.get(options)})
    assert r.status_code == 200, r.text


def test_the_reset_email_counts_only_the_passkeys_that_sign_in(user_client, smtp, monkeypatch):
    give_email("alice", "alice@example.com")
    _authenticator(rp_id="old.example.com")
    assert "passkey" not in _reset_text(user_client, smtp)
    _authenticator()
    assert "Your account has 1 passkey that" in _reset_text(user_client, smtp)
    monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", "ES256")
    assert "passkey" not in _reset_text(user_client, smtp)

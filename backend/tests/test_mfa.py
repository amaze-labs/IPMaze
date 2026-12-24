"""MFA: helper unit tests + enrolment / login flow."""
from dependencies import ACCESS_TOKEN_COOKIE
import hashlib
import json
import time as _time

import pyotp
import pytest

import mfa


# ---------------------------------------------------------------------
# Helpers (backend/mfa.py)
# ---------------------------------------------------------------------

def test_verify_totp_accepts_current_and_adjacent_steps(monkeypatch):
    secret = mfa.generate_secret()
    monkeypatch.setattr(mfa, "_now", lambda: 1_700_000_000.0)
    totp = pyotp.TOTP(secret)
    step = 1_700_000_000 // 30
    assert mfa.verify_totp(secret, totp.at(1_700_000_000), None) == step
    assert mfa.verify_totp(secret, totp.at(1_700_000_000 - 30), None) == step - 1
    assert mfa.verify_totp(secret, totp.at(1_700_000_000 + 30), None) == step + 1
    assert mfa.verify_totp(secret, totp.at(1_700_000_000 - 60), None) is None


def test_verify_totp_rejects_replay_and_garbage(monkeypatch):
    secret = mfa.generate_secret()
    monkeypatch.setattr(mfa, "_now", lambda: 1_700_000_000.0)
    code = pyotp.TOTP(secret).at(1_700_000_000)
    step = 1_700_000_000 // 30
    assert mfa.verify_totp(secret, code, step) is None       # that step is spent
    assert mfa.verify_totp(secret, code, step - 1) == step   # an older step was
    assert mfa.verify_totp(secret, "12345", None) is None    # wrong shape
    assert mfa.verify_totp(secret, "abcdef", None) is None


def test_recovery_codes_shape_and_single_use():
    codes = mfa.generate_recovery_codes()
    assert len(codes) == 10 and len(set(codes)) == 10
    for c in codes:
        assert [len(group) for group in c.split("-")] == [5, 5, 5]
        assert set(c.replace("-", "")) <= set("abcdefghjkmnpqrstuvwxyz23456789")
    raw = mfa.serialize_recovery_hashes([mfa.hash_recovery_code(c) for c in codes])
    # Accepted in any casing / separator the user types it with.
    remaining = mfa.consume_recovery_code(raw, codes[3].upper().replace("-", " "))
    assert remaining is not None
    assert len(mfa.load_recovery_hashes(remaining)) == 9
    assert mfa.consume_recovery_code(remaining, codes[3]) is None   # used once
    assert mfa.consume_recovery_code(raw, "zzzzz-zzzzz-zzzzz") is None


def _sha256(code):
    return hashlib.sha256(code.replace("-", "").encode()).hexdigest()


def test_recovery_codes_are_stored_salted_and_slow():
    code = mfa.generate_recovery_codes()[0]
    first, second = mfa.hash_recovery_code(code), mfa.hash_recovery_code(code)
    assert first.startswith("$argon2id$") and first != second
    assert _sha256(code) not in first


def test_a_digest_written_by_the_version_before_still_works_once():
    """A rolling update: the version before can write one after the upgrade."""
    raw = json.dumps([_sha256("abcde-fghjk"), mfa.hash_recovery_code("mnpqr-stuvw")])
    remaining = mfa.consume_recovery_code(raw, "ABCDE fghjk")
    assert len(mfa.load_recovery_hashes(remaining)) == 1
    assert mfa.consume_recovery_code(remaining, "abcde-fghjk") is None
    assert mfa.consume_recovery_code(remaining, "mnpqr-stuvw") == "[]"


def test_pending_token_round_trip_and_purpose():
    class U:
        id = "4b3a7f0e-2c9d-4c8e-9a1f-0f0e0d0c0b0a"
        session_version = 3

    tok = mfa.create_pending_token(U())
    payload = mfa.decode_pending_token(tok)
    assert payload["user_id"] == U.id
    assert payload["sv"] == 3
    assert payload["purpose"] == "mfa"
    assert mfa.decode_pending_token(tok + "x") is None


# ---------------------------------------------------------------------
# The pending challenge is not a session
# ---------------------------------------------------------------------

def test_pending_token_is_not_a_session(client):
    from sqlmodel import Session, select

    from dependencies import engine
    from models import User
    from tests.conftest import register

    register(client, "alice")
    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == "alice")).one()
        tok = mfa.create_pending_token(user)
    # Smuggle the challenge token into the session cookie slot.
    client.cookies.set(ACCESS_TOKEN_COOKIE, tok)
    assert client.get("/api/users/me").status_code == 401


# ---------------------------------------------------------------------
# Enrolment (Settings routes)
# ---------------------------------------------------------------------

def _enrol(client, password=None):
    """Set up + enable MFA for the logged-in `client`.
    Returns (secret, recovery_codes)."""
    from tests.conftest import PASSWORD

    r = client.post("/api/users/me/mfa/setup", json={"password": password or PASSWORD})
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    assert r.json()["otpauth_uri"].startswith("otpauth://totp/IPMaze:")
    r = client.post("/api/users/me/mfa/enable", json={"code": _code_for(secret)})
    assert r.status_code == 200, r.text
    codes = r.json()["recovery_codes"]
    assert len(codes) == 10
    return secret, codes


def _code_for(secret, offset_steps=0):
    """A valid TOTP for `secret`, `offset_steps` × 30 s from now. Tests use a
    +1 offset to get a DIFFERENT code from the one enrolment just spent."""
    return pyotp.TOTP(secret).at(int(_time.time()) + 30 * offset_steps)


def test_status_off_by_default(user_client):
    r = user_client.get("/api/users/me/mfa")
    assert r.status_code == 200
    assert r.json() == {
        "enabled": False, "enabled_at": None, "recovery_codes_remaining": None,
    }
    assert user_client.get("/api/users/me").json()["mfa_enabled"] is False


def test_setup_needs_the_password(user_client):
    r = user_client.post(
        "/api/users/me/mfa/setup", json={"password": "not-it-not-it-not-it"}
    )
    assert r.status_code == 403  # signed in: never a 401 (#455)
    assert user_client.get("/api/users/me/mfa").json()["enabled"] is False


def test_enable_with_wrong_code_leaves_mfa_off(user_client):
    from tests.conftest import PASSWORD

    user_client.post("/api/users/me/mfa/setup", json={"password": PASSWORD})
    r = user_client.post("/api/users/me/mfa/enable", json={"code": "000000"})
    assert r.status_code == 403  # signed in: never a 401 (#455)
    assert user_client.get("/api/users/me/mfa").json()["enabled"] is False


def test_enable_without_setup_is_400(user_client):
    r = user_client.post("/api/users/me/mfa/enable", json={"code": "123456"})
    assert r.status_code == 400


def test_enable_turns_mfa_on_and_returns_codes_once(user_client):
    from tests.conftest import PASSWORD

    _enrol(user_client)
    st = user_client.get("/api/users/me/mfa").json()
    assert st["enabled"] is True
    assert st["recovery_codes_remaining"] == 10
    assert st["enabled_at"]
    assert user_client.get("/api/users/me").json()["mfa_enabled"] is True
    # Already enabled → a new setup is refused.
    r = user_client.post("/api/users/me/mfa/setup", json={"password": PASSWORD})
    assert r.status_code == 409


def test_enabling_drops_other_sessions_but_not_this_one(user_client, make_client):
    from tests.conftest import login

    other = make_client()
    login(other, "alice")
    assert other.get("/api/users/me").status_code == 200
    _enrol(user_client)
    assert user_client.get("/api/users/me").status_code == 200  # re-issued cookie
    assert other.get("/api/users/me").status_code == 401        # sv bumped


def test_disable_needs_password_and_code(user_client):
    from tests.conftest import PASSWORD

    secret, codes = _enrol(user_client)
    r = user_client.post(
        "/api/users/me/mfa/disable", json={"password": PASSWORD, "code": "000000"}
    )
    assert r.status_code == 403  # signed in: never a 401 (#455)
    r = user_client.post(
        "/api/users/me/mfa/disable",
        json={"password": "wrong-wrong-wrong-wrong", "code": _code_for(secret, 1)},
    )
    assert r.status_code == 403  # signed in: never a 401 (#455)
    assert user_client.get("/api/users/me/mfa").json()["enabled"] is True
    # A recovery code is fine as the second factor for turning it off.
    r = user_client.post(
        "/api/users/me/mfa/disable", json={"password": PASSWORD, "code": codes[0]}
    )
    assert r.status_code == 200, r.text
    assert user_client.get("/api/users/me/mfa").json() == {
        "enabled": False, "enabled_at": None, "recovery_codes_remaining": None,
    }


def test_regenerate_needs_a_totp_code_not_a_recovery_code(user_client):
    secret, codes = _enrol(user_client)
    r = user_client.post("/api/users/me/mfa/recovery-codes", json={"code": codes[0]})
    assert r.status_code == 403  # signed in: never a 401 (#455)
    r = user_client.post(
        "/api/users/me/mfa/recovery-codes", json={"code": _code_for(secret, 1)}
    )
    assert r.status_code == 200, r.text
    new = r.json()["recovery_codes"]
    assert len(new) == 10 and not set(new) & set(codes)
    assert user_client.get("/api/users/me/mfa").json()["recovery_codes_remaining"] == 10


def test_api_token_cannot_manage_mfa(user_client, make_client):
    tok = user_client.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}
    ).json()["token"]
    c = make_client()
    c.headers["Authorization"] = f"Bearer {tok}"
    assert c.get("/api/sites").status_code == 200        # ordinary routes: fine
    assert c.get("/api/users/me/mfa").status_code == 403
    r = c.post("/api/users/me/mfa/setup", json={"password": "x"})
    assert r.status_code == 403


def test_mfa_routes_are_403_in_oidc_mode(user_client, monkeypatch):
    from types import SimpleNamespace

    import passkeys

    # auth_config is a frozen dataclass materialised at import — swap the
    # reference `local_account` reads for a stub rather than mutating it.
    monkeypatch.setattr(passkeys, "auth_config", SimpleNamespace(mode="oidc"))
    assert user_client.get("/api/users/me/mfa").status_code == 403

# ---------------------------------------------------------------------
# Two-step login
# ---------------------------------------------------------------------

def _password_step(client, username="alice"):
    from tests.conftest import PASSWORD

    r = client.post("/api/login", json={"username": username, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return r


def test_login_with_mfa_is_two_step(user_client, make_client):
    secret, _ = _enrol(user_client)
    c = make_client()
    r = _password_step(c)
    assert r.json()["mfa_required"] is True
    assert ACCESS_TOKEN_COOKIE not in c.cookies
    assert mfa.MFA_PENDING_COOKIE in c.cookies
    assert c.get("/api/users/me").status_code == 401
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})
    assert r.status_code == 200, r.text
    assert r.json()["recovery_codes_remaining"] is None
    assert ACCESS_TOKEN_COOKIE in c.cookies
    assert c.get("/api/users/me").json()["username"] == "alice"


def test_totp_code_cannot_be_replayed(user_client, make_client):
    secret, _ = _enrol(user_client)
    code = _code_for(secret, 1)
    a = make_client()
    _password_step(a)
    assert a.post("/api/login/mfa", json={"code": code}).status_code == 200
    b = make_client()
    _password_step(b)
    assert b.post("/api/login/mfa", json={"code": code}).status_code == 401


def test_wrong_code_keeps_the_challenge(user_client, make_client):
    secret, _ = _enrol(user_client)
    c = make_client()
    _password_step(c)
    assert c.post("/api/login/mfa", json={"code": "000000"}).status_code == 401
    assert mfa.MFA_PENDING_COOKIE in c.cookies
    assert c.post("/api/login/mfa", json={"code": _code_for(secret, 1)}).status_code == 200


def test_recovery_code_logs_in_once_and_decrements(user_client, make_client):
    _, codes = _enrol(user_client)
    c = make_client()
    _password_step(c)
    r = c.post("/api/login/mfa", json={"code": codes[0]})
    assert r.status_code == 200, r.text
    assert r.json()["recovery_codes_remaining"] == 9
    d = make_client()
    _password_step(d)
    assert d.post("/api/login/mfa", json={"code": codes[0]}).status_code == 401
    assert user_client.get("/api/users/me/mfa").json()["recovery_codes_remaining"] == 9


def test_mfa_step_without_challenge_is_401(client):
    assert client.post("/api/login/mfa", json={"code": "123456"}).status_code == 401


def test_after_disable_login_is_single_step(user_client, make_client):
    from tests.conftest import PASSWORD

    secret, _ = _enrol(user_client)
    r = user_client.post(
        "/api/users/me/mfa/disable",
        json={"password": PASSWORD, "code": _code_for(secret, 1)},
    )
    assert r.status_code == 200, r.text
    c = make_client()
    r = _password_step(c)
    assert "mfa_required" not in r.json()
    assert ACCESS_TOKEN_COOKIE in c.cookies


def test_mfa_step_is_rate_limited(user_client, make_client, monkeypatch):
    import rate_limit

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    _enrol(user_client)
    c = make_client()
    _password_step(c)
    statuses = [
        c.post("/api/login/mfa", json={"code": "000000"}).status_code
        for _ in range(6)
    ]
    assert statuses[:5] == [401] * 5
    assert statuses[5] == 429


# ---------------------------------------------------------------------
# Consumed once (#408): a concurrent request spends the same factor between
# this request's read of the user row and its write. Deterministic, no
# threads: the verifier is wrapped so the competing write is committed
# through a side session right after this request's in-memory check passed.
# ---------------------------------------------------------------------

def _commit_on_alice(change):
    from sqlmodel import Session, select

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        u = s.exec(select(User).where(User.username == "alice")).one()
        change(u)
        s.add(u)
        s.commit()


def _race_first_call(monkeypatch, name, change):
    """Wrap `identity_proof.<name>`: its FIRST call returns what it would, then
    `change(result, user_row)` is committed by a side session."""
    import identity_proof

    original = getattr(identity_proof, name)
    calls = []

    def wrapper(*args, **kwargs):
        result = original(*args, **kwargs)
        if not calls and result is not None:
            _commit_on_alice(lambda u: change(result, u))
        calls.append(result)
        return result

    monkeypatch.setattr(identity_proof, name, wrapper)
    return calls


def _remove_code(code):
    def change(_result, u):
        u.mfa_recovery_codes = mfa.consume_recovery_code(u.mfa_recovery_codes, code)
    return change


def test_totp_spent_by_a_concurrent_login_is_refused(user_client, make_client, monkeypatch):
    secret, _ = _enrol(user_client)
    c = make_client()
    _password_step(c)

    def spend(step, u):
        u.mfa_last_used_step = step

    _race_first_call(monkeypatch, "verify_totp", spend)
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})
    assert r.status_code == 401, r.text
    assert ACCESS_TOKEN_COOKIE not in c.cookies


def test_recovery_code_spent_by_a_concurrent_login_is_refused(
    user_client, make_client, monkeypatch
):
    _, codes = _enrol(user_client)
    c = make_client()
    _password_step(c)
    _race_first_call(monkeypatch, "consume_recovery_code", _remove_code(codes[0]))
    r = c.post("/api/login/mfa", json={"code": codes[0]})
    assert r.status_code == 401, r.text
    assert ACCESS_TOKEN_COOKIE not in c.cookies
    assert user_client.get("/api/users/me/mfa").json()["recovery_codes_remaining"] == 9


def test_a_concurrent_use_of_another_recovery_code_does_not_block_this_one(
    user_client, make_client, monkeypatch
):
    _, codes = _enrol(user_client)
    c = make_client()
    _password_step(c)
    _race_first_call(monkeypatch, "consume_recovery_code", _remove_code(codes[1]))
    r = c.post("/api/login/mfa", json={"code": codes[0]})
    assert r.status_code == 200, r.text
    assert r.json()["recovery_codes_remaining"] == 8
    # Both are spent: neither was written back over the other.
    for used in codes[:2]:
        d = make_client()
        _password_step(d)
        assert d.post("/api/login/mfa", json={"code": used}).status_code == 401


def test_regenerating_with_a_totp_spent_concurrently_is_refused(user_client, monkeypatch):
    secret, _ = _enrol(user_client)

    def spend(step, u):
        u.mfa_last_used_step = step

    _race_first_call(monkeypatch, "verify_totp", spend)
    r = user_client.post(
        "/api/users/me/mfa/recovery-codes", json={"code": _code_for(secret, 1)}
    )
    assert r.status_code == 403, r.text  # signed in: never a 401 (#455)

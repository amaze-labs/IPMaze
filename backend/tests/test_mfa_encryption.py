"""TOTP secrets encrypted with a key of their own (#657): enrolment, sign-in
and turning it off, with a key, without one and with the wrong one."""
import base64
from uuid import UUID

import pytest
from sqlmodel import Session, select

import mfa
import rate_limit
from dependencies import ACCESS_TOKEN_COOKIE, engine
from models import User
from secret_box import load_key_ring
from tests.conftest import PASSWORD
from tests.test_mfa import _code_for, _enrol, _password_step

KEY_A = base64.b64encode(b"a" * 32).decode()
KEY_B = base64.b64encode(b"b" * 32).decode()


@pytest.fixture
def use_keys(monkeypatch):
    def _use(raw: str) -> None:
        monkeypatch.setattr(mfa, "KEY_RING", load_key_ring(raw))

    return _use


def _user() -> User:
    with Session(engine) as s:
        return s.exec(select(User).where(User.username == "alice")).one()


def test_setup_stores_the_secret_encrypted_and_shows_it_once(user_client, use_keys):
    use_keys(KEY_A)
    body = user_client.post("/api/users/me/mfa/setup", json={"password": PASSWORD}).json()
    stored = _user().mfa_secret
    assert stored.startswith("v1:") and body["secret"] not in stored
    assert len(body["secret"]) == 32 and body["secret"] in body["otpauth_uri"]


def test_enable_login_and_disable_work_with_a_key(user_client, make_client, use_keys):
    use_keys(KEY_A)
    secret, codes = _enrol(user_client)
    c = make_client()
    _password_step(c)
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})
    assert r.status_code == 200, r.text
    assert _user().mfa_secret.startswith("v1:")
    r = c.post("/api/users/me/mfa/disable", json={"password": PASSWORD, "code": codes[0]})
    assert r.status_code == 200, r.text
    assert _user().mfa_secret is None


def test_without_a_key_everything_is_as_before(user_client):
    assert mfa.KEY_RING is None
    secret, _ = _enrol(user_client)
    assert _user().mfa_secret == secret


def test_a_cleartext_row_still_verifies_once_a_key_is_set(user_client, make_client, use_keys):
    secret, _ = _enrol(user_client)
    use_keys(KEY_A)
    c = make_client()
    _password_step(c)
    assert c.post("/api/login/mfa", json={"code": _code_for(secret, 1)}).status_code == 200


def test_a_value_copied_to_another_account_does_not_open(use_keys):
    use_keys(KEY_A)
    one, two = UUID(int=1), UUID(int=2)
    sealed = mfa.seal_secret(one, "S" * 32)
    assert mfa.open_secret(one, sealed) == "S" * 32
    with pytest.raises(mfa.SecretBoxError):
        mfa.open_secret(two, sealed)


@pytest.mark.parametrize("keys", [KEY_B, ""])
def test_an_unreadable_secret_is_a_503_and_spends_nothing(
    user_client, make_client, use_keys, monkeypatch, caplog, keys
):
    use_keys(KEY_A)
    secret, _ = _enrol(user_client)
    before = _user()
    use_keys(keys)
    failures = []
    monkeypatch.setattr(rate_limit.mfa_lockout, "failed", failures.append)
    c = make_client()
    _password_step(c)
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})
    assert (r.status_code, r.json()["code"]) == (503, "mfa_secret_unreadable")
    assert ACCESS_TOKEN_COOKIE not in c.cookies
    after = _user()
    assert (after.mfa_last_used_step, after.mfa_secret) == (before.mfa_last_used_step, before.mfa_secret)
    assert failures == []
    assert "MFA_ENCRYPTION_KEYS" in caplog.text
    assert before.mfa_secret not in caplog.text and secret not in caplog.text


def test_an_unreadable_enrolment_can_be_started_again(user_client, use_keys):
    use_keys(KEY_A)
    user_client.post("/api/users/me/mfa/setup", json={"password": PASSWORD})
    use_keys(KEY_B)
    r = user_client.post("/api/users/me/mfa/enable", json={"code": "123456"})
    assert (r.status_code, r.json()["code"]) == (503, "mfa_secret_unreadable")
    _enrol(user_client)
    assert user_client.get("/api/users/me/mfa").json()["enabled"] is True


def test_a_recovery_code_still_signs_in_when_the_secret_is_unreadable(
    user_client, make_client, use_keys
):
    use_keys(KEY_A)
    _, codes = _enrol(user_client)
    use_keys(KEY_B)
    c = make_client()
    _password_step(c)
    assert c.post("/api/login/mfa", json={"code": codes[0]}).status_code == 200

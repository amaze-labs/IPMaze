"""What a start does to the TOTP secrets already stored (#657): encrypts them,
moves them to a new first key, and stops when it can't read one."""
import base64
import logging
from pathlib import Path
from uuid import UUID

import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

import mfa
from dependencies import engine
from models import AuditEvent, User, UserApiToken
from secret_box import SecretBoxError, load_key_ring
from tests.conftest import PASSWORD, login, register
from tests.test_mfa import _code_for, _enrol, _password_step
from tests.test_mfa_encryption import KEY_A, KEY_B, use_keys  # noqa: F401

COLUMNS = ("mfa_secret", "mfa_enabled", "mfa_enabled_at", "mfa_recovery_codes", "mfa_last_used_step")


def _reseal() -> int:
    with Session(engine) as s:
        return mfa.reseal_secrets(s)


def _row(username: str) -> dict:
    with Session(engine) as s:
        return s.exec(select(User).where(User.username == username)).one().model_dump()


def _account(make_client, username: str):
    c = make_client()
    register(c, username)
    login(c, username)
    return c


def _enrolled(make_client, username: str) -> str:
    return _enrol(_account(make_client, username))[0]


def _opens(username: str, secret: str) -> bool:
    row = _row(username)
    return mfa.open_secret(row["id"], row["mfa_secret"]) == secret


def test_cleartext_rows_are_encrypted_once(make_client, use_keys):
    secrets = {name: _enrolled(make_client, name) for name in ("ann", "ben")}
    before = {name: _row(name) for name in secrets}
    use_keys(KEY_A)
    assert _reseal() == 2
    assert _reseal() == 0
    for name, secret in secrets.items():
        row = _row(name)
        assert row["mfa_secret"].startswith("v1:")
        assert {**row, "mfa_secret": secret} == before[name]
        c = make_client()
        _password_step(c, name)
        assert c.post("/api/login/mfa", json={"code": _code_for(secret, 1)}).status_code == 200


def test_a_new_first_key_takes_over(make_client, use_keys):
    use_keys(KEY_A)
    secret = _enrolled(make_client, "ann")
    use_keys(f"{KEY_B},{KEY_A}")
    assert _opens("ann", secret)
    assert _reseal() == 1
    use_keys(KEY_B)
    assert mfa.KEY_RING.is_current(_row("ann")["mfa_secret"])
    assert _opens("ann", secret)
    assert _reseal() == 0


def test_every_start_says_what_is_under_the_first_key(make_client, use_keys, caplog):
    """How the operator knows that the old key can go: a start that never saw
    the new one must not look like one that had nothing left to do."""
    _enrolled(make_client, "ann")
    with caplog.at_level(logging.INFO, logger=mfa.log.name):
        for keys, line in (
            (KEY_A, "1 under the first of 1 key(s) in MFA_ENCRYPTION_KEYS, 0 not"),
            (f"{KEY_B},{KEY_A}", "1 under the first of 2 key(s) in MFA_ENCRYPTION_KEYS, 0 not"),
            (KEY_B, "1 under the first of 1 key(s) in MFA_ENCRYPTION_KEYS, 0 not"),
        ):
            caplog.clear()
            use_keys(keys)
            _reseal()
            assert line in caplog.text


@pytest.mark.skipif(engine.dialect.name != "sqlite", reason="reads the SQLite file")
def test_the_clear_text_does_not_stay_in_the_database_file(make_client, use_keys):
    """SQLite leaves what an update replaces in the file, unless told not to."""
    secrets = [_enrolled(make_client, f"user{n}") for n in range(12)]
    use_keys(KEY_A)
    assert _reseal() == 12
    engine.dispose()
    raw = b"".join(f.read_bytes() for f in Path(engine.url.database).parent.glob("test.db*"))
    assert b"v1:" in raw
    assert [s for s in secrets if s.encode() in raw] == []


def test_a_pending_enrolment_is_kept(make_client, use_keys):
    c = _account(make_client, "ann")
    secret = c.post("/api/users/me/mfa/setup", json={"password": PASSWORD}).json()["secret"]
    use_keys(KEY_A)
    assert _reseal() == 1
    r = c.post("/api/users/me/mfa/enable", json={"code": pyotp.TOTP(secret).now()})
    assert r.status_code == 200, r.text


def test_a_missing_key_stops_before_any_write(make_client, use_keys):
    _enrolled(make_client, "ann")
    use_keys(KEY_B)
    _enrolled(make_client, "ben")
    key_id = mfa.KEY_RING.primary_id
    before = _row("ann"), _row("ben")
    use_keys(KEY_A)
    with pytest.raises(SecretBoxError) as stopped:
        _reseal()
    message = str(stopped.value)
    assert "MFA_ENCRYPTION_KEYS" in message and key_id in message
    assert "reset-unreadable" in message
    assert "ben" not in message and before[1]["mfa_secret"] not in message
    assert (_row("ann"), _row("ben")) == before


def test_encrypted_rows_and_no_key_stop_the_startup(app, make_client, use_keys):
    use_keys(KEY_A)
    _enrolled(make_client, "ann")
    before = _row("ann")
    use_keys("")
    with pytest.raises(SecretBoxError, match="MFA_ENCRYPTION_KEYS"):
        with TestClient(app):
            pass
    assert _row("ann") == before


def test_a_secret_changed_meanwhile_is_not_overwritten(make_client, use_keys, monkeypatch):
    _enrolled(make_client, "ann")
    use_keys(KEY_A)
    seal = mfa.seal_secret

    def _somebody_enrols_again(user_id: UUID, secret: str) -> str:
        with Session(engine) as other:
            user = other.get(User, user_id)
            user.mfa_secret = "NEWSECRET"
            other.add(user)
            other.commit()
        return seal(user_id, secret)

    monkeypatch.setattr(mfa, "seal_secret", _somebody_enrols_again)
    assert _reseal() == 0
    assert _row("ann")["mfa_secret"] == "NEWSECRET"


def test_no_key_and_enrolled_users_warns_without_names(make_client, use_keys, caplog):
    use_keys("")
    with caplog.at_level(logging.WARNING):
        assert _reseal() == 0
        assert "MFA_ENCRYPTION_KEYS" not in caplog.text
        secret = _enrolled(make_client, "ann")
        assert _reseal() == 0
    assert "MFA_ENCRYPTION_KEYS" in caplog.text
    assert "ann" not in caplog.text and secret not in caplog.text
    assert _row("ann")["mfa_secret"] == secret


def _three_accounts(make_client, use_keys) -> dict:
    """ann in clear text, ben under the key in use, cal under a lost one."""
    _enrolled(make_client, "ann")
    use_keys(KEY_A)
    _enrolled(make_client, "ben")
    use_keys(KEY_B)
    cal = _account(make_client, "cal")
    _enrol(cal)
    cal.post("/api/sites", json={"name": "site-a"}).raise_for_status()
    cal.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read"}).raise_for_status()
    use_keys(KEY_A)
    return {name: _row(name) for name in ("ann", "ben", "cal")}


def test_reset_unreadable_touches_only_what_no_key_opens(make_client, use_keys):
    before = _three_accounts(make_client, use_keys)
    with Session(engine) as s:
        assert mfa.reset_unreadable(s) == 1
    assert _row("ann") == before["ann"] and _row("ben") == before["ben"]
    off = dict.fromkeys(COLUMNS) | {"mfa_enabled": False}
    assert _row("cal") == before["cal"] | off
    with Session(engine) as s:
        assert s.exec(select(UserApiToken.name)).all() == ["script"]
        event = s.exec(select(AuditEvent).where(AuditEvent.action == "auth.mfa.reset")).one()
        assert event.target_id == str(before["cal"]["id"])
        assert mfa.reset_unreadable(s) == 0
    c = make_client()
    login(c, "cal")     # the password alone
    assert [site["name"] for site in c.get("/api/sites").json()] == ["site-a"]
    assert _reseal() == 1     # ann's; nothing stops the start any more


def test_the_reset_command_only_counts_until_it_is_confirmed(make_client, use_keys, capsys):
    before = _three_accounts(make_client, use_keys)
    assert mfa.main(["reset-unreadable"]) == 0
    assert "1 account" in capsys.readouterr().out and _row("cal") == before["cal"]
    assert mfa.main(["reset-unreadable", "--yes"]) == 0
    assert _row("cal")["mfa_enabled"] is False
    assert _row("ben") == before["ben"]

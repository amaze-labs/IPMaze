"""Confirming that an account is to be deleted (#681): one step at a time, in
order, each remembered for this session only."""

from __future__ import annotations

import hashlib
import re
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, select

import rate_limit
from dependencies import engine
from models import AccountDeletionProof
from tests.conftest import PASSWORD, give_email, login, prove_deletion, register
from tests.test_account_deletion import DELETION, mail  # noqa: F401
from tests.test_identity_proof import (
    WRONG,
    WRONG_PASSKEY,
    _answer,
    _authenticator,
    _change,
    _codes_left,
    _give_codes,
    _said,
    _same_session,
)
from tests.test_mfa import _code_for, _enrol
from tests.test_passkey_login import _public_url, _user  # noqa: F401
from tests.test_password_reset import smtp as _smtp  # noqa: F401

PROOF = f"{DELETION}/proof"
DONE = {"next": None, "email_sent": None}
CODE_SENT = {"next": "email", "email_sent": True}
WRONG_EMAIL_CODE = (403, "account_deletion_email_code_invalid")
SPENT = (403, "account_deletion_email_code_spent")


def _post(client, **step):
    return client.post(PROOF, json=step)


def _ok(client, **step) -> dict:
    r = _post(client, **step)
    assert r.status_code == 200, r.text
    return r.json()


def _missing(r) -> str:
    """The step a 403 says comes first."""
    assert _said(r) == (403, "account_deletion_proof_required"), r.text
    return r.json()["params"]["step"]


def _code_in(message) -> str:
    return re.search(r"^(\d{6}) is the code", message.get_content(), re.M).group(1)


def _other(code: str) -> str:
    return f"{(int(code) + 1) % 10**6:06d}"


def _row() -> AccountDeletionProof | None:
    with Session(engine) as s:
        return s.exec(select(AccountDeletionProof)).one_or_none()


@pytest.fixture
def emailed(user_client, mail):  # noqa: F811
    """alice, whose second and last step is the email code."""
    give_email("alice", "alice@example.com")
    return user_client


def test_the_steps_go_in_order(user_client, mail):  # noqa: F811
    secret, _ = _enrol(user_client)
    give_email("alice", "alice@example.com")

    assert _ok(user_client, password=PASSWORD) == {"next": "code", "email_sent": None}
    assert mail == []
    assert _ok(user_client, code=_code_for(secret, 1)) == CODE_SENT
    [message] = mail
    assert message["To"] == "alice@example.com"
    assert message["Subject"] == "Your code to delete your IPMaze account"
    assert "change your password" in message.get_content()
    assert _ok(user_client, email_code=_code_in(message)) == DONE


def test_with_a_password_only_one_step_is_enough(user_client):
    assert _ok(user_client, password=PASSWORD) == DONE


def test_a_step_out_of_order_is_refused(emailed, mail):  # noqa: F811
    assert _missing(_post(emailed, email_code="123456")) == "password"
    assert _missing(_post(emailed, send_email=True)) == "password"
    assert _missing(_post(emailed, code="123456")) == "password"
    assert _missing(_post(emailed, username="alice")) == "password"
    assert mail == [] and _row() is None


@pytest.mark.parametrize("body", [
    {}, {"send_email": False}, {"password": PASSWORD, "code": "123456"},
    {"email_code": "123456", "send_email": True}, {"email_code": "12345"}, {"email_code": "12345a"},
])
def test_one_step_at_a_time(user_client, body):
    assert user_client.post(PROOF, json=body).status_code == 422
    assert _row() is None


def test_a_wrong_password_spends_nothing(emailed, mail):  # noqa: F811
    assert _said(_post(emailed, password=WRONG)) == (403, "current_password_incorrect")
    assert _row() is None and mail == []


def test_a_code_works_once(user_client):
    secret, _ = _enrol(user_client)
    code = _code_for(secret, 1)
    _ok(user_client, password=PASSWORD)
    assert _ok(user_client, code=code) == DONE
    assert _ok(user_client, password=PASSWORD)["next"] == "code"
    assert _said(_post(user_client, code=code)) == (403, "mfa_invalid_code")


def test_a_code_out_of_order_is_not_spent(user_client):
    _, codes = _enrol(user_client)
    assert _missing(_post(user_client, code=codes[0])) == "password"
    assert _codes_left() == 10


@pytest.mark.parametrize("factor", ["code", "passkey"])
def test_a_recovery_code_does_for_the_second_step(user_client, factor):
    if factor == "code":
        _, codes = _enrol(user_client)
    else:
        _authenticator()
        codes = _give_codes()
    assert _ok(user_client, password=PASSWORD)["next"] == factor
    assert _said(_post(user_client, code="123456")) == (403, "mfa_invalid_code")
    assert _ok(user_client, code=codes[0]) == DONE
    assert _codes_left() == 9


def test_a_passkey_is_not_taken_when_the_code_is_due(user_client):
    _enrol(user_client)
    authenticator = _authenticator()
    _ok(user_client, password=PASSWORD)
    assert _missing(_post(user_client, passkey=_answer(user_client, authenticator))) == "code"


def test_a_passkey_only_account_uses_it_as_the_second_step(user_client, make_client):
    authenticator = _authenticator()
    register(make_client(), "bob")
    bobs = _authenticator("bob")
    assert _missing(_post(user_client, passkey=_answer(user_client, authenticator))) == "password"

    assert _ok(user_client, password=PASSWORD)["next"] == "passkey"
    assert _said(_post(user_client, passkey=_answer(user_client, bobs))) == WRONG_PASSKEY
    assert _ok(user_client, passkey=_answer(user_client, authenticator)) == DONE


def test_the_username_must_match_exactly(user_client, mail):  # noqa: F811
    _change("alice", password_hash=None, email="alice@example.com")
    assert _missing(_post(user_client, password=PASSWORD)) == "username"
    for name in ("Alice", "alice ", "bob"):
        assert _said(_post(user_client, username=name)) == (403, "account_deletion_username_mismatch")
    assert mail == []
    assert _ok(user_client, username="alice") == CODE_SENT
    # There is no password here to change.
    assert "password" not in mail[0].get_content()
    assert "somebody is signed in to your account" in " ".join(mail[0].get_content().split())
    assert _ok(user_client, email_code=_code_in(mail[0])) == DONE


def test_five_wrong_email_codes_kill_it(emailed, mail):  # noqa: F811
    _ok(emailed, password=PASSWORD)
    right = _code_in(mail[0])
    for _ in range(5):
        assert _said(_post(emailed, email_code=_other(right))) == WRONG_EMAIL_CODE
    assert _said(_post(emailed, email_code=right)) == SPENT

    assert _ok(emailed, send_email=True) == CODE_SENT
    assert _ok(emailed, email_code=_code_in(mail[1])) == DONE


def test_a_new_code_replaces_the_one_before(emailed, mail, monkeypatch):  # noqa: F811
    codes = iter([111111, 222222])
    monkeypatch.setattr("account_deletion.secrets.randbelow", lambda _: next(codes))
    _ok(emailed, password=PASSWORD)
    _ok(emailed, send_email=True)
    assert _said(_post(emailed, email_code="111111")) == WRONG_EMAIL_CODE
    assert _ok(emailed, email_code="222222") == DONE


def test_an_expired_proof_starts_over(emailed, mail):  # noqa: F811
    _ok(emailed, password=PASSWORD)
    with Session(engine) as s:
        row = s.exec(select(AccountDeletionProof)).one()
        left = row.expires_at - datetime.now(timezone.utc)
        assert timedelta(minutes=14) < left <= timedelta(minutes=15)
        row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        s.add(row)
        s.commit()
    assert _missing(_post(emailed, email_code=_code_in(mail[0]))) == "password"
    assert _ok(emailed, password=PASSWORD) == CODE_SENT


def test_another_session_of_the_same_user_starts_over(emailed, make_client, mail):  # noqa: F811
    _ok(emailed, password=PASSWORD)
    other = make_client()
    login(other, "alice")
    assert _missing(_post(other, email_code=_code_in(mail[0]))) == "password"
    # The same browser, another tab: the same session.
    assert _ok(_same_session(make_client, emailed), email_code=_code_in(mail[0])) == DONE
    # Starting in the other one is the end of the first one's.
    _ok(other, password=PASSWORD)
    assert _missing(_post(emailed, email_code=_code_in(mail[1]))) == "password"


@pytest.mark.parametrize("passed", [False, True], ids=["before", "after"])
def test_a_changed_address_voids_the_email_step(emailed, mail, passed):  # noqa: F811
    _ok(emailed, password=PASSWORD)
    code = _code_in(mail[0])
    if passed:
        assert _ok(emailed, email_code=code) == DONE
    give_email("alice", "elsewhere@example.com")
    assert _said(_post(emailed, email_code=code)) == SPENT
    assert _ok(emailed, send_email=True) == CODE_SENT
    assert mail[1]["To"] == "elsewhere@example.com"
    assert _ok(emailed, email_code=_code_in(mail[1])) == DONE


def test_over_the_mail_budget_the_step_stays(emailed, mail, monkeypatch):  # noqa: F811
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setitem(rate_limit._MAIL_LIMITS, "deletion", {
        "recipient": rate_limit.RateLimiter(capacity=1, window_seconds=3600.0),
        "instance": rate_limit.RateLimiter(capacity=100, window_seconds=3600.0),
    })
    _ok(emailed, password=PASSWORD)
    assert _ok(emailed, send_email=True) == {"next": "email", "email_sent": False}
    assert len(mail) == 1
    # The one that did leave still works.
    assert _ok(emailed, email_code=_code_in(mail[0])) == DONE
    # Starting over without a mail: no code is right.
    assert _ok(emailed, password=PASSWORD) == {"next": "email", "email_sent": False}
    assert _said(_post(emailed, email_code=_code_in(mail[0]))) == SPENT


def test_wrong_passwords_are_limited(user_client, monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    said = [_post(user_client, password=WRONG).status_code for _ in range(11)]
    assert said == [403] * 10 + [429]


def test_the_code_is_not_stored_in_clear(emailed, mail):  # noqa: F811
    _ok(emailed, password=PASSWORD)
    row, code = _row(), _code_in(mail[0])
    assert len(row.email_code_hash) == 64
    # Six digits are guessed in no time from a plain hash of them.
    assert row.email_code_hash != hashlib.sha256(code.encode()).hexdigest()
    assert code not in str(row.model_dump(exclude={"email_code_hash", "expires_at", "user_id", "jti"}))


def test_a_token_confirms_nothing(user_client, make_client):
    r = user_client.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read-write"})
    c = make_client()
    c.headers["Authorization"] = f"Bearer {r.json()['token']}"
    assert _said(_post(c, password=PASSWORD)) == (403, "account_delete_browser_only")


def test_a_session_that_ends_meanwhile_confirms_nothing(user_client, make_client, monkeypatch):
    import account_deletion
    from tests.test_identity_proof import SESSION_OVER, SIGN_OUT_EVERYWHERE, _ending, _right_after

    _right_after(
        monkeypatch, account_deletion, "verify_password",
        _ending(SIGN_OUT_EVERYWHERE, make_client, user_client),
    )
    assert _said(_post(user_client, password=PASSWORD)) == SESSION_OVER
    assert _row() is None


def test_once_done_a_step_sent_again_changes_nothing(emailed, mail):  # noqa: F811
    _ok(emailed, password=PASSWORD)
    code = _code_in(mail[0])
    _ok(emailed, email_code=code)
    assert _ok(emailed, email_code=code) == DONE
    assert _ok(emailed, send_email=True) == DONE and len(mail) == 1


def test_the_helper_leaves_nothing_to_confirm(user_client):
    prove_deletion(user_client)
    assert _row().jti

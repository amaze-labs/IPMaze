"""The second factor has a growing lockout per account (#473). Five codes a
minute, forever, let someone who has the password try ~7,200 codes a day;
now every 10 wrong codes in a row close the step for 15 minutes, then 30,
an hour… up to a day, and a sign-in that completes starts over."""

import pytest
from sqlmodel import Session, select

import rate_limit
from dependencies import engine
from models import AuditEvent
from rate_limit import RateLimiter
from tests.test_mfa import _code_for, _enrol, _password_step


@pytest.fixture
def clock(monkeypatch):
    now = [1_000_000.0]
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit.mfa_lockout, "_now", lambda: now[0])
    monkeypatch.setattr(rate_limit.mfa_lockout, "_state", {})
    # The per-minute limits are not what is tested here — and fresh ones, so
    # this file's sign-ins don't spend the budget of the tests after it.
    for name in ("login_ip_limiter", "login_username_limiter", "login_username_overflow_limiter"):
        monkeypatch.setattr(rate_limit, name, RateLimiter(10_000, 60))
    import routers.mfa as mfa_router
    monkeypatch.setattr(mfa_router, "mfa_login_ip_limiter", RateLimiter(10_000, 60))
    monkeypatch.setattr(mfa_router, "mfa_login_user_limiter", RateLimiter(10_000, 60))
    return now


def _codes(c, code, n):
    return [c.post("/api/login/mfa", json={"code": code}).status_code for _ in range(n)]


def test_ten_wrong_codes_close_the_step_and_the_lock_grows(user_client, make_client, clock):
    secret, _ = _enrol(user_client)
    c = make_client()
    _password_step(c)

    assert _codes(c, "000000", 10) == [401] * 10
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})   # even the right one
    assert r.status_code == 429
    assert 890 <= int(r.headers["retry-after"]) <= 900
    with Session(engine) as s:
        assert len(s.exec(select(AuditEvent).where(AuditEvent.action == "auth.login.mfa_locked")).all()) == 1

    clock[0] += 901
    _password_step(c)                       # the challenge cookie lived 5 minutes
    assert _codes(c, "000000", 10) == [401] * 10
    r = c.post("/api/login/mfa", json={"code": "000000"})
    assert r.status_code == 429
    assert 1790 <= int(r.headers["retry-after"]) <= 1800   # twice as long


def test_a_completed_sign_in_starts_over(user_client, make_client, clock):
    secret, _ = _enrol(user_client)
    c = make_client()
    _password_step(c)
    assert _codes(c, "000000", 9) == [401] * 9
    r = c.post("/api/login/mfa", json={"code": _code_for(secret, 1)})
    assert r.status_code == 200, r.text
    d = make_client()
    _password_step(d)
    assert _codes(d, "000000", 9) == [401] * 9       # a fresh budget, not 1 left


def test_a_recovery_code_still_signs_the_owner_in_while_locked(user_client, make_client, clock):
    """Someone with the password can lock the step; the owner's recovery
    code still works, and wrong recovery codes don't extend the lock."""
    secret, recovery = _enrol(user_client)
    c = make_client()
    _password_step(c)
    assert _codes(c, "000000", 10) == [401] * 10
    assert c.post("/api/login/mfa", json={"code": "000000"}).status_code == 429
    assert _codes(c, "aaaaa-aaaaa", 10) == [401] * 10        # not counted
    r = c.post("/api/login/mfa", json={"code": recovery[0]})
    assert r.status_code == 200, r.text

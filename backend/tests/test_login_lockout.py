"""The per-username login limit can't be used to keep an account locked out
(#309). Once a username is over its limit, a caller whose IP has been idle
for a whole minute still gets one try, and only a correct password gets in;
those tries are capped per username, so a distributed spray stays bounded."""

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from models import AuditEvent
from tests.conftest import PASSWORD, register


@pytest.fixture
def limits(monkeypatch):
    import rate_limit

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    for name, capacity in (
        ("login_ip_limiter", 5),
        ("login_username_limiter", 5),
        ("login_username_overflow_limiter", 2),
    ):
        monkeypatch.setattr(rate_limit, name, rate_limit.RateLimiter(capacity, 60.0))
    # `register` (3/min per IP) is bound by name in the users router.
    monkeypatch.setattr("routers.users.register_limiter", rate_limit.RateLimiter(100, 60.0))


@pytest.fixture
def from_ip(app, _server):
    def _make(ip: str) -> TestClient:
        return TestClient(app, client=(ip, 50000))

    return _make


def _login(c, password):
    return c.post("/api/login", json={"username": "alice", "password": password})


def _failed_rows():
    from dependencies import engine

    with Session(engine) as s:
        return len(s.exec(select(AuditEvent).where(AuditEvent.action == "auth.login.failed")).all())


@pytest.fixture
def locked(client, from_ip, limits):
    """alice exists, and five wrong passwords from 10.0.0.1 used up her limit."""
    register(client, "alice")
    attacker = from_ip("10.0.0.1")
    assert [_login(attacker, "wrong-password").status_code for _ in range(5)] == [401] * 5
    assert _login(attacker, PASSWORD).status_code == 429
    return attacker


def test_the_owner_signs_in_from_an_idle_ip(locked, from_ip):
    assert _login(from_ip("10.0.0.2"), PASSWORD).status_code == 200


def test_a_wrong_password_from_an_idle_ip_is_still_throttled(locked, from_ip):
    before = _failed_rows()
    probe = from_ip("10.0.0.3")
    r = _login(probe, "wrong-password")
    assert r.status_code == 429
    assert "Retry-After" in r.headers
    assert _failed_rows() == before + 1  # the password was checked: audited
    # The IP is no longer idle: even the right password waits now.
    assert _login(probe, PASSWORD).status_code == 429


def test_the_idle_ip_tries_are_capped_per_username(locked, from_ip):
    assert _login(from_ip("10.0.0.4"), "wrong-password").status_code == 429
    assert _login(from_ip("10.0.0.5"), "wrong-password").status_code == 429
    # The cap (2 here) is spent: a fresh IP waits, right password or not.
    assert _login(from_ip("10.0.0.6"), PASSWORD).status_code == 429


def test_an_unlocked_username_is_unchanged(client, from_ip, limits):
    register(client, "alice")
    c = from_ip("10.0.0.7")
    assert _login(c, "wrong-password").status_code == 401
    assert _login(c, PASSWORD).status_code == 200

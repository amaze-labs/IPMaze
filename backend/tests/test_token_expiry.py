"""API tokens that expire (#741), of either kind: refused from the moment
itself, before anything else is looked at or recorded, and never revived."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from sqlmodel import Session, select

import token_expiry
from dependencies import engine
from models import AuditEvent, TenantToken, TokenAddress, UserApiToken
from tests.conftest import join, login, register

MINE = "/api/users/me/api-tokens"
END = datetime(2050, 1, 1, 12, tzinfo=timezone.utc)
KINDS = ["personal", "service"]


@pytest.fixture
def tenant(user_client) -> str:
    return user_client.post("/api/tenants", json={"name": "Acme Labs"}).json()["id"]


class Tokens:
    """One kind of token, minted and edited from Alice's browser."""

    def __init__(self, client, make_client, tenant, kind):
        self.client, self.make_client, self.tenant, self.kind = client, make_client, tenant, kind
        self.model = UserApiToken if kind == "personal" else TenantToken
        self.url = MINE if kind == "personal" else f"/api/tenants/{tenant}/tokens"
        self.audit = "user.api_token" if kind == "personal" else "tenant_token"

    def post(self, **fields):
        level = {"scope": "read-write"} if self.kind == "personal" else {"role": "manager"}
        return self.client.post(self.url, json={"name": "script", **level, **fields})

    def make(self, **fields) -> dict:
        r = self.post(**fields)
        assert r.status_code == 201, r.text
        return r.json()

    def patch(self, made, **fields):
        return self.client.patch(f"{self.url}/{made['id']}", json=fields)

    def call(self, made, method="GET", **kw):
        c = self.make_client()
        c.headers["Authorization"] = f"Bearer {made['token']}"
        c.headers["X-Tenant-ID"] = self.tenant
        return c.request(method, "/api/sites", **kw)

    def row(self, made):
        with Session(engine) as s:
            return s.get(self.model, UUID(made["id"]))

    def expire(self, made) -> None:
        with Session(engine) as s:
            row = s.get(self.model, UUID(made["id"]))
            row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
            s.add(row)
            s.commit()

    def events(self, action) -> list[dict]:
        with Session(engine) as s:
            rows = s.exec(select(AuditEvent).where(AuditEvent.action == f"{self.audit}.{action}")).all()
            return [row.event_metadata for row in rows]


@pytest.fixture(params=KINDS)
def tokens(request, user_client, make_client, tenant) -> Tokens:
    return Tokens(user_client, make_client, tenant, request.param)


def _at(monkeypatch, moment: datetime) -> None:
    monkeypatch.setattr(token_expiry, "_now", lambda: moment)


def test_it_works_until_the_moment_and_not_from_it(tokens, monkeypatch):
    made = tokens.make(expires_at=END.isoformat())
    _at(monkeypatch, END - timedelta(microseconds=1))
    assert tokens.call(made).status_code == 200
    for late in (END, END + timedelta(days=400)):
        _at(monkeypatch, late)
        r = tokens.call(made)
        assert (r.status_code, r.json()["code"]) == (401, "token_expired")
        assert tokens.call(made, "POST", json={"name": "s"}).status_code == 401


def test_without_a_date_it_never_expires(tokens, monkeypatch):
    made = tokens.make()
    assert made["expires_at"] is None
    _at(monkeypatch, datetime(9000, 1, 1, tzinfo=timezone.utc))
    assert tokens.call(made).status_code == 200


def test_the_moment_is_the_same_in_any_time_zone(tokens):
    made = tokens.make(expires_at="2050-01-01T14:00:00+02:00")
    assert datetime.fromisoformat(made["expires_at"]) == END
    listed = tokens.client.get(tokens.url).json()
    assert datetime.fromisoformat(listed[0]["expires_at"]) == END
    assert tokens.row(made).expires_at == END


@pytest.mark.parametrize("value", ["2020-01-01T00:00:00Z", "0001-01-01T00:00:00+14:00"])
def test_a_date_gone_by_is_refused(tokens, value):
    made = tokens.make(expires_at=END.isoformat())
    for r in (tokens.post(expires_at=value), tokens.patch(made, expires_at=value)):
        assert r.status_code == 422
        assert "token_expiry_past" in r.text
    assert tokens.row(made).expires_at == END


def test_a_date_with_no_time_zone_is_refused(tokens):
    assert tokens.post(expires_at="2050-01-01T12:00:00").status_code == 422


def test_the_date_is_moved_kept_and_taken_off(tokens):
    made = tokens.make(expires_at=END.isoformat())
    later = END + timedelta(days=30)

    assert tokens.patch(made, name="renamed").json()["expires_at"] is not None
    assert tokens.row(made).expires_at == END
    assert tokens.events("expiry") == []

    r = tokens.patch(made, expires_at=later.isoformat())
    assert datetime.fromisoformat(r.json()["expires_at"]) == later
    r = tokens.patch(made, expires_at=None)
    assert r.status_code == 200 and r.json()["expires_at"] is None
    assert tokens.patch(made, expires_at=None).status_code == 200  # nothing moved, nothing logged

    moved = [(e["previous_expires_at"], e["expires_at"]) for e in tokens.events("expiry")]
    assert moved == [(END.isoformat(), later.isoformat()), (later.isoformat(), None)]


def test_the_creation_is_logged_with_its_date(tokens):
    tokens.make(expires_at=END.isoformat())
    tokens.make()
    dates = [e.get("expires_at") for e in tokens.events("create")]
    assert sorted(dates, key=str) == [END.isoformat(), None]


def test_an_expired_token_is_only_deleted(tokens):
    made = tokens.make(expires_at=END.isoformat())
    tokens.expire(made)
    before = tokens.row(made)
    for change in ({"expires_at": END.isoformat()}, {"expires_at": None}, {"name": "x"}, {"limits": None}, {}):
        r = tokens.patch(made, **change)
        assert (r.status_code, r.json()["code"]) == (409, "token_expired_no_change"), change
    assert tokens.row(made) == before
    assert tokens.call(made).status_code == 401
    assert [t["id"] for t in tokens.client.get(tokens.url).json()] == [made["id"]]
    assert tokens.client.delete(f"{tokens.url}/{made['id']}").status_code in (200, 204)
    assert tokens.client.get(tokens.url).json() == []


def test_an_expired_call_leaves_no_trace(tokens):
    made = tokens.make(expires_at=END.isoformat())
    tokens.expire(made)
    tokens.call(made)
    assert tokens.row(made).last_used_at is None
    with Session(engine) as s:
        assert s.exec(select(TokenAddress)).all() == []


def test_expired_calls_are_not_counted_as_guesses(tokens, monkeypatch):
    """The rate limit on invalid tokens is for who tries values: a script left
    running with an expired one must not lock out its whole address."""
    import rate_limit

    counted = []
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit.invalid_token_limiter, "hit", lambda key: counted.append(key))
    made = tokens.make(expires_at=END.isoformat())
    tokens.expire(made)
    assert tokens.call(made).json()["code"] == "token_expired"
    assert counted == []
    assert tokens.call({"token": made["token"] + "x"}).json()["code"] == "invalid_token"
    assert len(counted) == 1


def test_an_expired_token_is_refused_where_only_the_person_is_asked(user_client, make_client, tenant):
    tokens = Tokens(user_client, make_client, tenant, "personal")
    made = tokens.make(expires_at=END.isoformat())
    tokens.expire(made)
    c = make_client()
    c.headers["Authorization"] = f"Bearer {made['token']}"
    for path in ("/api/users/me", "/api/tenants", f"/api/tenants/{tenant}", "/api/token-limits"):
        r = c.get(path)
        assert (r.status_code, r.json()["code"]) == (401, "token_expired"), path


def test_only_an_admin_moves_the_date_of_a_service_token(user_client, make_client, tenant):
    tokens = Tokens(user_client, make_client, tenant, "service")
    made = tokens.make(expires_at=END.isoformat())
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    join(user_client, bob, tenant, "bob", "manager")
    assert bob.patch(f"{tokens.url}/{made['id']}", json={"expires_at": None}).status_code == 403
    assert tokens.row(made).expires_at == END

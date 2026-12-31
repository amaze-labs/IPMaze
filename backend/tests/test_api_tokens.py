"""Personal API tokens (#319): several per user, named, hashed, `read` or
`read-write`, shown once, managed from a browser session only."""

from __future__ import annotations

import hashlib

import pytest
from datetime import timedelta

from sqlmodel import Session, select

from conftest import join, login, register

SITE = {"name": "site-a", "latitude": 45.0, "longitude": 9.0}


def _create(c, name="ci", scope="read-write"):
    r = c.post("/api/users/me/api-tokens", json={"name": name, "scope": scope})
    assert r.status_code == 201, r.text
    return r.json()


def _bearer(make_client, token):
    c = make_client()
    c.headers["Authorization"] = f"Bearer {token}"
    return c


def _row(token_id):
    from dependencies import engine
    from models import UserApiToken

    with Session(engine) as s:
        return s.get(UserApiToken, token_id)


def test_created_once_listed_without_the_token(user_client):
    made = _create(user_client, "prometheus", "read")
    assert made["token"].startswith("ipmz_")
    assert made["hint"] == made["token"][-4:]
    assert made["scope"] == "read" and made["last_used_at"] is None

    listed = user_client.get("/api/users/me/api-tokens").json()
    assert [t["name"] for t in listed] == ["prometheus"]
    assert "token" not in listed[0] and "token_hash" not in listed[0]

    from uuid import UUID
    row = _row(UUID(made["id"]))
    assert row.token_hash == hashlib.sha256(made["token"].encode()).hexdigest()


def test_bad_scope_and_empty_name_are_422(user_client):
    r = user_client.post("/api/users/me/api-tokens", json={"name": "x", "scope": "admin"})
    assert r.status_code == 422
    r = user_client.post("/api/users/me/api-tokens", json={"name": "", "scope": "read"})
    assert r.status_code == 422


def test_read_write_token_reads_and_writes(user_client, make_client):
    c = _bearer(make_client, _create(user_client)["token"])
    assert c.post("/api/sites", json=SITE).status_code == 201
    assert c.get("/api/sites").status_code == 200


def test_read_token_never_writes(user_client, make_client):
    c = _bearer(make_client, _create(user_client, scope="read")["token"])
    assert c.get("/api/sites").status_code == 200
    assert c.get("/api/users/me").status_code == 200
    # A resource write, a workspace write and an account write: all refused.
    r = c.post("/api/sites", json=SITE)
    assert r.status_code == 403 and r.json()["detail"] == "This API token is read-only"
    assert c.post("/api/tenants", json={"name": "acme"}).status_code == 403
    assert c.post("/api/personal/convert-to-tenant", json={"name": "acme"}).status_code == 403
    assert c.delete("/api/users/me").status_code == 403
    assert user_client.get("/api/sites").json() == []


def test_read_write_token_of_a_viewer_is_read_only_in_the_tenant(user_client, make_client):
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()
    other = make_client()
    register(other, "bob")
    login(other, "bob")
    join(user_client, other, tenant["id"], "bob", "viewer")
    assert other.post("/api/personal").status_code == 200
    c = _bearer(make_client, _create(other)["token"])
    hdrs = {"X-Tenant-ID": tenant["id"]}
    assert c.get("/api/sites", headers=hdrs).status_code == 200
    assert c.post("/api/sites", json=SITE, headers=hdrs).status_code == 403
    assert c.post("/api/sites", json=SITE).status_code == 201  # own personal scope


def test_rename_and_revoke(user_client, make_client):
    made = _create(user_client, "old")
    c = _bearer(make_client, made["token"])
    r = user_client.patch(f"/api/users/me/api-tokens/{made['id']}", json={"name": "new"})
    assert r.status_code == 200 and r.json()["name"] == "new"
    assert r.json()["scope"] == "read-write"  # a rename leaves the scope

    assert user_client.delete(f"/api/users/me/api-tokens/{made['id']}").status_code == 200
    assert c.get("/api/sites").status_code == 401
    assert user_client.get("/api/users/me/api-tokens").json() == []


def test_lowering_the_scope_keeps_the_token_and_stops_its_writes(user_client, make_client):
    made = _create(user_client, "ci")
    c = _bearer(make_client, made["token"])
    assert c.post("/api/sites", json=SITE).status_code == 201

    r = user_client.patch(f"/api/users/me/api-tokens/{made['id']}", json={"scope": "read"})
    assert r.status_code == 200
    assert r.json()["scope"] == "read" and r.json()["name"] == "ci"
    # The same token: it still reads, it no longer writes.
    assert c.get("/api/sites").status_code == 200
    assert c.post("/api/sites", json={**SITE, "name": "Another"}).status_code == 403


def test_raising_the_scope_is_refused_and_changes_nothing(user_client, make_client):
    made = _create(user_client, "scraper", scope="read")
    r = user_client.patch(
        f"/api/users/me/api-tokens/{made['id']}", json={"name": "renamed", "scope": "read-write"}
    )
    assert r.status_code == 422 and r.json()["code"] == "api_token_scope_raise"
    listed = user_client.get("/api/users/me/api-tokens").json()
    assert listed[0]["scope"] == "read" and listed[0]["name"] == "scraper"
    c = _bearer(make_client, made["token"])
    assert c.post("/api/sites", json=SITE).status_code == 403


def test_same_scope_and_bad_scope(user_client):
    made = _create(user_client, "ci", scope="read")
    url = f"/api/users/me/api-tokens/{made['id']}"
    assert user_client.patch(url, json={"scope": "read"}).status_code == 200
    assert user_client.patch(url, json={"scope": "admin"}).status_code == 422


def test_revoking_one_leaves_the_others(user_client, make_client):
    a, b = _create(user_client, "a"), _create(user_client, "b")
    user_client.delete(f"/api/users/me/api-tokens/{a['id']}")
    assert _bearer(make_client, a["token"]).get("/api/sites").status_code == 401
    assert _bearer(make_client, b["token"]).get("/api/sites").status_code == 200


def test_another_users_token_is_404(user_client, make_client):
    made = _create(user_client)
    other = make_client()
    register(other, "bob")
    login(other, "bob")
    assert other.patch(f"/api/users/me/api-tokens/{made['id']}", json={"name": "x"}).status_code == 404
    assert other.delete(f"/api/users/me/api-tokens/{made['id']}").status_code == 404
    assert other.get("/api/users/me/api-tokens").json() == []


def test_a_token_never_manages_tokens(user_client, make_client):
    made = _create(user_client)
    c = _bearer(make_client, made["token"])
    assert c.get("/api/users/me/api-tokens").status_code == 403
    assert c.post("/api/users/me/api-tokens", json={"name": "x", "scope": "read"}).status_code == 403
    assert c.patch(f"/api/users/me/api-tokens/{made['id']}", json={"name": "x"}).status_code == 403
    assert c.delete(f"/api/users/me/api-tokens/{made['id']}").status_code == 403


def test_unknown_token_is_401(make_client):
    assert _bearer(make_client, "ipmz_nope").get("/api/sites").status_code == 401


def test_last_used_is_written_at_most_once_a_minute(user_client, make_client):
    from uuid import UUID

    from dependencies import engine
    from models import UserApiToken

    made = _create(user_client)
    c = _bearer(make_client, made["token"])
    c.get("/api/sites")
    first = _row(UUID(made["id"])).last_used_at
    assert first is not None
    c.get("/api/sites")
    assert _row(UUID(made["id"])).last_used_at == first

    # A minute later, the next request moves it.
    with Session(engine) as s:
        row = s.get(UserApiToken, UUID(made["id"]))
        row.last_used_at = first - timedelta(minutes=2)
        s.add(row)
        s.commit()
    c.get("/api/sites")
    assert _row(UUID(made["id"])).last_used_at > first - timedelta(minutes=2)
    listed = user_client.get("/api/users/me/api-tokens").json()
    assert listed[0]["last_used_at"] is not None


def test_audit_carries_the_name_never_the_token(user_client):
    from dependencies import engine
    from models import AuditEvent

    made = _create(user_client, "backup-cron")
    user_client.patch(f"/api/users/me/api-tokens/{made['id']}", json={"scope": "read"})
    user_client.delete(f"/api/users/me/api-tokens/{made['id']}")
    with Session(engine) as s:
        rows = s.exec(
            select(AuditEvent).where(AuditEvent.action.like("user.api_token.%"))
        ).all()
    assert {r.action for r in rows} == {
        "user.api_token.create",
        "user.api_token.scope",
        "user.api_token.revoke",
    }
    lowered = next(r for r in rows if r.action == "user.api_token.scope")
    assert "read-write" in str(lowered.model_dump()) and "'read'" in str(lowered.model_dump())
    for r in rows:
        blob = str(r.model_dump())
        assert "backup-cron" in blob and made["token"] not in blob

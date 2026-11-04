"""Workspace service tokens (#323): hashed like personal tokens, shown once,
with their last use."""

from __future__ import annotations

import hashlib
from uuid import UUID

from sqlmodel import Session


def _tenant_token(api, role="viewer"):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    r = api.c.post(f"/api/tenants/{tenant['id']}/tokens", json={"name": "prom", "role": role})
    assert r.status_code == 201, r.text
    return tenant, r.json()


def test_shown_once_stored_as_a_hash(api):
    from dependencies import engine
    from models import TenantToken

    tenant, made = _tenant_token(api)
    assert made["token"].startswith("ipmzt_") and made["hint"] == made["token"][-4:]
    (listed,) = api.c.get(f"/api/tenants/{tenant['id']}/tokens").json()
    assert "token" not in listed and listed["hint"] == made["hint"]
    assert listed["last_used_at"] is None
    r = api.c.patch(f"/api/tenants/{tenant['id']}/tokens/{made['id']}", json={"name": "scraper"})
    assert r.status_code == 200 and "token" not in r.json()
    with Session(engine) as s:
        row = s.get(TenantToken, UUID(made["id"]))
        assert row.token_hash == hashlib.sha256(made["token"].encode()).hexdigest()


def test_authenticates_records_last_use_and_revokes(api, make_client):
    tenant, made = _tenant_token(api, role="manager")
    c = make_client()
    c.headers["Authorization"] = f"Bearer {made['token']}"
    r = c.post("/api/sites", json={"name": "site-a", "latitude": 1, "longitude": 1})
    assert r.status_code == 201, r.text
    assert r.json()["tenant_id"] == tenant["id"]
    (listed,) = api.c.get(f"/api/tenants/{tenant['id']}/tokens").json()
    assert listed["last_used_at"] is not None

    assert api.c.delete(f"/api/tenants/{tenant['id']}/tokens/{made['id']}").status_code == 200
    assert c.get("/api/sites").status_code == 401

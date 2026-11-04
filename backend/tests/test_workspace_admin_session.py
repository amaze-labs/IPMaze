"""Workspace administration needs the browser session (#325): a personal
`ipmz_` token — even `read-write`, held by the workspace's admin — never
manages members or service tokens, nor deletes or converts a workspace.
Reads and data routes stay scriptable."""

from __future__ import annotations

import pytest

from conftest import register

DETAIL = "Workspace administration requires a browser session, not an API token"


@pytest.fixture
def setup(user_client, make_client):
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()
    other = make_client()
    register(other, "bob")
    bob = user_client.post(
        f"/api/tenants/{tenant['id']}/members", json={"identifier": "bob", "role": "viewer"}
    ).json()
    svc = user_client.post(
        f"/api/tenants/{tenant['id']}/tokens", json={"name": "prom", "role": "viewer"}
    ).json()
    tok = user_client.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}
    ).json()["token"]
    c = make_client()
    c.headers["Authorization"] = f"Bearer {tok}"
    return tenant["id"], bob["user_id"], svc["id"], c


def _admin_calls(t, member, token):
    return [
        ("delete", f"/api/tenants/{t}", None),
        ("post", f"/api/tenants/{t}/members", {"identifier": "alice", "role": "admin"}),
        ("patch", f"/api/tenants/{t}/members/{member}", {"role": "admin"}),
        ("delete", f"/api/tenants/{t}/members/{member}", None),
        ("post", f"/api/tenants/{t}/tokens", {"name": "x", "role": "manager"}),
        ("get", f"/api/tenants/{t}/tokens", None),
        ("patch", f"/api/tenants/{t}/tokens/{token}", {"name": "y"}),
        ("delete", f"/api/tenants/{t}/tokens/{token}", None),
        ("post", f"/api/tenants/{t}/convert-to-personal", None),
        ("post", "/api/personal/convert-to-tenant", {"name": "mine"}),
        ("delete", "/api/personal", None),
    ]


def test_a_token_cannot_administer_a_workspace(setup, user_client):
    t, member, token, c = setup
    for method, path, body in _admin_calls(t, member, token):
        r = c.request(method.upper(), path, json=body)
        assert r.status_code == 403, (method, path, r.status_code, r.text)
        assert r.json()["detail"] == DETAIL, (method, path)
    # Nothing moved: the member, the service token and the workspace are there.
    assert {m["username"] for m in user_client.get(f"/api/tenants/{t}/members").json()} == {"alice", "bob"}
    assert len(user_client.get(f"/api/tenants/{t}/tokens").json()) == 1


def test_reads_and_data_stay_scriptable(setup):
    t, _, _, c = setup
    assert c.get("/api/tenants").status_code == 200
    assert c.get(f"/api/tenants/{t}").status_code == 200
    assert c.get(f"/api/tenants/{t}/members").status_code == 200
    assert c.get(f"/api/tenants/{t}/audit").status_code == 200
    assert c.put(f"/api/tenants/{t}", json={"name": "acme-2"}).status_code == 200
    r = c.post("/api/sites", json={"name": "s", "latitude": 1, "longitude": 1}, headers={"X-Tenant-ID": t})
    assert r.status_code == 201, r.text


def test_the_browser_session_still_administers(setup, user_client):
    t, member, token, _ = setup
    assert user_client.patch(f"/api/tenants/{t}/members/{member}", json={"role": "manager"}).status_code == 200
    assert user_client.delete(f"/api/tenants/{t}/tokens/{token}").status_code == 200
    assert user_client.delete(f"/api/tenants/{t}").status_code == 200


def test_a_bad_credential_is_still_a_401(client):
    client.headers["Authorization"] = "Bearer ipmz_nope"
    assert client.delete("/api/personal").status_code == 401

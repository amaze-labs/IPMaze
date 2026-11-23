"""A workspace's audit log (#413): this workspace's events, plus the
reader's OWN account-level events — never another member's account
history (sign-in IPs, password and token changes), which belongs to no
workspace and may predate the membership."""

from __future__ import annotations

from tests.conftest import join, login, register


def _audit(c, t, **params):
    r = c.get(f"/api/tenants/{t}/audit", params={"limit": 200, **params})
    assert r.status_code == 200, r.text
    return r.json()["items"]


def _tenant(c, name):
    r = c.post("/api/tenants", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _bob(make_client):
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    return bob


def _me(c):
    return c.get("/api/users/me").json()["id"]


def test_another_members_account_events_stay_out(user_client, make_client):
    alice = user_client
    bob = _bob(make_client)                        # account events before joining
    t = _tenant(alice, "acme")
    join(alice, bob, t, "bob", "admin")
    login(bob, "bob")                              # ... and after
    assert bob.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read"}).status_code == 201

    bob_id = _me(bob)
    for reader in (alice, bob):
        rows = _audit(reader, t)
        foreign = [
            e for e in rows
            if e["tenant_id"] is None and e["actor_user_id"] != _me(reader)
        ]
        assert foreign == [], foreign
    # Bob's joining IS this workspace's event, and alice sees it.
    assert any(
        e["action"] == "invitation.accept" and e["actor_user_id"] == bob_id
        for e in _audit(alice, t)
    )
    # Filtering on bob shows only what he did in this workspace.
    assert all(e["tenant_id"] == t for e in _audit(alice, t, actor_user_id=bob_id))
    # Nor does the action list leak his account actions.
    actions = alice.get(f"/api/tenants/{t}/audit/actions").json()
    assert "user.api_token.create" not in actions
    assert "user.api_token.create" in bob.get(f"/api/tenants/{t}/audit/actions").json()


def test_the_readers_own_account_events_are_shown(user_client):
    t = _tenant(user_client, "acme")
    me = _me(user_client)
    own = [e for e in _audit(user_client, t) if e["tenant_id"] is None]
    assert own and all(e["actor_user_id"] == me for e in own)
    assert any(e["action"] == "auth.login.success" for e in own)


def test_another_workspaces_events_stay_out(user_client, make_client):
    alice = user_client
    bob = _bob(make_client)
    a = _tenant(alice, "acme")
    b = _tenant(bob, "globex")
    join(alice, bob, a, "bob", "admin")
    r = bob.post("/api/sites", json={"name": "site-b", "latitude": 45.0, "longitude": 9.0}, headers={"X-Tenant-ID": b})
    assert r.status_code == 201, r.text
    assert any(e["tenant_id"] == b for e in _audit(bob, b))       # it was audited
    assert all(e["tenant_id"] in (a, None) for e in _audit(alice, a))
    assert all(e["tenant_id"] in (a, None) for e in _audit(bob, a))

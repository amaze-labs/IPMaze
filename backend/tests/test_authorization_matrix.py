"""Who can reach whose records, for EVERY route (#419).

Generated from the app's routes, so a new route is covered the day it is
added. A workspace is filled with the demo (every kind of record), then
callers who must not reach it try every operation on its ids. Two things
must hold:

- no read answers 2xx: nothing of another scope leaks;
- the workspace's export is byte-for-byte the same afterwards: no write got
  through, whatever status it answered.

Unsafe operations send `{}`: a `PUT` is a partial update, so that is a valid
body and the request reaches the route's own checks. An action whose body is
required may stop at 422 — still refused, though it then proves less.
"""

from __future__ import annotations

import json
import pathlib
from uuid import UUID

import pytest
from sqlmodel import Session, select

from tests.conftest import join, login, register

DEMO = pathlib.Path(__file__).resolve().parents[2] / "docs" / "demo-workspace.json"
UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def _models():
    import models as m

    # Path parameter -> how to find an id of that kind in a scope. A pair
    # (port of an appliance, member of an overlay) takes both ids from ONE
    # child row, so the route resolves the way a real call would.
    single = {
        "site_id": m.Site, "network_id": m.Network, "host_id": m.Host,
        "interface_id": m.Interface, "vip_id": m.Vip, "cluster_id": m.Cluster,
        "label_id": m.Label, "wifi_id": m.Wifi, "appliance_id": m.NetworkAppliance,
        "bond_id": m.Bond, "reservation_id": m.IpReservation, "vpn_id": m.SiteVpn,
        "overlay_id": m.Overlay, "address_id": m.PublicAddress, "page_id": m.Page,
        "device_id": m.InLineDevice,
    }
    pairs = {
        ("appliance_id", "port_id"): (m.AppliancePort, "appliance_id", "id"),
        ("overlay_id", "member_id"): (m.OverlayMember, "overlay_id", "id"),
        ("overlay_id", "route_id"): (m.OverlayRoute, "overlay_id", "id"),
        ("network_id", "ignore_id"): (m.NetworkScanIgnore, "network_id", "id"),
        ("vm_interface_id", "bridge_interface_id"): (
            m.InterfaceBridge, "vm_interface_id", "bridge_interface_id"),
        ("vm_interface_id",): (m.InterfaceBridge, "vm_interface_id", None),
    }
    return single, pairs


def _scope_filter(model, owner: UUID | None, tenant: UUID | None):
    import models as m

    if model is m.NetworkScanIgnore:  # with no owner of its own: its network's
        return model.network_id.in_(select(m.Network.id).where(_scope_filter(m.Network, owner, tenant)))
    if tenant is not None:
        return model.tenant_id == tenant
    return (model.user_id == owner) & (model.tenant_id.is_(None))


def _ids_for(names: tuple[str, ...], owner: UUID | None, tenant: UUID | None) -> dict[str, str]:
    from dependencies import engine

    single, pairs = _models()
    with Session(engine) as s:
        if names in pairs:
            model, first, second = pairs[names]
            row = s.exec(select(model).where(_scope_filter(model, owner, tenant))).first()
            assert row is not None, f"the demo has no {model.__name__}"
            ids = {names[0]: str(getattr(row, first))}
            if second:
                ids[names[1]] = str(getattr(row, second))
            return ids
        ids = {}
        for name in names:
            model = single[name]
            row = s.exec(select(model).where(_scope_filter(model, owner, tenant))).first()
            assert row is not None, f"the demo has no {model.__name__}"
            ids[name] = str(row.id)
        return ids


def _scoped_operations(app):
    """(method, path_format, param names) of every route that works on a
    workspace's records (`get_context`) and names one in its path."""
    from fastapi.routing import APIRoute

    from dependencies import get_context
    from openapi_contract import _calls

    ops = []
    for route in app.routes:
        if not isinstance(route, APIRoute) or get_context not in _calls(route):
            continue
        names = tuple(p.name for p in route.dependant.path_params)
        if not names:
            continue
        for method in sorted(route.methods):
            ops.append((method, route.path_format, names))
    assert len(ops) > 60, "the route walk found too few operations"
    return ops


def _tenant_operations(app):
    """Every route of a workspace's own administration (`/api/tenants/{id}…`)."""
    from fastapi.routing import APIRoute

    ops = []
    for route in app.routes:
        if isinstance(route, APIRoute) and route.path_format.startswith("/api/tenants/{tenant_id}"):
            for method in sorted(route.methods):
                ops.append((method, route.path_format))
    return ops


def _export(client, tenant: str | None = None) -> dict:
    headers = {"X-Tenant-ID": tenant} if tenant else {}
    r = client.get("/api/export", headers=headers)
    assert r.status_code == 200, r.text
    doc = r.json()
    doc.pop("exported_at")
    return doc


def _attack(client, ops, ids_of, *, headers=None, only_unsafe=False) -> list[str]:
    """Run every operation; return the ones that answered 2xx where they
    must not have (every one if `only_unsafe` is False, else the writes)."""
    # Every URL first: a write that gets through (a DELETE) must not make a
    # later lookup fail — the leak is what the test reports.
    calls = [
        (method, path, path.format(**ids_of(names)))
        for method, path, names in ops
        if not (only_unsafe and method not in UNSAFE)
    ]
    leaks = []
    for method, path, url in calls:
        kwargs = {"json": {}} if method in UNSAFE else {}
        r = client.request(method, url, headers=headers or {}, **kwargs)
        if 200 <= r.status_code < 300:
            leaks.append(f"{method} {path} -> {r.status_code}")
    return leaks


def _user(make_client, name):
    c = make_client()
    register(c, name)
    login(c, name)
    return c


def _me(c) -> UUID:
    return UUID(c.get("/api/users/me").json()["id"])


@pytest.fixture
def demo():
    return json.loads(DEMO.read_text())


def test_another_account_reaches_nothing_of_a_personal_workspace(app, user_client, make_client, demo):
    alice = user_client
    assert alice.post("/api/import", json=demo).status_code == 200
    before = _export(alice)
    owner = _me(alice)
    bob = _user(make_client, "bob")

    leaks = _attack(bob, _scoped_operations(app), lambda n: _ids_for(n, owner, None))
    assert leaks == []
    assert _export(alice) == before


@pytest.fixture
def shared(user_client, make_client, demo):
    """alice's workspace `acme` holding the demo; bob a viewer of it; carol
    an outsider."""
    alice = user_client
    t = alice.post("/api/tenants", json={"name": "acme"}).json()["id"]
    r = alice.post("/api/import", json=demo, headers={"X-Tenant-ID": t})
    assert r.status_code == 200, r.text
    bob = _user(make_client, "bob")
    join(alice, bob, t, "bob", "viewer")
    carol = _user(make_client, "carol")
    return alice, bob, carol, t


def test_a_viewer_writes_nothing_in_a_shared_workspace(app, shared):
    alice, bob, _carol, t = shared
    before = _export(alice, t)
    ids_of = lambda n: _ids_for(n, None, UUID(t))  # noqa: E731
    leaks = _attack(bob, _scoped_operations(app), ids_of, headers={"X-Tenant-ID": t}, only_unsafe=True)
    assert leaks == []
    assert _export(alice, t) == before


def test_an_outsider_reaches_nothing_of_a_shared_workspace(app, shared):
    alice, _bob, carol, t = shared
    before = _export(alice, t)
    ids_of = lambda n: _ids_for(n, None, UUID(t))  # noqa: E731
    ops = _scoped_operations(app)
    # With the workspace named (403, not a member) and without it (404).
    assert _attack(carol, ops, ids_of, headers={"X-Tenant-ID": t}) == []
    assert _attack(carol, ops, ids_of) == []
    assert _export(alice, t) == before


def test_read_only_tokens_write_nothing(app, shared, make_client):
    alice, _bob, _carol, t = shared
    before = _export(alice, t)
    ids_of = lambda n: _ids_for(n, None, UUID(t))  # noqa: E731
    ops = _scoped_operations(app)
    service = alice.post(f"/api/tenants/{t}/tokens", json={"name": "ro", "role": "viewer"}).json()["token"]
    personal = alice.post("/api/users/me/api-tokens", json={"name": "ro", "scope": "read"}).json()["token"]
    for headers in (
        {"Authorization": f"Bearer {service}"},
        {"Authorization": f"Bearer {personal}", "X-Tenant-ID": t},
    ):
        assert _attack(make_client(), ops, ids_of, headers=headers, only_unsafe=True) == []
    assert _export(alice, t) == before


def test_the_workspace_administration_is_its_admins(app, shared):
    alice, bob, carol, t = shared
    ops = _tenant_operations(app)
    assert len(ops) > 10
    bob_id, carol_id = str(_me(bob)), str(_me(carol))
    filled = lambda path, who: path.format(  # noqa: E731
        tenant_id=t, invitation_id="00000000-0000-0000-0000-000000000000",
        token_id="00000000-0000-0000-0000-000000000000", member_user_id=who,
    )
    leaks = []
    for method, path in ops:
        # An outsider: nothing at all, about any member.
        r = carol.request(method, filled(path, bob_id), json={} if method in UNSAFE else None)
        if 200 <= r.status_code < 300:
            leaks.append(f"outsider {method} {path} -> {r.status_code}")
        # A viewer: no change, and none of the admin-only reads — except
        # leaving, which is theirs (tested elsewhere, not done here).
        if path.endswith("/members/{member_user_id}") and method == "DELETE":
            continue
        admin_only_read = any(path.endswith(s) for s in ("/tokens", "/invitations", "/audit", "/audit/actions"))
        if method in UNSAFE or admin_only_read:
            r = bob.request(method, filled(path, carol_id), json={} if method in UNSAFE else None)
            if 200 <= r.status_code < 300:
                leaks.append(f"viewer {method} {path} -> {r.status_code}")
    assert leaks == []
    assert alice.get(f"/api/tenants/{t}").status_code == 200


def test_a_workspace_that_exists_answers_an_outsider_like_one_that_does_not(app, shared):
    _alice, bob, carol, t = shared
    body = {"name": "x", "role": "viewer", "identifier": "bob", "require_mfa": True}
    for method, path in _tenant_operations(app):
        answers = []
        for tenant_id in (t, "00000000-0000-0000-0000-000000000000"):
            url = path.format(
                tenant_id=tenant_id, invitation_id="00000000-0000-0000-0000-000000000000",
                token_id="00000000-0000-0000-0000-000000000000", member_user_id=_me(bob),
            )
            r = carol.request(method, url, json=body if method in UNSAFE else None)
            answers.append((r.status_code, r.json().get("code")))
        assert answers == [(403, "not_a_member")] * 2, f"{method} {path}"


def test_another_account_id_answers_like_one_that_does_not_exist(user_client, make_client):
    bob = _user(make_client, "bob")
    for user_id in (_me(user_client), "00000000-0000-0000-0000-000000000000"):
        r = bob.put(f"/api/users/{user_id}", json={"full_name": "x"})
        assert (r.status_code, r.json()["code"]) == (403, "not_your_account")
    assert bob.put(f"/api/users/{_me(bob)}", json={"full_name": "x"}).status_code == 200

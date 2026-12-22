"""A check that reads, then writes, holds the database first (#542).

Another connection has written, not yet committed: the request must wait
for it BEFORE it checks, or it decides on what was true before."""

from __future__ import annotations

import threading
import time
from uuid import UUID

import pytest
from sqlmodel import Session, select

from tests.conftest import Api, join, login, register


def _while_another_writes(write, request):
    """Run `request` while `write(session)` is flushed but not committed;
    commit once the request is waiting. Returns the response."""
    from dependencies import engine

    out = {}
    with Session(engine) as other:
        write(other)
        other.flush()
        t = threading.Thread(target=lambda: out.update(r=request()))
        t.start()
        time.sleep(0.7)
        assert t.is_alive(), "the request did not wait for the write in progress"
        other.commit()
    t.join(20)
    return out["r"]


@pytest.fixture
def lan(api):
    return api.network(api.site()["id"])


def _user_id(api) -> UUID:
    return UUID(api.c.get("/api/users/me").json()["id"])


@pytest.mark.parametrize("kind", ["interface", "reservation"])
def test_one_address_is_never_stored_twice(api, lan, kind):
    from models import Vip

    user_id, host = _user_id(api), api.host("nas")
    r = _while_another_writes(
        lambda s: s.add(Vip(hostname="vip-a", ip="10.0.0.9", network_id=UUID(lan["id"]), user_id=user_id)),
        lambda: api.c.post("/api/interfaces", json={"host_id": host["id"], "name": "eth0", "network_id": lan["id"], "ip": "10.0.0.9"})
        if kind == "interface"
        else api.c.post("/api/reservations", json={"network_id": lan["id"], "ip": "10.0.0.9", "note": "printer"}),
    )
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "ip_used_by_vip"


def test_a_subnet_edit_waits_for_an_address_being_added(api, lan):
    from models import Vip

    user_id = _user_id(api)
    r = _while_another_writes(
        lambda s: s.add(Vip(hostname="vip-a", ip="10.0.0.200", network_id=UUID(lan["id"]), user_id=user_id)),
        lambda: api.c.put(f"/api/networks/{lan['id']}", json={"subnet": "10.0.0.0/25"}),
    )
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "subnet_address_outside"


@pytest.fixture
def two_admins(make_client):
    alice, bob = make_client(), make_client()
    for c, name in ((alice, "alice"), (bob, "bob")):
        register(c, name)
        login(c, name)
    tenant = alice.post("/api/tenants", json={"name": "team"}).json()
    join(alice, bob, tenant["id"], "bob", "admin")
    return alice, tenant["id"], bob.get("/api/users/me").json()["id"]


@pytest.mark.parametrize("how", ["leave", "account"])
def test_the_last_two_admins_cannot_both_go(two_admins, how):
    from models import TenantMembership
    from tests.conftest import PASSWORD

    alice, tenant_id, bob_id = two_admins
    me = alice.get("/api/users/me").json()["id"]

    def bob_leaves(s):
        s.delete(s.exec(select(TenantMembership).where(TenantMembership.user_id == UUID(bob_id))).one())

    r = _while_another_writes(
        bob_leaves,
        lambda: alice.delete(f"/api/tenants/{tenant_id}/members/{me}")
        if how == "leave"
        else alice.request("DELETE", "/api/users/me", json={"password": PASSWORD}),
    )
    assert r.status_code == 409, r.text
    members = alice.get(f"/api/tenants/{tenant_id}/members").json()
    assert [m["role"] for m in members] == ["admin"]


def test_a_workspace_subnet_is_never_stored_twice(make_client):
    from models import Network

    c = make_client()
    register(c, "alice")
    login(c, "alice")
    tenant = c.post("/api/tenants", json={"name": "team"}).json()
    c.headers["X-Tenant-ID"] = tenant["id"]
    api = Api(c)
    site = api.site()
    r = _while_another_writes(
        lambda s: s.add(Network(subnet="10.0.0.0/24", kind="site", site_id=UUID(site["id"]), tenant_id=UUID(tenant["id"]))),
        lambda: c.post("/api/networks", json={"site_id": site["id"], "subnet": "10.0.0.0/24"}),
    )
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "subnet_exists"

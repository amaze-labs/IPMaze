"""A check that reads, then writes, holds the database first (#542).

Another connection has written, not yet committed: the request must wait
for it BEFORE it checks, or it decides on what was true before."""

from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone
from importlib import import_module
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event
from sqlmodel import Session, select

from db_lock import hold_and_refresh, lock_row
from dependencies import engine
from models import Tenant, TenantMembership, User
from tests.conftest import Api, invite, join, login, prove_deletion, register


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


def _rows(model) -> list:
    from dependencies import engine

    with Session(engine) as s:
        return s.exec(select(model)).all()


def _rows_by_id(model) -> dict:
    return {str(row.id): row for row in _rows(model)}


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
def two_owners(make_client):
    alice, bob = make_client(), make_client()
    for c, name in ((alice, "alice"), (bob, "bob")):
        register(c, name)
        login(c, name)
    tenant = alice.post("/api/tenants", json={"name": "team"}).json()
    join(alice, bob, tenant["id"], "bob", "owner")
    return alice, tenant["id"], bob.get("/api/users/me").json()["id"]


@pytest.mark.parametrize("marked", [True, False])
@pytest.mark.parametrize("how", ["leave", "account"])
def test_the_last_two_owners_cannot_both_go(two_owners, how, marked):
    """`marked` False: two admins of a tenant whose owners aren't named yet."""
    alice, tenant_id, bob_id = two_owners
    me = alice.get("/api/users/me").json()["id"]
    if not marked:
        with Session(engine) as s:
            for row in s.exec(select(TenantMembership)).all():
                row.is_owner = False
            s.commit()

    if how == "account":
        prove_deletion(alice)

    def bob_leaves(s):
        lock_row(s, Tenant, UUID(tenant_id), key_share=True)
        s.delete(s.exec(select(TenantMembership).where(TenantMembership.user_id == UUID(bob_id))).one())

    r = _while_another_writes(
        bob_leaves,
        lambda: alice.delete(f"/api/tenants/{tenant_id}/members/{me}")
        if how == "leave"
        else alice.request("DELETE", "/api/users/me", json={"workspace_ids": []}),
    )
    assert r.status_code == 409, r.text
    members = alice.get(f"/api/tenants/{tenant_id}/members").json()
    assert [(m["role"], m["is_owner"]) for m in members] == [("admin", marked)]


@pytest.fixture
def alice_and_bob(make_client):
    """Alice is the only owner of a workspace, Bob isn't in it yet."""
    alice, bob = make_client(), make_client()
    for c, name in ((alice, "alice"), (bob, "bob")):
        register(c, name)
        login(c, name)
    return alice, bob, alice.post("/api/tenants", json={"name": "team"}).json()["id"]


@pytest.mark.parametrize("how", ["promoted", "invited"])
def test_nobody_gets_into_a_workspace_that_is_going(alice_and_bob, monkeypatch, how):
    """It went with the account of its only owner (#681) while the request
    waited for it: the answer is that there is nothing to join."""
    from dependencies import engine
    from models import Tenant
    from routers import invitations, tenants

    alice, bob, tenant_id = alice_and_bob
    if how == "promoted":
        join(alice, bob, tenant_id, "bob", "viewer")
        bob_id = bob.get("/api/users/me").json()["id"]
    else:
        invite(alice, tenant_id, "bob", "admin")
        invitation = bob.get("/api/invitations").json()[0]["id"]
    module = tenants if how == "promoted" else invitations
    lock_row = module.lock_row

    def gone_meanwhile(session, model, row_id, **kw):
        assert (model, str(row_id)) == (Tenant, tenant_id)
        with Session(engine) as other:
            other.delete(other.get(Tenant, UUID(tenant_id)))
            other.commit()
        lock_row(session, model, row_id, **kw)

    monkeypatch.setattr(module, "lock_row", gone_meanwhile)
    if how == "promoted":
        r = alice.patch(f"/api/tenants/{tenant_id}/members/{bob_id}", json={"role": "admin"})
    else:
        r = bob.post(f"/api/invitations/{invitation}/accept")
    said = (r.status_code, r.json()["code"])
    assert said == ((403, "not_a_member") if how == "promoted" else (404, "invitation_not_found"))


def test_a_workspace_with_a_new_owner_does_not_go_with_the_account(alice_and_bob):
    alice, bob, tenant_id = alice_and_bob
    join(alice, bob, tenant_id, "bob", "viewer")
    bob_id = UUID(bob.get("/api/users/me").json()["id"])
    prove_deletion(alice)

    def named(s):
        lock_row(s, Tenant, UUID(tenant_id), key_share=True)
        row = s.exec(select(TenantMembership).where(TenantMembership.user_id == bob_id)).one()
        row.role, row.is_owner = "admin", True

    r = _while_another_writes(
        named, lambda: alice.request("DELETE", "/api/users/me", json={"workspace_ids": [tenant_id]}))
    assert (r.status_code, r.json()["code"]) == (409, "account_deletion_changed"), r.text
    assert len(alice.get(f"/api/tenants/{tenant_id}/members").json()) == 2


def _their_membership(s, user_id):
    return s.exec(select(TenantMembership).where(TenantMembership.user_id == UUID(user_id))).one()


@pytest.mark.parametrize("meanwhile", ["demoted", "removed"])
def test_who_stops_being_an_owner_meanwhile_names_nobody(two_owners, make_client, meanwhile):
    """And removes nobody, themselves included."""
    alice, tenant_id, bob_id = two_owners
    me = alice.get("/api/users/me").json()["id"]
    path = f"/api/tenants/{tenant_id}/owners/{bob_id}"

    def other(s):
        lock_row(s, Tenant, UUID(tenant_id), key_share=True)
        row = _their_membership(s, me)
        if meanwhile == "removed":
            s.delete(row)
        else:
            row.is_owner = False

    r = _while_another_writes(other, lambda: alice.delete(path))
    said = (403, "owner_required" if meanwhile == "demoted" else "not_a_member")
    assert (r.status_code, r.json()["code"]) == said
    with Session(engine) as s:
        assert _their_membership(s, bob_id).is_owner is True


@pytest.mark.parametrize("call", [
    ("PUT", "", {"name": "team-2"}), ("PUT", "/mfa-policy", {"require_mfa": False}), ("DELETE", "", None),
], ids=["rename", "mfa policy", "delete"])
def test_a_tenant_deleted_meanwhile_is_not_theirs_any_more(two_owners, call):
    alice, tenant_id, _ = two_owners
    method, path, body = call

    def deleted(s):
        lock_row(s, Tenant, UUID(tenant_id), key_share=True)
        s.delete(s.get(Tenant, UUID(tenant_id)))

    r = _while_another_writes(
        deleted, lambda: alice.request(method, f"/api/tenants/{tenant_id}{path}", json=body))
    assert (r.status_code, r.json()["code"]) == (403, "not_a_member")


@pytest.mark.parametrize("how", ["deleted", "scheduled"])
def test_somebody_going_meanwhile_does_not_become_an_owner(alice_and_bob, how):
    """An owner counts as one who stays: the last other one could then leave."""
    alice, bob, tenant_id = alice_and_bob
    join(alice, bob, tenant_id, "bob", "admin")
    bob_id = bob.get("/api/users/me").json()["id"]

    def goes(s):
        user = s.exec(select(User).where(User.username == "bob")).one()
        hold_and_refresh(s, user)
        if how == "deleted":
            s.delete(user)
        else:
            user.suspended_from = user.delete_after = datetime.now(timezone.utc) + timedelta(days=10)

    r = _while_another_writes(goes, lambda: alice.put(f"/api/tenants/{tenant_id}/owners/{bob_id}"))
    assert (r.status_code, r.json()["code"]) == {
        "deleted": (404, "member_not_found"), "scheduled": (409, "owner_unavailable"),
    }[how]


def test_who_becomes_an_owner_meanwhile_confirms_the_deletion_again(alice_and_bob):
    """The tenant would be left to nobody: it isn't in the list they saw."""
    alice, bob, tenant_id = alice_and_bob
    join(alice, bob, tenant_id, "bob", "admin")
    bob_id = bob.get("/api/users/me").json()["id"]
    prove_deletion(bob)

    def named(s):  # as the route does: the tenant, then the person
        lock_row(s, Tenant, UUID(tenant_id), key_share=True)
        hold_and_refresh(s, s.get(User, UUID(bob_id)))
        _their_membership(s, bob_id).is_owner = True

    r = _while_another_writes(named, lambda: bob.request("DELETE", "/api/users/me", json={"workspace_ids": []}))
    assert (r.status_code, r.json()["code"]) == (409, "account_deletion_changed")
    assert bob.get("/api/users/me").status_code == 200


@pytest.mark.parametrize("workspace", [False, True])
def test_a_subnet_is_never_stored_twice_at_one_site(make_client, workspace):
    from db_lock import lock_row
    from models import Network, Site

    c = make_client()
    register(c, "alice")
    login(c, "alice")
    if workspace:
        c.headers["X-Tenant-ID"] = c.post("/api/tenants", json={"name": "team"}).json()["id"]
    api = Api(c)
    site = api.site()

    def written_first(s):
        lock_row(s, Site, UUID(site["id"]), key_share=True)
        at = s.get(Site, UUID(site["id"]))
        s.add(Network(subnet="10.0.0.0/24", kind="site", site_id=at.id, tenant_id=at.tenant_id, user_id=at.user_id))

    r = _while_another_writes(
        written_first,
        lambda: c.post("/api/networks", json={"site_id": site["id"], "subnet": "10.0.0.0/24"}),
    )
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "subnet_exists"


@pytest.fixture
def on_air(api, lan):
    """`lan` with a Wi-Fi, and an interface not on it yet."""
    wifi = api._post("/api/wifis", {"ssid": "home-wifi", "network_ids": [lan["id"]]})
    nic = api.interface(api.host("laptop-01")["id"], "wlan0", network_id=lan["id"], addressing="dhcp")
    return wifi, nic


@pytest.mark.parametrize("side", ["network", "wifi"])
def test_a_wifi_link_is_not_removed_under_a_client_joining(api, lan, on_air, side):
    """#576: either side counts the interfaces only after it holds the network."""
    from models import Interface

    wifi, nic = on_air
    path, body = (f"/api/networks/{lan['id']}", {"wifi_ids": []}) if side == "network" else (f"/api/wifis/{wifi['id']}", {"network_ids": []})

    def join_it(s):
        row = s.get(Interface, UUID(nic["id"]))
        row.wifi_id = UUID(wifi["id"])
        s.add(row)

    r = _while_another_writes(join_it, lambda: api.c.put(path, json=body))
    assert r.status_code == 409, r.text


def test_a_client_does_not_join_through_a_link_being_removed(api, lan, on_air):
    from models import NetworkWifi

    wifi, nic = on_air
    r = _while_another_writes(
        lambda s: s.delete(s.get(NetworkWifi, (UUID(lan["id"]), UUID(wifi["id"])))),
        lambda: api.c.put(f"/api/interfaces/{nic['id']}", json={"wifi_id": wifi["id"]}),
    )
    assert (r.status_code, r.json()["code"]) == (422, "wifi_network_mismatch")


def test_a_wifi_edit_keeps_a_link_to_a_network_it_does_not_hold(api, lan, on_air, monkeypatch):
    """#576: on PostgreSQL the network's side can link a network while the
    Wi-Fi's set is being replaced. SQLite has one writer, so the link appears
    here in the request's own transaction, once it holds its networks."""
    from models import Network, NetworkWifi
    from routers import _iface_wifi

    wifi, _ = on_air
    late = api.network(api.site("Office")["id"], "10.0.9.0/24")
    lock_row = _iface_wifi.lock_row

    def linked_meanwhile(session, model, row_id, **kw):
        lock_row(session, model, row_id, **kw)
        if model is Network:
            session.add(NetworkWifi(network_id=UUID(late["id"]), wifi_id=UUID(wifi["id"])))
            session.flush()

    monkeypatch.setattr(_iface_wifi, "lock_row", linked_meanwhile)
    r = api.c.put(f"/api/wifis/{wifi['id']}", json={"network_ids": []})
    assert r.status_code == 200, r.text
    assert r.json()["network_ids"] == [late["id"]]


def test_a_wifi_is_not_deleted_under_a_client_joining_an_ap(api, lan, on_air):
    """#576: the delete clears the AP set of the clients it finds, so it holds
    the Wi-Fi before it looks for them."""
    from dependencies import engine
    from models import Interface, InterfaceWifiAp

    wifi, nic = on_air
    ap = api._post("/api/appliances", {"name": "ap-hall", "kind": "ap", "site_id": lan["site_id"], "wifi_ids": [wifi["id"]]})

    def join_it(s):
        s.get(Interface, UUID(nic["id"])).wifi_id = UUID(wifi["id"])
        s.add(InterfaceWifiAp(interface_id=UUID(nic["id"]), appliance_id=UUID(ap["id"])))

    r = _while_another_writes(join_it, lambda: api.c.delete(f"/api/wifis/{wifi['id']}"))
    assert r.status_code == 200, r.text
    assert api.c.get(f"/api/interfaces/{nic['id']}").json()["wifi_id"] is None
    with Session(engine) as s:
        assert s.exec(select(InterfaceWifiAp)).all() == []


@pytest.fixture
def other_lan(api):
    """A network without a Wi-Fi."""
    return api.network(api.site("Office")["id"], "10.0.9.0/24")


def test_an_interface_edit_is_checked_against_the_one_before_it(api, on_air, other_lan):
    """#588: joining a Wi-Fi and moving network, each allowed alone, together
    left a client on a network its Wi-Fi isn't on."""
    from models import Interface

    wifi, nic = on_air

    def join_it(s):
        s.get(Interface, UUID(nic["id"])).wifi_id = UUID(wifi["id"])

    path = f"/api/interfaces/{nic['id']}"
    r = _while_another_writes(join_it, lambda: api.c.put(path, json={"network_id": other_lan["id"]}))
    assert (r.status_code, r.json()["code"]) == (422, "wifi_network_mismatch")
    assert api.c.get(path).json()["network_id"] == nic["network_id"]


def test_a_bond_address_is_checked_against_the_network_its_device_moved_to(api, lan, other_lan):
    """#588: the bond's edit writes the same interface."""
    from models import Interface

    host = api.host("nas")
    members = [api.interface(host["id"], name)["id"] for name in ("eth0", "eth1")]
    bond = api._post("/api/bonds", {"name": "bond0", "host_id": host["id"], "member_ids": members, "network_id": lan["id"]})

    def move_it(s):
        dev = s.exec(select(Interface).where(Interface.represents_bond_id == UUID(bond["id"]))).one()
        dev.network_id = UUID(other_lan["id"])

    r = _while_another_writes(move_it, lambda: api.c.put(f"/api/bonds/{bond['id']}", json={"ip": "10.0.0.9"}))
    assert (r.status_code, r.json()["code"]) == (422, "ip_outside_subnet")


def test_an_interface_deleted_before_its_edit_is_not_found(api, on_air):
    from models import Interface

    _, nic = on_air
    r = _while_another_writes(
        lambda s: s.delete(s.get(Interface, UUID(nic["id"]))),
        lambda: api.c.put(f"/api/interfaces/{nic['id']}", json={"name": "wlan1"}),
    )
    assert (r.status_code, r.json()["code"]) == (404, "interface_not_found")


@pytest.fixture
def label(api):
    return api._post("/api/labels", {"name": "lab", "color": "#112233"})


def test_an_edit_of_a_row_deleted_before_its_commit_is_a_404(api, label):
    """#589: a 500 once, for every table: `StaleDataError`."""
    from models import Label

    r = _while_another_writes(
        lambda s: s.delete(s.get(Label, UUID(label["id"]))),
        lambda: api.c.put(f"/api/labels/{label['id']}", json={"name": "rack"}),
    )
    assert (r.status_code, r.json()["code"]) == (404, "deleted_meanwhile")


def test_an_edit_of_a_row_deleted_right_after_its_commit_is_a_404(api, label):
    """#589: saved, then gone before the route reads it back."""
    from sqlalchemy import delete, event

    from dependencies import engine
    from models import Label

    def delete_it(_session):
        with engine.begin() as conn:
            conn.execute(delete(Label))

    event.listen(Session, "after_commit", delete_it, once=True)
    r = api.c.put(f"/api/labels/{label['id']}", json={"name": "rack"})
    assert (r.status_code, r.json()["code"]) == (404, "deleted_meanwhile")


def test_reading_back_a_row_never_saved_stays_a_bug():
    """Only a deleted row is the caller's 404: a wrong use of the session is
    still an error of ours."""
    from sqlalchemy.exc import InvalidRequestError
    from sqlalchemy.orm.exc import ObjectDeletedError

    from dependencies import get_session
    from models import Label

    for session in get_session():
        with pytest.raises(InvalidRequestError) as raised:
            session.refresh(Label(name="lab", color="#112233"))
        assert not isinstance(raised.value, ObjectDeletedError)


def test_a_line_recorded_meanwhile_keeps_its_interface_out_of_a_bond(api):
    """#597: a bond being made waits for a line being recorded, then sees it."""
    from db_lock import lock_row
    from models import Host, Uplink

    user_id = _user_id(api)
    fw = api._post("/api/hosts", {"hostname": "fw-a"})
    a, b = (api._post("/api/interfaces", {"host_id": fw["id"], "name": n}) for n in ("eth0", "eth1"))

    def record(s):
        lock_row(s, Host, UUID(fw["id"]), key_share=True)
        s.add(Uplink(interface_id=UUID(a["id"]), kind="fiber", user_id=user_id))

    r = _while_another_writes(record, lambda: api.c.post("/api/bonds", json={
        "name": "bond0", "mode": "active-backup", "host_id": fw["id"], "member_ids": [a["id"], b["id"]]}))
    assert r.json()["code"] == "bond_member_has_uplink", r.text


@pytest.mark.parametrize("what", ["network", "mesh"])
def test_a_bond_device_moving_onto_a_network_survives_its_delete(api, lan, what):
    """#597: the delete looks for bond devices once it holds the network, or
    the cascade takes bond0 and the line on it."""
    from db_lock import lock_row
    from models import Interface, Network, Uplink

    if what == "mesh":
        mesh = api._post("/api/overlays", {"name": "mesh-a", "provider": "other", "subnet": "10.99.0.0/24"})
        network_id, url = UUID(mesh["network_id"]), f"/api/overlays/{mesh['id']}"
    else:
        network_id, url = UUID(lan["id"]), f"/api/networks/{lan['id']}"
    fw = api._post("/api/hosts", {"hostname": "fw-a"})
    a, b = (api._post("/api/interfaces", {"host_id": fw["id"], "name": n})["id"] for n in ("eth0", "eth1"))
    bond = api._post("/api/bonds", {"name": "bond0", "mode": "active-backup", "host_id": fw["id"], "member_ids": [a, b]})
    dev = next(i["id"] for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"] == bond["id"])
    assert api.c.put(f"/api/interfaces/{dev}/uplink", json={"kind": "fiber"}).status_code == 200

    def move(s):
        lock_row(s, Network, network_id)
        s.get(Interface, UUID(dev)).network_id = network_id

    r = _while_another_writes(move, lambda: api.c.delete(url))
    assert r.status_code == 200, r.text
    assert api.c.get(f"/api/interfaces/{dev}").json()["network_id"] is None
    assert [str(u.interface_id) for u in _rows(Uplink)] == [dev]


def test_an_edit_that_names_the_host_holds_it(api, monkeypatch):
    """#597: the interface may have been moved since it was read, so the host
    the edit names is held even when it is the one it seemed to be on (SQLite
    has one lock for everything: here it is the calls that are checked)."""
    from models import Host
    from routers import _ip_validation

    fw = api.host("fw-a")
    nic = api._post("/api/interfaces", {"host_id": fw["id"], "name": "eth0"})
    held, lock_row = [], _ip_validation.lock_row
    monkeypatch.setattr(_ip_validation, "lock_row",
                        lambda s, model, row_id, **kw: (held.append((model, row_id)), lock_row(s, model, row_id, **kw)))
    url = f"/api/interfaces/{nic['id']}"
    assert api.c.put(url, json={"name": "lan0"}).status_code == 200
    assert [m for m, _ in held if m is Host] == []
    assert api.c.put(url, json={"host_id": fw["id"]}).status_code == 200
    assert (Host, UUID(fw["id"])) in held


def _before_the_first_lock(monkeypatch, write, module: str = "_ip_validation") -> list:
    """Commit `write(session)` right before the next request takes its first
    lock, in `routers/<module>.py`. Returns the locks it takes there, by model
    name, and where it lets go."""
    from dependencies import engine

    module = import_module(f"routers.{module}")
    calls, lock_row = [], module.lock_row

    def spy(session, model, row_id, **kw):
        if not calls:
            with Session(engine) as other:
                write(other)
                other.commit()
            event.listen(session, "after_rollback", lambda _: calls.append("let go"))
        calls.append(model.__name__)
        lock_row(session, model, row_id, **kw)

    monkeypatch.setattr(module, "lock_row", spy)
    return calls


def _set(model, row_id, **values):
    def write(session):
        row = session.get(model, UUID(row_id))
        for k, v in values.items():
            setattr(row, k, v)
        session.add(row)
    return write


def test_an_interface_moved_meanwhile_is_held_from_the_start(api, monkeypatch):
    """Its new host held after it would be the opposite order of an edit that
    holds that host and waits for the interface: each would wait for the other."""
    from models import Interface, Uplink

    a, b = (api._post("/api/hosts", {"hostname": n}) for n in ("fw-a", "fw-b"))
    nic = api._post("/api/interfaces", {"host_id": a["id"], "name": "wan0"})
    calls = _before_the_first_lock(monkeypatch, _set(Interface, nic["id"], host_id=UUID(b["id"])))
    r = api.c.put(f"/api/interfaces/{nic['id']}/uplink", json={"kind": "fiber", "role": "primary"})
    assert r.status_code == 200, r.text
    assert calls[:5] == ["Host", "Interface", "let go", "Host", "Interface"]
    assert [str(u.interface_id) for u in _rows(Uplink)] == [nic["id"]]


def test_an_interface_moved_to_another_network_meanwhile_is_held_from_the_start(api, lan, monkeypatch):
    from models import Interface

    other = api.network(lan["site_id"], "10.0.1.0/24")
    nic = api.interface(api.host("printer")["id"], "eth0", network_id=lan["id"], addressing="dhcp")
    calls = _before_the_first_lock(monkeypatch, _set(Interface, nic["id"], network_id=UUID(other["id"])))
    r = api.c.put(f"/api/interfaces/{nic['id']}", json={"ip": "10.0.0.9", "addressing": "static"})
    assert r.status_code == 422, r.text  # judged on the network it is on now
    assert r.json()["code"] == "ip_outside_subnet"
    assert calls[:5] == ["Network", "Interface", "let go", "Network", "Interface"]


@pytest.mark.parametrize("what", ["cable", "bond", "placement"])
def test_an_appliance_becoming_virtual_is_seen(api, what):
    """#584: a cable and a bond wait for the appliance being made virtual, and
    its placement for a node that is becoming a VM."""
    from db_lock import lock_row
    from models import Host, NetworkAppliance

    site = api.site()
    gw = api.appliance(site["id"], "fw-a", kind="router", ports=2)
    ports = [p["id"] for p in api.c.get(f"/api/appliances/{gw['id']}/ports").json()]
    node = api.host("node-a", kind="physical")
    nic = api.interface(node["id"], "eno1")

    def write(s):
        if what == "placement":
            lock_row(s, Host, UUID(node["id"]))
            s.get(Host, UUID(node["id"])).kind = "virtual"
        else:
            lock_row(s, NetworkAppliance, UUID(gw["id"]))
            s.get(NetworkAppliance, UUID(gw["id"])).virtual = True

    r = _while_another_writes(write, {
        "cable": lambda: api.c.post(
            f"/api/appliances/{gw['id']}/ports/{ports[0]}/link", json={"peer_interface_id": nic["id"]}),
        "bond": lambda: api.c.post("/api/bonds", json={
            "name": "lag1", "mode": "lacp", "appliance_id": gw["id"], "member_ids": ports}),
        "placement": lambda: api.c.put(
            f"/api/appliances/{gw['id']}", json={"virtual": True, "parent_host_ids": [node["id"]]}),
    }[what])
    assert r.status_code >= 400, r.text
    assert r.json()["code"] == ("parent_not_physical" if what == "placement" else "port_virtual"), r.text


@pytest.mark.parametrize("what", ["record", "line", "interface"])
def test_a_site_never_has_a_public_address_twice(api, what):
    """#610: nothing in the database refuses the second record: whoever adds
    one holds the site first."""
    from db_lock import lock_row
    from models import PublicAddress, Site

    user_id, site = _user_id(api), api.site()
    gw = api.appliance(site["id"], "gw-a", kind="router", ports=None)
    port = api._post(f"/api/appliances/{gw['id']}/ports", {"number": 1, "media": "RJ45", "role": "wan"})
    nic = api.interface(api.host("vm-web")["id"], "eth0", network_id=api.network(site["id"])["id"])

    def record(s):
        lock_row(s, Site, UUID(site["id"]), key_share=True)
        s.add(PublicAddress(address="198.51.100.25", site_id=UUID(site["id"]), user_id=user_id))

    r = _while_another_writes(record, {
        "record": lambda: api.c.post("/api/public-addresses", json={"address": "198.51.100.25", "site_id": site["id"]}),
        "line": lambda: api.c.put(
            f"/api/appliances/{gw['id']}/ports/{port['id']}/uplink", json={"kind": "fiber", "public_addresses": ["198.51.100.25"]}),
        "interface": lambda: api.c.put(f"/api/interfaces/{nic['id']}", json={"public_addresses": ["198.51.100.25"]}),
    }[what])
    # a record of its own is one too many; a line and a machine take the one there is
    assert (r.status_code, r.json().get("code")) == ((409, "public_address_at_site") if what == "record" else (200, None)), r.text
    assert [a.address for a in _rows(PublicAddress)] == ["198.51.100.25"]


def test_two_machines_never_take_one_public_address(api):
    from db_lock import lock_row
    from models import PublicAddress, Site

    site = api.site()
    lan = api.network(site["id"])
    a, b = (api.interface(api.host(n)["id"], "eth0", network_id=lan["id"]) for n in ("vm-a", "vm-b"))
    row = api._post("/api/public-addresses", {"address": "198.51.100.25", "site_id": site["id"]})

    def take(s):
        lock_row(s, Site, UUID(site["id"]), key_share=True)
        s.get(PublicAddress, UUID(row["id"])).interface_id = UUID(a["id"])

    r = _while_another_writes(
        take, lambda: api.c.put(f"/api/interfaces/{b['id']}", json={"public_addresses": ["198.51.100.25"]}))
    assert (r.status_code, r.json()["code"]) == (409, "public_address_on_interface"), r.text
    assert [str(x.interface_id) for x in _rows(PublicAddress)] == [a["id"]]


@pytest.mark.parametrize("sent", [{}, {"public_addresses": ["198.51.100.25"]}])
def test_a_vip_moved_to_another_network_meanwhile_is_held_from_the_start(api, lan, other_lan, monkeypatch, sent):
    """Its new address is judged on the network it is on now, not on the one
    it had when the edit began."""
    from models import PublicAddress, Vip

    vip = api._post("/api/vips", {"hostname": "web", "ip": "10.0.0.5", "network_id": lan["id"]})
    moved = _set(Vip, vip["id"], network_id=UUID(other_lan["id"]), ip="10.0.9.5")
    calls = _before_the_first_lock(monkeypatch, moved, "_public_addresses")
    r = api.c.put(f"/api/vips/{vip['id']}", json={"ip": "10.0.0.6", **sent})
    assert (r.status_code, r.json()["code"]) == (422, "ip_outside_subnet"), r.text
    once = ["Site", "Network"] if sent else ["Network"]
    assert calls == [*once, "let go", *once]
    assert [v.ip for v in _rows(Vip)] == ["10.0.9.5"] and not _rows(PublicAddress)


@pytest.mark.parametrize("save", ["add", "edit"])
def test_a_router_losing_its_address_meanwhile_does_not_get_the_vip(api, lan, save):
    """#664: its address on the VIP's network is read once it is held."""
    from db_lock import lock_row
    from models import NetworkAppliance, VipAppliance

    fw = api._post("/api/appliances", {
        "site_id": lan["site_id"], "name": "fw-a", "kind": "router", "management_network_id": lan["id"],
        "management_ip": "10.0.0.2"})
    body = {"hostname": "vip-a", "ip": "10.0.0.1", "network_id": lan["id"]}
    vip = api._post("/api/vips", body) if save == "edit" else None

    def leave(s):
        lock_row(s, NetworkAppliance, UUID(fw["id"]))
        s.get(NetworkAppliance, UUID(fw["id"])).management_ip = None

    r = _while_another_writes(leave, lambda: (
        api.c.put(f"/api/vips/{vip['id']}", json={"appliance_ids": [fw["id"]]}) if vip
        else api.c.post("/api/vips", json={**body, "appliance_ids": [fw["id"]]})))
    assert (r.status_code, r.json()["code"]) == (422, "vip_router_no_address"), r.text
    assert not _rows(VipAppliance)


def test_a_whole_scope_is_held_in_the_one_order(api, monkeypatch):
    """The sites come before the networks, like for who records a public
    address (#610), and the hosts before the appliances, like for who places
    a virtual one (#584): taken the other way round, each would wait for the
    other."""
    from dependencies import engine
    from routers import _iface_wifi

    held = []
    for name in ("lock_row", "lock_rows"):
        def spy(session, model, *args, real=getattr(_iface_wifi, name), **kw):
            held.append(model.__name__)
            real(session, model, *args, **kw)

        monkeypatch.setattr(_iface_wifi, name, spy)
    with Session(engine) as session:
        _iface_wifi.hold_wifi_links(session, tenant_id=uuid4())
    assert held == ["Tenant", "Wifi", "Site", "Network", "Host", "NetworkAppliance"]


def test_a_clusters_members_are_held_before_it_is_deleted(api, monkeypatch):
    """By id: the delete's own SET NULL takes them in any order, against a
    save that holds two of them as nodes (#584)."""
    from models import Host, Vip
    from routers import clusters

    cluster = api._post("/api/clusters", {"name": "pve"})
    node = api._post("/api/hosts", {"hostname": "pve-a", "cluster_id": cluster["id"]})
    held, lock_rows = [], clusters.lock_rows
    monkeypatch.setattr(clusters, "lock_rows",
                        lambda s, model, **where: (held.append((model, where)), lock_rows(s, model, **where)))
    assert api.c.delete(f"/api/clusters/{cluster['id']}").status_code == 200
    assert held == [(Vip, {"cluster_id": UUID(cluster["id"])}), (Host, {"cluster_id": UUID(cluster["id"])})]
    assert api.c.get(f"/api/hosts/{node['id']}").json()["cluster_id"] is None


def test_the_vips_a_cluster_gets_and_loses_are_held_together(api, lan, monkeypatch):
    """Two clusters exchanging theirs would each wait for the other (#664).
    What another save did to them until then is seen."""
    from dependencies import engine
    from models import Vip
    from routers import clusters

    goes, comes, given = (
        api._post("/api/vips", {"hostname": f"vip-{i}", "ip": f"10.0.0.{i}", "network_id": lan["id"]})["id"]
        for i in (50, 51, 52)
    )
    mine = api._post("/api/clusters", {"name": "k8s-a", "vip_ids": [goes]})["id"]
    other = api._post("/api/clusters", {"name": "k8s-b"})["id"]
    held, lock_rows = [], clusters.lock_rows

    def spy(session, model, *conditions, **where):
        with Session(engine) as s:  # another save, right before the lock
            _set(Vip, given, cluster_id=UUID(mine))(s)
            s.commit()
        lock_rows(session, model, *conditions, **where)
        held.append((model, {str(i) for i in session.exec(select(model.id).where(*conditions)).all()}))

    monkeypatch.setattr(clusters, "lock_rows", spy)
    r = api.c.put(f"/api/clusters/{mine}", json={"vip_ids": [comes]})
    assert r.status_code == 200, r.text
    assert held == [(Vip, {goes, comes, given})]
    assert {i: v.cluster_id for i, v in _rows_by_id(Vip).items()} == {goes: None, comes: UUID(mine), given: None}

    def delete(s):
        s.delete(s.get(Vip, UUID(comes)))

    monkeypatch.setattr(clusters, "lock_rows", lock_rows)
    r = _while_another_writes(delete, lambda: api.c.put(f"/api/clusters/{other}", json={"vip_ids": [comes]}))
    assert (r.status_code, r.json()["code"]) == (404, "vip_ref_not_found"), r.text


@pytest.mark.parametrize("on", ["port", "interface"])
def test_a_line_removed_meanwhile_is_not_found(api, monkeypatch, on):
    """Its addresses are to be kept, and what it is on went, the line with it,
    after they were read (#584)."""
    from dependencies import engine
    from models import AppliancePort, Interface
    from routers import _public_addresses

    if on == "port":
        gw = api._post("/api/appliances", {"name": "gw", "kind": "router", "site_id": api.site("Office")["id"], "port_count": 1})
        port = api.c.get(f"/api/appliances/{gw['id']}/ports").json()[0]
        url, wan = f"/api/appliances/{gw['id']}/ports/{port['id']}/uplink", {"make_wan": True}
        model, row_id = AppliancePort, port["id"]
    else:
        nic = api._post("/api/interfaces", {"host_id": api.host("srv")["id"], "name": "eth0"})
        url, wan = f"/api/interfaces/{nic['id']}/uplink", {}
        model, row_id = Interface, nic["id"]
    assert api.c.put(url, json={"kind": "fiber", "public_addresses": ["203.0.113.9"], **wan}).status_code == 200
    load_lines = _public_addresses.load_lines

    def gone(session, uplinks):
        with Session(engine) as other:
            other.delete(other.get(model, UUID(row_id)))
            other.commit()
        return load_lines(session, uplinks)

    monkeypatch.setattr(_public_addresses, "load_lines", gone)
    r = api.c.delete(url, params={"keep_addresses": True})
    assert (r.status_code, r.json()["code"]) == (404, "uplink_not_found"), r.text


def test_a_workspace_is_never_held_against_new_rows():
    """A plain FOR UPDATE on it makes every INSERT in the workspace wait at
    its foreign key, perhaps for a request that waits for it (#610)."""
    held = [
        line.strip()
        for path in (Path(__file__).parent.parent / "routers").glob("*.py")
        for line in path.read_text().splitlines()
        if "lock_row(session, Tenant" in line
    ]
    assert held and [line for line in held if "key_share=True" not in line] == []


@pytest.mark.parametrize("first", ["record", "interface"])
def test_a_public_address_and_an_interface_never_both_get_an_ip(api, first):
    """#610: an address of a registered public network has one owner, whichever
    of the two is written first."""
    from db_lock import lock_row
    from models import Interface, Network, PublicAddress

    user_id, site = _user_id(api), api.site()
    dmz = api.network(site["id"], "198.51.100.24/29")
    a, b = api.host("vm-a"), api.host("vm-b")
    held = api.interface(a["id"], "eth0")

    def write(s):
        lock_row(s, Network, UUID(dmz["id"]))
        if first == "record":
            s.add(PublicAddress(
                address="198.51.100.26", site_id=UUID(site["id"]), interface_id=UUID(held["id"]), user_id=user_id))
        else:
            s.add(Interface(
                host_id=UUID(b["id"]), name="eth1", network_id=UUID(dmz["id"]), ip="198.51.100.26",
                addressing="static", user_id=user_id))

    r = _while_another_writes(write, (
        lambda: api.c.post("/api/interfaces", json={
            "host_id": b["id"], "name": "eth0", "network_id": dmz["id"], "ip": "198.51.100.26"}))
        if first == "record" else (
        lambda: api.c.post("/api/public-addresses", json={
            "address": "198.51.100.26", "site_id": site["id"], "interface_id": held["id"]})))
    code = "ip_used_by_public_address" if first == "record" else "ip_used_by_interface"
    assert (r.status_code, r.json()["code"]) == (409, code), r.text


@pytest.mark.parametrize("first", ["vip", "address"])
def test_an_appliance_address_and_a_vip_never_both_get_an_ip(api, first):
    """A further address (#624) is checked under the network's lock, like
    every other owner of one, whichever of the two is written second."""
    from models import ApplianceAddress, Vip

    site = api.site()
    net, router = api.network(site["id"]), api.appliance(site["id"], "fw-1", kind="router")
    user_id, ip = _user_id(api), "10.0.0.9"
    if first == "vip":
        r = _while_another_writes(
            lambda s: s.add(Vip(hostname="vip-a", ip=ip, network_id=UUID(net["id"]), user_id=user_id)),
            lambda: api.c.put(f"/api/appliances/{router['id']}", json={"addresses": [{"network_id": net["id"], "ip": ip}]}),
        )
    else:
        r = _while_another_writes(
            lambda s: s.add(ApplianceAddress(appliance_id=UUID(router["id"]), network_id=UUID(net["id"]), ip=ip)),
            lambda: api.c.post("/api/vips", json={"hostname": "vip-a", "network_id": net["id"], "ip": ip}),
        )
    assert r.status_code == 409, r.text
    assert r.json()["code"] == ("ip_used_by_vip" if first == "vip" else "ip_used_by_appliance")
    assert len(_rows(ApplianceAddress)) + len(_rows(Vip)) == 1


def test_two_wireless_uplinks_saved_at_once_never_loop(api):
    """#580: each alone is fine; the second must see the first."""
    from models import NetworkAppliance

    site = api.site()["id"]
    one, two = (api.appliance(site, name=n, kind="ap", ports=None) for n in ("ap-1", "ap-2"))

    def write(s):
        s.get(NetworkAppliance, UUID(one["id"])).wireless_uplink_id = UUID(two["id"])

    r = _while_another_writes(
        write, lambda: api.c.put(f"/api/appliances/{two['id']}", json={"wireless_uplink_id": one["id"]})
    )
    assert (r.status_code, r.json()["code"]) == (409, "wireless_uplink_loop")


def test_a_cable_waits_for_the_wireless_uplink_being_saved(api):
    from models import NetworkAppliance

    site = api.site()["id"]
    sw = api.appliance(site)
    one, two = (api.appliance(site, name=n, kind="ap", ports=None) for n in ("ap-1", "ap-2"))

    def write(s):
        s.get(NetworkAppliance, UUID(two["id"])).wireless_uplink_id = UUID(one["id"])

    r = _while_another_writes(
        write,
        lambda: api.c.post(
            f"/api/appliances/{two['id']}/ports/{two['ports'][0]['id']}/link",
            json={"peer_port_id": sw["ports"][0]["id"]},
        ),
    )
    assert (r.status_code, r.json()["code"]) == (409, "uplink_over_air")


@pytest.mark.parametrize("group", [False, True])
def test_a_port_never_ends_up_supplying_and_taking_poe(api, group):
    """#634: two saves at once, each alone fine; the import refuses the row
    they would leave together."""
    from db_lock import lock_row
    from models import AppliancePort, NetworkAppliance

    sw = api.appliance(api.site()["id"])
    port = sw["ports"][0]["id"]

    def write(s):
        lock_row(s, NetworkAppliance, UUID(sw["id"]), key_share=True)
        s.get(AppliancePort, UUID(port)).poe_needed = "at"

    url = f"/api/appliances/{sw['id']}/ports"
    r = _while_another_writes(
        write,
        lambda: api.c.put(f"{url}-poe", json={"port_ids": [port], "poe": True})
        if group else api.c.put(f"{url}/{port}", json={"poe": True}),
    )
    assert (r.status_code, r.json()["code"]) == (422, "port_poe_both_ways")


@pytest.mark.parametrize("field, value, code", [
    ("media", "SFP+", "interface_port_not_physical"),
    ("speed", "1G", "interface_port_not_physical"),
    ("poe_needed", "at", "interface_poe_not_physical"),
])
def test_a_host_becoming_virtual_never_keeps_what_a_port_has(api, monkeypatch, field, value, code):
    """#726, #583: a VM has no port. SQLite has one writer and waits either
    way: that the host is held is checked by itself."""
    from db_lock import lock_row
    from models import Host
    from routers import _ip_validation

    held, hold = [], _ip_validation.lock_row
    monkeypatch.setattr(
        _ip_validation, "lock_row", lambda s, model, *a, **kw: (held.append(model.__name__), hold(s, model, *a, **kw))
    )
    host = api.host("nas-01")
    nic = api.interface(host["id"], "eth0")
    held.clear()

    def write(s):
        lock_row(s, Host, UUID(host["id"]), key_share=True)
        s.get(Host, UUID(host["id"])).kind = "virtual"

    r = _while_another_writes(write, lambda: api.c.put(f"/api/interfaces/{nic['id']}", json={field: value}))
    assert (r.status_code, r.json()["code"]) == (422, code)
    assert "Host" in held


def test_an_interface_never_ends_up_with_a_speed_and_a_wifi(api, on_air):
    """#726: two saves at once, each alone fine; the import refuses the row
    they would leave together."""
    from db_lock import lock_row
    from models import Interface

    wifi, nic = on_air

    def write(s):
        lock_row(s, Interface, UUID(nic["id"]))
        s.get(Interface, UUID(nic["id"])).speed = "1G"

    r = _while_another_writes(
        write, lambda: api.c.put(f"/api/interfaces/{nic['id']}", json={"wifi_id": wifi["id"]})
    )
    assert (r.status_code, r.json()["code"]) == (409, "wifi_interface_port")


@pytest.mark.parametrize("first", ["radio off", "uplink"])
@pytest.mark.parametrize("new", [False, True])
def test_an_access_point_is_never_uplinked_to_a_router_with_no_radio(api, monkeypatch, first, new):
    """#630: the uplink saved while the router's radio is turned off, on an
    access point that is there or on a new one. SQLite has one writer and
    waits either way: that the router is held is checked by itself."""
    from db_lock import lock_row
    from models import NetworkAppliance
    from routers import _wireless_uplink

    held, hold = [], _wireless_uplink.hold_and_refresh
    monkeypatch.setattr(_wireless_uplink, "hold_and_refresh", lambda s, row: (held.append(str(row.id)), hold(s, row)))

    site = api.site()["id"]
    gw = api._post("/api/appliances", {"site_id": site, "name": "gw", "kind": "router", "integrated_ap": True})
    ap = api.appliance(site, name="ap-1", kind="ap", ports=None)
    user_id = _user_id(api)

    def uplink(s):
        lock_row(s, NetworkAppliance, UUID(gw["id"]), key_share=True)
        if new:
            s.add(NetworkAppliance(
                kind="ap", name="ap-2", site_id=UUID(site), user_id=user_id, wireless_uplink_id=UUID(gw["id"])
            ))
        else:
            s.get(NetworkAppliance, UUID(ap["id"])).wireless_uplink_id = UUID(gw["id"])

    def radio_off(s):
        s.get(NetworkAppliance, UUID(gw["id"])).integrated_ap = False

    if first == "uplink":
        r = _while_another_writes(
            uplink, lambda: api.c.put(f"/api/appliances/{gw['id']}", json={"integrated_ap": False})
        )
        assert (r.status_code, r.json()["code"]) == (409, "integrated_ap_has_uplinks")
    else:
        body = {"wireless_uplink_id": gw["id"]}
        r = _while_another_writes(
            radio_off,
            lambda: api.c.post("/api/appliances", json={"site_id": site, "name": "ap-2", "kind": "ap", **body})
            if new else api.c.put(f"/api/appliances/{ap['id']}", json=body),
        )
        assert (r.status_code, r.json()["code"]) == (422, "wireless_uplink_ap_only")
        assert held == [gw["id"]]


def _joins(api, lan, wifi, ap_id, new):
    """The request of a client joining `ap_id` by name: a new interface, or
    one that is there."""
    body = {"wifi_id": wifi["id"], "wifi_ap_ids": [ap_id]}
    host = api.host("tablet-01")["id"]
    if new:
        return lambda: api.c.post("/api/interfaces", json={
            "host_id": host, "name": "wlan0", "network_id": lan["id"], "addressing": "dhcp", **body})
    nic = api.interface(host, "wlan0", network_id=lan["id"], addressing="dhcp")
    return lambda: api.c.put(f"/api/interfaces/{nic['id']}", json=body)


@pytest.mark.parametrize("what", ["wifi", "radio", "site"])
@pytest.mark.parametrize("first", ["client", "access point"])
@pytest.mark.parametrize("new", [False, True])
def test_a_client_never_joins_an_access_point_that_stops_carrying_it(api, lan, on_air, what, first, new):
    """#630: the access point drops the Wi-Fi, the router its radio, or it
    moves to another site, while a client joins it by name."""
    from models import ApplianceWifi, Interface, InterfaceWifiAp, NetworkAppliance

    wifi, nic = on_air
    office = api.site("Office")["id"]
    kind = {"kind": "router", "integrated_ap": True} if what == "radio" else {"kind": "ap"}
    ap = api._post("/api/appliances", {"name": "ap-hall", "site_id": lan["site_id"], "wifi_ids": [wifi["id"]], **kind})
    join = _joins(api, lan, wifi, ap["id"], new)

    def client_joins(s):
        s.get(Interface, UUID(nic["id"])).wifi_id = UUID(wifi["id"])
        s.add(InterfaceWifiAp(interface_id=UUID(nic["id"]), appliance_id=UUID(ap["id"])))

    def stops(s):
        row = s.get(NetworkAppliance, UUID(ap["id"]))
        if what == "site":
            row.site_id = UUID(office)
            return
        row.integrated_ap = False
        s.delete(s.get(ApplianceWifi, (UUID(ap["id"]), UUID(wifi["id"]))))

    if first == "client":
        body = {"wifi": {"wifi_ids": []}, "radio": {"integrated_ap": False}, "site": {"site_id": office}}[what]
        r = _while_another_writes(client_joins, lambda: api.c.put(f"/api/appliances/{ap['id']}", json=body))
        code = "ap_clients_pinned_off_site" if what == "site" else "ap_clients_pinned_wifi"
        assert (r.status_code, r.json()["code"]) == (409, code)
    else:
        r = _while_another_writes(stops, join)
        code = {"wifi": "wifi_ap_not_broadcasting", "radio": "wifi_ap_not_ap", "site": "wifi_ap_other_site"}[what]
        assert (r.status_code, r.json()["code"]) == (422, code)
        assert _rows(InterfaceWifiAp) == []


def _spy_on_locks(monkeypatch) -> list:
    """The locks `hold_interface` / `hold_new_interface` take, in order."""
    from routers import _ip_validation

    held, lock_row = [], _ip_validation.lock_row
    monkeypatch.setattr(_ip_validation, "lock_row",
                        lambda s, model, row_id, **kw: (held.append((model.__name__, str(row_id))), lock_row(s, model, row_id, **kw)))
    return held


@pytest.mark.parametrize("new", [False, True])
def test_the_access_points_a_client_joins_are_held_before_it(api, lan, on_air, monkeypatch, new):
    """SQLite waits either way (above): here it is the locks that are checked.
    The access points come by id and before the interface, or deleting the
    network they are managed on, which holds them and then its interfaces,
    could deadlock with a client leaving it (#630)."""
    wifi, _ = on_air
    aps = sorted(
        api._post("/api/appliances", {"name": n, "kind": "ap", "site_id": lan["site_id"], "wifi_ids": [wifi["id"]]})["id"]
        for n in ("ap-1", "ap-2")
    )
    host = api.host("tablet-01")["id"]
    body = {"wifi_id": wifi["id"], "wifi_ap_ids": aps[::-1]}
    if new:
        held = _spy_on_locks(monkeypatch)
        r = api.c.post("/api/interfaces", json={
            "host_id": host, "name": "wlan0", "network_id": lan["id"], "addressing": "dhcp", **body})
        assert r.status_code == 201, r.text
        assert held[:4] == [("Network", lan["id"]), ("Host", host), *(("NetworkAppliance", a) for a in aps)]
        return
    nic = api.interface(host, "wlan0", network_id=lan["id"], addressing="dhcp")["id"]
    held = _spy_on_locks(monkeypatch)
    aps_then_it = [*(("NetworkAppliance", a) for a in aps), ("Interface", nic)]
    # The ones it is given, then, in an edit that doesn't name them, its own.
    for sent in (body, {"name": "wlan1"}):
        held.clear()
        r = api.c.put(f"/api/interfaces/{nic}", json=sent)
        assert r.status_code == 200, r.text
        # Joining a Wi-Fi holds the host too: it must not become a VM (#726).
        host_held = [("Host", host)] if "wifi_id" in sent else []
        in_order = [("Network", lan["id"]), *host_held, *aps_then_it]
        assert held[:len(in_order)] == in_order


def test_a_client_that_joined_another_access_point_meanwhile_is_held_from_the_start(api, lan, on_air, monkeypatch):
    from models import Interface, InterfaceWifiAp

    wifi, nic = on_air
    ap = api._post("/api/appliances", {"name": "ap-hall", "kind": "ap", "site_id": lan["site_id"], "wifi_ids": [wifi["id"]]})

    def join_it(s):
        s.get(Interface, UUID(nic["id"])).wifi_id = UUID(wifi["id"])
        s.add(InterfaceWifiAp(interface_id=UUID(nic["id"]), appliance_id=UUID(ap["id"])))

    calls = _before_the_first_lock(monkeypatch, join_it)
    r = api.c.put(f"/api/interfaces/{nic['id']}", json={"name": "wlan1"})
    assert r.status_code == 200, r.text
    assert r.json()["wifi_ap_ids"] == [ap["id"]]
    assert calls[:6] == ["Network", "Interface", "let go", "Network", "NetworkAppliance", "Interface"]


def test_the_router_an_access_point_goes_through_is_held_among_them(api, monkeypatch):
    """By id with the access points, not after them: whatever else holds
    several appliances takes them by id (#630)."""
    from routers import _wireless_uplink

    held, lock_rows = [], _wireless_uplink.lock_rows

    def spy(session, model, *conditions, **where):
        held.append(set(session.exec(select(model.id).filter_by(**where).where(*conditions)).all()))
        lock_rows(session, model, *conditions, **where)

    monkeypatch.setattr(_wireless_uplink, "lock_rows", spy)
    site = api.site()["id"]
    gw = api._post("/api/appliances", {"site_id": site, "name": "gw", "kind": "router", "integrated_ap": True})
    api._post("/api/appliances", {"site_id": site, "name": "gw-2", "kind": "router", "integrated_ap": True})
    ap = api.appliance(site, name="ap-1", kind="ap", ports=None)
    r = api.c.put(f"/api/appliances/{ap['id']}", json={"wireless_uplink_id": gw["id"]})
    assert r.status_code == 200, r.text
    assert held[0] == {UUID(gw["id"]), UUID(ap["id"])}


def test_two_saves_of_a_page_at_once_keep_the_first(api):
    """#639: both were written on revision 1; the second is told, not kept."""
    from db_lock import lock_row
    from models import Page, User

    page = api._post("/api/pages", {"title": "Rules", "body": "one"})

    def first(s):
        lock_row(s, User, _user_id(api), key_share=True)
        row = s.get(Page, UUID(page["id"]))
        row.body, row.revision = "first", 2
        s.add(row)

    r = _while_another_writes(
        first, lambda: api.c.put(f"/api/pages/{page['id']}", json={"revision": 1, "body": "second"})
    )
    assert (r.status_code, r.json()["code"]) == (409, "page_changed")
    assert api.c.get(f"/api/pages/{page['id']}").json()["body"] == "first"


@pytest.fixture
def sockets(api, lan, on_air):
    """Two switches and three wired hosts beside `on_air`, nothing cabled:
    port and interface ids."""
    ports = [api.appliance(lan["site_id"], name=n)["ports"] for n in ("sw-a", "sw-b")]
    nics = [api.interface(api.host(n)["id"], "eth0")["id"] for n in ("srv-a", "srv-b", "srv-c")]
    wifi, air = on_air
    return {"a": [p["id"] for p in ports[0]], "b": [p["id"] for p in ports[1]], "sw": [p[0]["appliance_id"] for p in ports],
            "nics": nics, "wifi": wifi["id"], "air": air["id"]}


@pytest.mark.parametrize("first", ["wifi", "virtual"])
def test_a_host_becoming_virtual_never_keeps_a_wifi(api, on_air, monkeypatch, first):
    """#726, #204: a VM is never on a Wi-Fi, whichever of the two is first.
    SQLite waits either way: that the host is held is checked by itself."""
    from models import Host, Interface

    wifi, nic = on_air
    held = _spy_on_locks(monkeypatch)

    def joins(s):
        from db_lock import lock_row

        lock_row(s, Host, UUID(nic["host_id"]), key_share=True)
        s.get(Interface, UUID(nic["id"])).wifi_id = UUID(wifi["id"])

    if first == "wifi":
        r = _while_another_writes(joins, lambda: api.c.put(f"/api/hosts/{nic['host_id']}", json={"kind": "virtual"}))
        assert (r.status_code, r.json()["code"]) == (409, "host_on_wifi")
    else:
        r = _while_another_writes(
            _set(Host, nic["host_id"], kind="virtual"),
            lambda: api.c.put(f"/api/interfaces/{nic['id']}", json={"wifi_id": wifi["id"]}),
        )
        assert (r.status_code, r.json()["code"]) == (422, "wifi_vm_interface")
        assert ("Host", nic["host_id"]) in held


@pytest.mark.parametrize("first", ["appliance", "host", "wifi"])
@pytest.mark.parametrize("second", ["appliance", "host a", "host b", "wifi"])
def test_an_interface_takes_one_connection(api, sockets, first, second):
    """#726: a cable to a port, a cable to another host and a Wi-Fi, each
    saved while another is on its way to the same interface."""
    from db_lock import lock_row
    from models import ApplianceLink, HostLink, Interface

    user_id, nic, other = _user_id(api), sockets["air"], sockets["nics"][0]

    def write(s):
        lock_row(s, Interface, UUID(nic), key_share=True)
        if first == "wifi":
            s.get(Interface, UUID(nic)).wifi_id = UUID(sockets["wifi"])
        elif first == "host":
            a, b = sorted([nic, sockets["nics"][1]])
            s.add(HostLink(interface_a_id=UUID(a), interface_b_id=UUID(b), user_id=user_id))
        else:
            s.add(ApplianceLink(port_id=UUID(sockets["a"][0]), peer_interface_id=UUID(nic), user_id=user_id))

    r = _while_another_writes(write, {
        "appliance": lambda: api.c.post(
            f"/api/appliances/{sockets['sw'][1]}/ports/{sockets['b'][0]}/link", json={"peer_interface_id": nic}),
        "host a": lambda: api.c.post(f"/api/interfaces/{nic}/link", json={"peer_interface_id": other}),
        "host b": lambda: api.c.post(f"/api/interfaces/{other}/link", json={"peer_interface_id": nic}),
        "wifi": lambda: api.c.put(f"/api/interfaces/{nic}", json={"wifi_id": sockets["wifi"]}),
    }[second])
    if first == second == "wifi":
        assert r.status_code == 200, r.text  # the same Wi-Fi twice is one connection
        return
    assert r.status_code == 409, r.text
    assert len(_rows(ApplianceLink)) + len(_rows(HostLink)) == (0 if first == "wifi" else 1)
    assert (_rows_by_id(Interface)[nic].wifi_id is None) == (first != "wifi")


@pytest.mark.parametrize("mine", ["port", "peer"])
@pytest.mark.parametrize("theirs", ["port", "peer"])
def test_a_port_takes_one_cable(api, sockets, mine, theirs):
    """#726: the same port at either end of two cables saved at once. Each
    unique column sees only its own end."""
    from db_lock import lock_rows
    from models import ApplianceLink, NetworkAppliance

    user_id, (port, spare), far = _user_id(api), sockets["a"][:2], sockets["b"]

    def write(s):
        lock_rows(s, NetworkAppliance, NetworkAppliance.id.in_([UUID(i) for i in sockets["sw"]]))
        ends = (port, far[0]) if theirs == "port" else (far[0], port)
        s.add(ApplianceLink(port_id=UUID(ends[0]), peer_port_id=UUID(ends[1]), user_id=user_id))

    url = "/api/appliances/{}/ports/{}/link".format(
        *((sockets["sw"][0], port) if mine == "port" else (sockets["sw"][1], far[1])))
    peer = far[1] if mine == "port" else port
    r = _while_another_writes(write, lambda: api.c.post(url, json={"peer_port_id": peer}))
    assert r.status_code == 409, r.text
    assert len(_rows(ApplianceLink)) == 1


@pytest.mark.parametrize("what", ["port", "cable", "wifi"])
def test_connecting_a_bond_sees_what_its_members_got_meanwhile(api, sockets, what):
    """#726: a member cabled, or on a Wi-Fi, meanwhile is skipped, never
    connected twice."""
    from db_lock import lock_row
    from models import ApplianceLink, HostLink, Interface, NetworkAppliance

    user_id = _user_id(api)
    host = api.host("srv-d")["id"]
    nics = [api.interface(host, n)["id"] for n in ("eth0", "eth1")]
    lag = api.bond(name="lag1", appliance_id=sockets["sw"][0], member_ids=sockets["a"][:2])
    bond = api.bond(name="bond0", host_id=host, member_ids=nics)

    def write(s):
        if what == "port":
            lock_row(s, NetworkAppliance, UUID(sockets["sw"][0]), key_share=True)
            s.add(ApplianceLink(port_id=UUID(sockets["b"][0]), peer_port_id=UUID(sockets["a"][0]), user_id=user_id))
            return
        lock_row(s, Interface, UUID(nics[0]), key_share=True)
        if what == "wifi":
            s.get(Interface, UUID(nics[0])).wifi_id = UUID(sockets["wifi"])
        else:
            a, b = sorted([nics[0], sockets["nics"][0]])
            s.add(HostLink(interface_a_id=UUID(a), interface_b_id=UUID(b), user_id=user_id))

    r = _while_another_writes(
        write, lambda: api.c.post(f"/api/bonds/{lag['id']}/connect", json={"peer_bond_id": bond["id"]}))
    assert r.status_code == 200, r.text
    assert [c["peer_interface_id"] for c in r.json()["created"]] == [nics[1]]


@pytest.mark.parametrize("first", ["wifi", "bond"])
def test_a_bond_never_takes_an_interface_joining_a_wifi(api, sockets, monkeypatch, first):
    """#726: a bond's members are cabled. Both hold the host."""
    from db_lock import lock_row
    from models import Bond, Host, Interface

    user_id, nic = _user_id(api), sockets["air"]
    host = _rows_by_id(Interface)[nic].host_id
    second = api.interface(str(host), "eth1")["id"]
    held = _spy_on_locks(monkeypatch)

    def write(s):
        lock_row(s, Host, host, key_share=True)
        row = s.get(Interface, UUID(nic))
        if first == "wifi":
            row.wifi_id = UUID(sockets["wifi"])
        else:
            bond = Bond(name="bond0", mode="active-backup", host_id=host, user_id=user_id)
            s.add(bond)
            s.flush()
            row.bond_id = bond.id

    if first == "wifi":
        r = _while_another_writes(write, lambda: api.c.post("/api/bonds", json={
            "name": "bond0", "mode": "active-backup", "host_id": str(host), "member_ids": [nic, second]}))
        code = "bond_member_on_wifi"
    else:
        r = _while_another_writes(
            write, lambda: api.c.put(f"/api/interfaces/{nic}", json={"wifi_id": sockets["wifi"]}))
        code = "wifi_bond_interface"
    assert r.status_code >= 400 and r.json()["code"] == code, r.text
    assert ("Host", str(host)) in held


@pytest.mark.parametrize("first", ["the node goes", "bridge"])
@pytest.mark.parametrize("how", ["placement", "cluster"])
def test_a_bridge_never_stays_on_a_node_the_vm_left(api, first, how):
    """#726, #538: the VM is taken off a node, or the node out of the cluster
    of the others, while the VM is being bridged to it."""
    from db_lock import lock_row
    from models import Host, HostParent, InterfaceBridge

    user_id = _user_id(api)
    nodes = [api.host(n)["id"] for n in ("pve1", "pve2", "pve3")]
    cluster = api._post("/api/clusters", {"name": "pve", "host_ids": nodes})["id"]
    bridge = api.interface(nodes[0], "vmbr0")["id"]
    vm = api.host("vm-1", kind="virtual", parent_host_ids=nodes)["id"]
    nic = api.interface(vm, "eth0")["id"]

    def write(s):
        # What the other request holds: the VM or the node.
        lock_row(s, Host, UUID(vm if how == "placement" else nodes[0]), key_share=True)
        if first == "bridge":
            s.add(InterfaceBridge(vm_interface_id=UUID(nic), bridge_interface_id=UUID(bridge), user_id=user_id))
            return
        s.delete(s.exec(select(HostParent).where(HostParent.parent_host_id == UUID(nodes[0]))).one())
        if how == "cluster":
            s.get(Host, UUID(nodes[0])).cluster_id = None

    if first == "bridge":
        r = _while_another_writes(write, {
            "placement": lambda: api.c.put(f"/api/hosts/{vm}", json={"parent_host_ids": nodes[1:]}),
            "cluster": lambda: api.c.put(f"/api/clusters/{cluster}", json={"host_ids": nodes[1:]}),
        }[how])
        assert r.status_code == 200, r.text
    else:
        r = _while_another_writes(
            write, lambda: api.c.post(f"/api/interfaces/{nic}/bridge", json={"bridge_interface_id": bridge}))
        assert r.status_code >= 400, r.text
    assert _rows(InterfaceBridge) == []


@pytest.fixture
def panel(api, sockets) -> str:
    """A patch panel of four, and `a[0]` of `sockets` cabled to `b[0]`."""
    site = api.c.get("/api/sites").json()[0]["id"]
    made = api._post("/api/in-line-devices", {"site_id": site, "kind": "patch_panel", "name": "panel", "positions": 4})
    api._post(f"/api/appliances/{sockets['sw'][0]}/ports/{sockets['a'][0]}/link", {"peer_port_id": sockets["b"][0]})
    return made["id"]


@pytest.mark.parametrize("first", ["another cable", "fewer positions"])
def test_a_position_is_taken_by_one_cable(api, sockets, panel, first):
    """#749: two cables to one position, and a panel that shrinks under one."""
    from db_lock import lock_row
    from models import HostLink, InLineDevice, InLineStep

    user_id = _user_id(api)

    def write(s):
        lock_row(s, InLineDevice, UUID(panel), key_share=True)
        if first == "fewer positions":
            s.get(InLineDevice, UUID(panel)).positions = 2
            return
        a, b = sorted(sockets["nics"][:2])
        link = HostLink(interface_a_id=UUID(a), interface_b_id=UUID(b), user_id=user_id)
        s.add(link)
        s.flush()
        s.add(InLineStep(device_id=UUID(panel), position=4, step=0, host_link_id=link.id))

    url = f"/api/appliances/{sockets['sw'][0]}/ports/{sockets['a'][0]}/link/path"
    r = _while_another_writes(write, lambda: api.c.put(url, json={"path": [{"device_id": panel, "position": 4}]}))
    want = (409, "path_position_taken") if first == "another cable" else (422, "path_position_missing")
    assert (r.status_code, r.json()["code"] if want[0] == 409 else want[1]) == want, r.text
    assert want[1] in r.text


def test_a_panel_never_shrinks_under_a_cable(api, sockets, panel):
    from db_lock import lock_row
    from models import ApplianceLink, InLineDevice, InLineStep

    link = _rows(ApplianceLink)[0].id

    def write(s):
        lock_row(s, InLineDevice, UUID(panel), key_share=True)
        s.add(InLineStep(device_id=UUID(panel), position=4, step=0, appliance_link_id=link))

    r = _while_another_writes(write, lambda: api.c.put(f"/api/in-line-devices/{panel}", json={"positions": 2}))
    assert (r.status_code, r.json()["code"]) == (409, "in_line_position_used")

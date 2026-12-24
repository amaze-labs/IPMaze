"""A check that reads, then writes, holds the database first (#542).

Another connection has written, not yet committed: the request must wait
for it BEFORE it checks, or it decides on what was true before."""

from __future__ import annotations

import threading
import time
from importlib import import_module
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event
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


def _rows(model) -> list:
    from dependencies import engine

    with Session(engine) as s:
        return s.exec(select(model)).all()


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


@pytest.mark.parametrize("edit", ["role", "move", "bond"])
def test_a_line_recorded_meanwhile_is_not_left_where_it_cant_be(api, edit):
    """#597: a line needs a router host and no bond. Whoever changes one of
    the two waits for a line being recorded, then sees it."""
    from db_lock import lock_row
    from models import Host, Uplink

    user_id = _user_id(api)
    fw = api._post("/api/hosts", {"hostname": "fw-a", "role": "router"})
    a, b = (api._post("/api/interfaces", {"host_id": fw["id"], "name": n}) for n in ("eth0", "eth1"))
    nas = api.host("nas")

    def record(s):
        lock_row(s, Host, UUID(fw["id"]), key_share=True)
        s.add(Uplink(interface_id=UUID(a["id"]), kind="fiber", user_id=user_id))

    requests = {
        "role": lambda: api.c.put(f"/api/hosts/{fw['id']}", json={"role": None}),
        "move": lambda: api.c.put(f"/api/interfaces/{a['id']}", json={"host_id": nas["id"]}),
        "bond": lambda: api.c.post("/api/bonds", json={
            "name": "bond0", "mode": "active-backup", "host_id": fw["id"], "member_ids": [a["id"], b["id"]]}),
    }
    r = _while_another_writes(record, requests[edit])
    code = {"role": "host_has_uplinks", "move": "interface_has_uplink", "bond": "bond_member_has_uplink"}[edit]
    assert r.json()["code"] == code, r.text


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
    fw = api._post("/api/hosts", {"hostname": "fw-a", "role": "router"})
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

    a, b = (api._post("/api/hosts", {"hostname": n, "role": "router"}) for n in ("fw-a", "fw-b"))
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


@pytest.mark.parametrize("what", ["interface", "bond"])
def test_the_gateway_is_judged_on_the_role_the_host_has_now(api, lan, monkeypatch, what):
    """#590: the host is held after the network, and its role read then."""
    from models import Host

    api.c.put(f"/api/networks/{lan['id']}", json={"gateway": "10.0.0.1"})
    fw = api._post("/api/hosts", {"hostname": "fw-a", "role": "router"})
    calls = _before_the_first_lock(monkeypatch, _set(Host, fw["id"], role="server"))
    body = {"host_id": fw["id"], "name": "lan0", "network_id": lan["id"], "ip": "10.0.0.1"}
    r = api.c.post(f"/api/{what}s", json=body if what == "interface" else body | {"mode": "active-backup", "member_ids": []})
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "ip_is_gateway"
    assert calls[:2] == ["Network", "Host"]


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


def test_a_whole_scope_is_held_in_the_one_order(api, monkeypatch):
    """The sites come before the networks, like for who records a public
    address (#610): taken the other way round, each would wait for the other."""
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
    assert held == ["Tenant", "Wifi", "Site", "Network", "NetworkAppliance"]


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

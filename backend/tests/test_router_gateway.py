"""A host whose role is `router` may own its network's gateway (#590)."""

import pytest


@pytest.fixture
def net(api):
    return api.network(api.site()["id"], gateway="10.0.0.1")


def _put(api, iface, **body):
    return api.c.put(f"/api/interfaces/{iface['id']}", json=body)


def _refused(r, status, code):
    assert (r.status_code, r.json().get("code")) == (status, code), r.text


@pytest.mark.parametrize("kind", ["virtual", "physical"])
def test_a_router_host_takes_the_gateway(api, net, kind):
    fw = api.host("fw1", kind=kind, role="router")
    made = api.interface(fw["id"], "lan", network_id=net["id"], ip="10.0.0.1")
    assert _put(api, made, ip="10.0.0.9").status_code == 200
    r = _put(api, made, ip="10.0.0.1")
    assert r.status_code == 200 and r.json()["ip"] == "10.0.0.1", r.text

    # It is that host's address, counted once.
    [row] = [a for a in api.c.get(f"/api/networks/{net['id']}/addresses").json() if a["ip"] == "10.0.0.1"]
    assert (row["kind"], row["hostname"], row["gateway"]) == ("host", "fw1", True)


@pytest.mark.parametrize("role", [None, "server"])
def test_any_other_host_is_refused_it(api, net, role):
    srv = api.host("srv1", role=role)
    body = {"host_id": srv["id"], "name": "eth0", "network_id": net["id"], "ip": "10.0.0.1"}
    _refused(api.c.post("/api/interfaces", json=body), 422, "ip_is_gateway")
    other = api.interface(srv["id"], "eth1", network_id=net["id"], ip="10.0.0.5")
    _refused(_put(api, other, ip="10.0.0.1"), 422, "ip_is_gateway")


def test_the_reserved_addresses_stay_refused(api, net):
    fw = api.host("fw1", role="router")
    for ip, code in (("10.0.0.0", "ip_is_network_address"), ("10.0.0.255", "ip_is_broadcast_address")):
        body = {"host_id": fw["id"], "name": "lan", "network_id": net["id"], "ip": ip}
        _refused(api.c.post("/api/interfaces", json=body), 422, code)


def test_the_gateway_has_one_owner(api, net):
    a, b = (api.host(n, role="router") for n in ("fw1", "fw2"))
    api.interface(a["id"], "lan", network_id=net["id"], ip="10.0.0.1")
    body = {"host_id": b["id"], "name": "lan", "network_id": net["id"], "ip": "10.0.0.1"}
    r = api.c.post("/api/interfaces", json=body)
    assert r.status_code == 409, r.text


def test_next_ip_never_proposes_it(api, net):
    api.host("fw1", role="router")
    assert api.c.get(f"/api/networks/{net['id']}/next-ip").json()["ip"] == "10.0.0.2"


def test_the_address_stays_when_the_role_changes(api, net):
    fw = api.host("fw1", role="router")
    lan = api.interface(fw["id"], "lan", network_id=net["id"], ip="10.0.0.1")
    assert api.c.put(f"/api/hosts/{fw['id']}", json={"role": "server"}).status_code == 200
    r = _put(api, lan, name="lan0")
    assert r.status_code == 200 and r.json()["ip"] == "10.0.0.1", r.text


def test_moving_it_to_another_host(api, net):
    fw, fw2 = (api.host(n, role="router") for n in ("fw1", "fw2"))
    srv, srv2 = api.host("srv1"), api.host("srv2")
    lan = api.interface(fw["id"], "lan", network_id=net["id"], ip="10.0.0.1")
    _refused(_put(api, lan, host_id=srv["id"]), 422, "ip_is_gateway")
    # The address can be left behind in the same save.
    assert _put(api, lan, host_id=fw2["id"]).status_code == 200
    assert _put(api, lan, host_id=srv["id"], ip="10.0.0.7").status_code == 200

    # Between two hosts that aren't routers a tolerated address moves as before.
    assert api.c.put(f"/api/networks/{net['id']}", json={"gateway": "10.0.0.7"}).status_code == 200
    r = _put(api, lan, host_id=srv2["id"])
    assert r.status_code == 200 and r.json()["ip"] == "10.0.0.7", r.text


def test_a_bond_device_follows_the_same_rule(api, net):
    fw, srv = api.host("fw1", role="router"), api.host("srv1")
    bond = api.bond(
        name="bond0", host_id=fw["id"], network_id=net["id"], ip="10.0.0.1",
        member_ids=[api.interface(fw["id"], n)["id"] for n in ("eth0", "eth1")],
    )
    assert api.c.put(f"/api/bonds/{bond['id']}", json={"ip": "10.0.0.4"}).status_code == 200
    assert api.c.put(f"/api/bonds/{bond['id']}", json={"ip": "10.0.0.1"}).status_code == 200

    body = {
        "name": "bond0", "host_id": srv["id"], "network_id": net["id"], "ip": "10.0.0.1",
        "member_ids": [api.interface(srv["id"], n)["id"] for n in ("eth0", "eth1")],
    }
    _refused(api.c.post("/api/bonds", json=body), 422, "ip_is_gateway")

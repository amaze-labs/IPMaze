"""No interface may take its network's gateway, whatever its host: a router is
an appliance, virtual or not (#584, #624), and a pair's address is a VIP."""

import pytest


@pytest.fixture
def net(api):
    return api.network(api.site()["id"], gateway="10.0.0.1")


def _put(api, iface, **body):
    return api.c.put(f"/api/interfaces/{iface['id']}", json=body)


def _refused(r, status, code):
    assert (r.status_code, r.json().get("code")) == (status, code), r.text


@pytest.mark.parametrize("kind", ["virtual", "physical"])
@pytest.mark.parametrize("role", [None, "server"])
def test_a_host_is_refused_it(api, net, kind, role):
    srv = api.host("srv1", kind=kind, role=role)
    body = {"host_id": srv["id"], "name": "eth0", "network_id": net["id"], "ip": "10.0.0.1"}
    _refused(api.c.post("/api/interfaces", json=body), 422, "ip_is_gateway")
    other = api.interface(srv["id"], "eth1", network_id=net["id"], ip="10.0.0.5")
    _refused(_put(api, other, ip="10.0.0.1"), 422, "ip_is_gateway")


def test_a_bond_device_follows_the_same_rule(api, net):
    srv = api.host("srv1")
    body = {
        "name": "bond0", "host_id": srv["id"], "network_id": net["id"], "ip": "10.0.0.1",
        "member_ids": [api.interface(srv["id"], n)["id"] for n in ("eth0", "eth1")],
    }
    _refused(api.c.post("/api/bonds", json=body), 422, "ip_is_gateway")
    bond = api.bond(**{**body, "ip": "10.0.0.4"})
    _refused(api.c.put(f"/api/bonds/{bond['id']}", json={"ip": "10.0.0.1"}), 422, "ip_is_gateway")


def test_a_gateway_moved_onto_an_address_leaves_it(api, net):
    """An address is judged when it is written, never afterwards."""
    srv, srv2 = api.host("srv1"), api.host("srv2")
    lan = api.interface(srv["id"], "lan", network_id=net["id"], ip="10.0.0.7")
    assert api.c.put(f"/api/networks/{net['id']}", json={"gateway": "10.0.0.7"}).status_code == 200
    r = _put(api, lan, name="lan0")
    assert r.status_code == 200 and r.json()["ip"] == "10.0.0.7", r.text
    r = _put(api, lan, host_id=srv2["id"])
    assert r.status_code == 200 and r.json()["ip"] == "10.0.0.7", r.text
    # that host's address, counted once
    [row] = [a for a in api.c.get(f"/api/networks/{net['id']}/addresses").json() if a["ip"] == "10.0.0.7"]
    assert (row["kind"], row["hostname"], row["gateway"]) == ("host", "srv2", True)


def test_next_ip_never_proposes_it(api, net):
    assert api.c.get(f"/api/networks/{net['id']}/next-ip").json()["ip"] == "10.0.0.2"

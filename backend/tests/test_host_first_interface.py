"""A host saved together with its first interface (#742): both or neither."""

from __future__ import annotations

import pytest


@pytest.fixture
def lan(user_client) -> dict:
    def new(path: str, **body) -> str:
        r = user_client.post(f"/api/{path}", json=body)
        assert r.status_code == 201, r.text
        return r.json()["id"]

    site = new("sites", name="site-a")
    return {"site": site, "id": new("networks", subnet="10.20.0.0/24", gateway="10.20.0.1", site_id=site), "new": new}


def _hosts(client) -> list:
    return client.get("/api/hosts").json()


def test_both_are_saved(user_client, lan):
    made = user_client.post("/api/hosts", json={"hostname": "nas-01", "kind": "physical", "interface": {
        "name": "eth0", "mac": "02:00:5E:10:00:02", "network_id": lan["id"], "ip": "10.20.0.10",
        "media": "RJ45", "speed": "1G", "public_addresses": ["198.51.100.7"],
    }})
    assert made.status_code == 201, made.text
    (nic,) = user_client.get("/api/interfaces").json()
    assert nic["host_id"] == made.json()["id"]
    assert (nic["name"], nic["ip"], nic["addressing"], nic["speed"]) == ("eth0", "10.20.0.10", "static", "1G")
    assert nic["public_addresses"] == ["198.51.100.7"]
    (address,) = user_client.get("/api/public-addresses").json()
    assert address["site_id"] == lan["site"]


def test_a_vm_on_its_nodes(user_client, lan):
    node = lan["new"]("hosts", hostname="pve-01", kind="physical")
    made = user_client.post("/api/hosts", json={
        "hostname": "vm-01", "kind": "virtual", "parent_host_ids": [node], "parent_host_id": node,
        "interface": {"network_id": lan["id"], "addressing": "dhcp"},
    })
    assert made.status_code == 201, made.text
    assert (made.json()["parent_host_id"], made.json()["parent_host_ids"]) == (node, [node])
    (nic,) = user_client.get("/api/interfaces").json()
    assert (nic["addressing"], nic["ip"]) == ("dhcp", None)


@pytest.mark.parametrize(("interface", "code"), [
    ({"ip": "10.20.0.1"}, "ip_is_gateway"),
    ({"ip": "10.99.0.1"}, "ip_outside_subnet"),
    ({"ip": "10.20.0.10"}, "ip_used_by_interface"),
    ({"addressing": "reserved"}, None),
    ({"network_id": None, "ip": "10.20.0.11"}, "ip_requires_network"),
])
def test_an_interface_refused_leaves_no_host(user_client, lan, interface, code):
    other = lan["new"]("hosts", hostname="nas-02", kind="physical")
    lan["new"]("interfaces", host_id=other, network_id=lan["id"], ip="10.20.0.10")
    r = user_client.post("/api/hosts", json={
        "hostname": "nas-01", "kind": "physical", "interface": {"network_id": lan["id"], **interface},
    })
    assert r.status_code in (409, 422), r.text
    if code:
        assert code in r.text
    assert [h["hostname"] for h in _hosts(user_client)] == ["nas-02"]


def test_a_vm_has_no_port(user_client, lan):
    r = user_client.post("/api/hosts", json={
        "hostname": "vm-01", "kind": "virtual", "interface": {"network_id": lan["id"], "speed": "1G"},
    })
    assert (r.status_code, r.json()["code"]) == (422, "interface_port_not_physical")
    assert _hosts(user_client) == []

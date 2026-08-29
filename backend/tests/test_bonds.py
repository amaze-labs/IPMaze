"""Bonds (link aggregation): member order, and host bonds' logical
interface carrying network + IP."""

import pytest


@pytest.fixture
def host_with_ifaces(api):
    """A host with three interfaces whose names sort DIFFERENTLY from the
    creation order, so any name-based ordering is caught."""
    host = api.host("pve1")
    eth2 = api.interface(host["id"], "eth2")
    eth0 = api.interface(host["id"], "eth0")
    eth1 = api.interface(host["id"], "eth1")
    return host, [eth2, eth0, eth1]


# ---------------------------------------------------------------------
# Member order
# ---------------------------------------------------------------------

def test_host_bond_keeps_member_order_as_given(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", mode="active-backup", host_id=host["id"],
        member_ids=[eth1["id"], eth2["id"], eth0["id"]],
    )
    assert bond["member_ids"] == [eth1["id"], eth2["id"], eth0["id"]]


def test_appliance_bond_keeps_member_order_as_given(api):
    site = api.site()
    sw = api.appliance(site["id"], ports=4)
    port = {p["number"]: p["id"] for p in sw["ports"]}
    bond = api.bond(
        name="lag1", mode="active-backup", appliance_id=sw["id"],
        member_ids=[port[3], port[1]],
    )
    assert bond["member_ids"] == [port[3], port[1]]


def test_member_order_survives_a_reread(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", host_id=host["id"],
        member_ids=[eth1["id"], eth0["id"]],
    )
    r = api.c.get(f"/api/bonds/{bond['id']}")
    assert r.status_code == 200
    assert r.json()["member_ids"] == [eth1["id"], eth0["id"]]


def test_put_member_ids_reorders(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", host_id=host["id"],
        member_ids=[eth0["id"], eth1["id"]],
    )
    r = api.c.put(
        f"/api/bonds/{bond['id']}", json={"member_ids": [eth1["id"], eth0["id"]]}
    )
    assert r.status_code == 200, r.text
    assert r.json()["member_ids"] == [eth1["id"], eth0["id"]]


def test_removed_member_rejoins_at_its_new_position(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", host_id=host["id"],
        member_ids=[eth0["id"], eth1["id"], eth2["id"]],
    )
    # Drop eth0, then re-add it LAST: its old position must not leak back.
    r = api.c.put(
        f"/api/bonds/{bond['id']}", json={"member_ids": [eth2["id"], eth1["id"]]}
    )
    assert r.json()["member_ids"] == [eth2["id"], eth1["id"]]
    r = api.c.put(
        f"/api/bonds/{bond['id']}",
        json={"member_ids": [eth2["id"], eth1["id"], eth0["id"]]},
    )
    assert r.json()["member_ids"] == [eth2["id"], eth1["id"], eth0["id"]]


def test_export_import_round_trip_preserves_member_order(api, make_client):
    from tests.conftest import register, login

    host = api.host("pve1")
    eth2 = api.interface(host["id"], "eth2")
    eth0 = api.interface(host["id"], "eth0")
    eth1 = api.interface(host["id"], "eth1")
    api.bond(
        name="bond0", mode="active-backup", host_id=host["id"],
        member_ids=[eth1["id"], eth2["id"], eth0["id"]],
    )
    doc = api.c.get("/api/export").json()

    # A second user imports the document; the bond must come back in the
    # same order, resolved to that user's fresh interface ids.
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    bonds = other.get("/api/bonds").json()
    assert len(bonds) == 1
    ifaces = {i["id"]: i["name"] for i in other.get("/api/interfaces").json()}
    assert [ifaces[m] for m in bonds[0]["member_ids"]] == ["eth1", "eth2", "eth0"]

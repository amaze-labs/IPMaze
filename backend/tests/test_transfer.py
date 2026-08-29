"""Export / import round-trips and the cluster-bound HA-placement invariant
("a VM with parent nodes belongs to a cluster, and its parents belong to
that same cluster")."""

import pytest


@pytest.fixture
def ha_vm(api):
    """cluster ← {node1 (physical), vm1 (virtual, parents=[node1])}."""
    cluster = api._post("/api/clusters", {"name": "pve"})
    node1 = api.host("node1", kind="physical", cluster_id=cluster["id"])
    vm1 = api.host(
        "vm1", kind="virtual", cluster_id=cluster["id"],
        parent_host_ids=[node1["id"]],
    )
    assert vm1["parent_host_ids"] == [node1["id"]]
    assert vm1["parent_host_id"] == node1["id"]
    return {"cluster": cluster, "node1": node1, "vm1": vm1}


def _host(api, host_id):
    r = api.c.get(f"/api/hosts/{host_id}")
    assert r.status_code == 200, r.text
    return r.json()


# ---------------------------------------------------------------------
# Keep the invariant when the cluster relationship changes
# ---------------------------------------------------------------------

def test_deleting_the_cluster_clears_ha_placement(api, ha_vm):
    api.c.delete(f"/api/clusters/{ha_vm['cluster']['id']}")
    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["cluster_id"] is None
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_removing_the_vm_from_the_cluster_clears_its_placement(api, ha_vm):
    r = api.c.put(
        f"/api/clusters/{ha_vm['cluster']['id']}",
        json={"host_ids": [ha_vm["node1"]["id"]]},   # vm1 dropped
    )
    assert r.status_code == 200, r.text
    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["cluster_id"] is None
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_removing_a_parent_node_from_the_cluster_drops_it_from_vms(api, ha_vm):
    r = api.c.put(
        f"/api/clusters/{ha_vm['cluster']['id']}",
        json={"host_ids": [ha_vm["vm1"]["id"]]},     # node1 dropped
    )
    assert r.status_code == 200, r.text
    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["cluster_id"] == ha_vm["cluster"]["id"]
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_clearing_the_vm_cluster_clears_its_placement(api, ha_vm):
    r = api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={"cluster_id": None})
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["cluster_id"] is None
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_moving_the_vm_to_another_cluster_clears_its_placement(api, ha_vm):
    other = api._post("/api/clusters", {"name": "lab"})
    r = api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={"cluster_id": other["id"]})
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["cluster_id"] == other["id"]
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


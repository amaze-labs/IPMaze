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


def _reimport(api, make_client, username="carol"):
    from tests.conftest import login, register

    doc = api.c.get("/api/export").json()
    other = make_client()
    register(other, username)
    login(other, username)
    return other, other.post("/api/import", json=doc)


# ---------------------------------------------------------------------
# The reported bug: a backup taken after the cluster went away
# ---------------------------------------------------------------------

def _import_as_new_user(make_client, doc, username="carol"):
    from tests.conftest import login, register

    other = make_client()
    register(other, username)
    login(other, username)
    return other, other.post("/api/import", json=doc)


def test_import_survives_a_vm_whose_cluster_was_deleted(api, make_client, ha_vm):
    """A backup from before cluster deletion cleaned up HA placement: the
    cluster is gone from the document, the VM still lists its parent nodes.
    That document must import — dropping the orphaned placement, and saying
    so — instead of failing with "must reference a cluster"."""
    doc = api.c.get("/api/export").json()
    doc["clusters"] = []
    for h in doc["hosts"]:
        h["cluster_ref"] = None
    assert any(h["parent_host_refs"] for h in doc["hosts"])  # links still there

    other, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["imported"]["hosts"] == 2
    assert len(body["warnings"]) == 1 and "vm1" in body["warnings"][0], body
    vm = next(h for h in other.get("/api/hosts").json() if h["hostname"] == "vm1")
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_import_drops_a_parent_node_outside_the_vm_cluster(api, make_client, ha_vm):
    """Same drift, other shape: the parent node moved to another cluster."""
    doc = api.c.get("/api/export").json()
    other_cluster = {**doc["clusters"][0], "_ref": "c_other", "name": "other"}
    doc["clusters"].append(other_cluster)
    node = next(h for h in doc["hosts"] if h["hostname"] == "node1")
    node["cluster_ref"] = "c_other"

    other, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["warnings"]) == 1
    assert "vm1" in body["warnings"][0] and "node1" in body["warnings"][0], body
    hosts = {h["hostname"]: h for h in other.get("/api/hosts").json()}
    assert hosts["vm1"]["cluster_id"] is not None          # keeps its cluster
    assert hosts["vm1"]["parent_host_ids"] == []
    assert hosts["vm1"]["parent_host_id"] is None


def test_import_still_rejects_structurally_broken_placements(api, make_client, ha_vm):
    """Dropping is only for the cluster rule — a physical host with parents
    is a malformed document and stays a 422."""
    doc = api.c.get("/api/export").json()
    vm = next(h for h in doc["hosts"] if h["hostname"] == "vm1")
    vm["kind"] = "physical"
    _, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 422
    assert "only virtual hosts may have parent nodes" in r.json()["detail"]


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


def test_export_import_round_trip_after_cluster_delete_is_clean(api, make_client, ha_vm):
    api.c.delete(f"/api/clusters/{ha_vm['cluster']['id']}")
    other, r = _reimport(api, make_client)
    assert r.status_code == 200, r.text
    assert r.json()["warnings"] == []

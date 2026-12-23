"""HA placement: it is INDEPENDENT of the VM's own cluster (#133), the eligible
nodes must agree with EACH OTHER on one cluster, and the primary is optional —
"I don't know which node it is on right now" is a legitimate answer. Plus the
export/import round-trips of all of that."""

import time

import pytest


@pytest.fixture
def ha_vm(api):
    """pve ← {node1}; vm1 (virtual, no cluster of its own) placed on node1."""
    cluster = api._post("/api/clusters", {"name": "pve"})
    node1 = api.host("node1", kind="physical", cluster_id=cluster["id"])
    vm1 = api.host(
        "vm1", kind="virtual",
        parent_host_ids=[node1["id"]], parent_host_id=node1["id"],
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


def _import_as_new_user(make_client, doc, username="carol"):
    from tests.conftest import login, register

    other = make_client()
    register(other, username)
    login(other, username)
    return other, other.post("/api/import", json=doc)


# ---------------------------------------------------------------------
# Placement is independent of the VM's cluster (#133)
# ---------------------------------------------------------------------

def test_a_vm_is_placed_without_having_any_cluster(api, ha_vm):
    """The fixture itself is the assertion: no `cluster_id` on the VM, and the
    placement is accepted. This used to be a 422 ("Set a cluster before adding
    parent nodes")."""
    assert ha_vm["vm1"]["cluster_id"] is None


def test_a_vm_keeps_its_application_cluster_while_placed_elsewhere(api, ha_vm):
    """The case the old model could not express: member of k8s, running on a
    node of pve. The two planes stop competing for `cluster_id`."""
    k8s = api._post("/api/clusters", {"name": "k8s"})
    vm = api.host(
        "k8s01", kind="virtual", cluster_id=k8s["id"],
        parent_host_ids=[ha_vm["node1"]["id"]],
    )
    assert vm["cluster_id"] == k8s["id"]
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]


def test_placement_nodes_must_all_share_one_cluster(api, ha_vm):
    """Failover peers have to be coherent with each other — that is the rule
    that replaced "same cluster as the VM"."""
    other = api._post("/api/clusters", {"name": "lab"})
    node2 = api.host("node2", kind="physical", cluster_id=other["id"])
    r = api.c.post("/api/hosts", json={
        "hostname": "vm2", "kind": "virtual",
        "parent_host_ids": [ha_vm["node1"]["id"], node2["id"]],
    })
    assert r.status_code == 422
    assert "same cluster" in r.json()["detail"]


def test_cluster_less_nodes_agree_with_each_other(api):
    """Two nodes with no cluster at all share one (absent) cluster — a homelab
    that never created a Cluster can still record placement."""
    n1 = api.host("node1", kind="physical")
    n2 = api.host("node2", kind="physical")
    vm = api.host("vm1", kind="virtual", parent_host_ids=[n1["id"], n2["id"]])
    assert set(vm["parent_host_ids"]) == {n1["id"], n2["id"]}


# ---------------------------------------------------------------------
# The primary is optional: "current node unknown"
# ---------------------------------------------------------------------

def test_an_eligible_set_without_a_primary_stays_unknown(api):
    """No `eff_set[0]` guess: a VM eligible on two nodes and not pinned to one
    reports no primary at all."""
    cluster = api._post("/api/clusters", {"name": "pve"})
    n1 = api.host("node1", kind="physical", cluster_id=cluster["id"])
    n2 = api.host("node2", kind="physical", cluster_id=cluster["id"])
    vm = api.host("vm1", kind="virtual", parent_host_ids=[n1["id"], n2["id"]])
    assert set(vm["parent_host_ids"]) == {n1["id"], n2["id"]}
    assert vm["parent_host_id"] is None


def test_clearing_only_the_primary_keeps_the_eligible_set(api, ha_vm):
    """Losing track of where a VM runs is not "it may no longer run anywhere"."""
    r = api.c.put(
        f"/api/hosts/{ha_vm['vm1']['id']}", json={"parent_host_id": None}
    )
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["parent_host_id"] is None
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]


def test_clearing_the_set_clears_the_placement(api, ha_vm):
    r = api.c.put(
        f"/api/hosts/{ha_vm['vm1']['id']}", json={"parent_host_ids": []}
    )
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_the_primary_must_be_one_of_the_eligible_nodes(api, ha_vm):
    cluster2 = api._post("/api/clusters", {"name": "lab"})
    node2 = api.host("node2", kind="physical", cluster_id=cluster2["id"])
    r = api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={
        "parent_host_ids": [ha_vm["node1"]["id"]],
        "parent_host_id": node2["id"],
    })
    assert r.status_code == 422
    assert "primary parent must be one of the eligible nodes" in r.json()["detail"]


def test_dropping_the_current_node_from_the_set_leaves_it_unknown(api, ha_vm):
    """The old primary is no longer eligible and no new one was named: unknown,
    not silently re-pinned to whatever is left."""
    node2 = api.host(
        "node2", kind="physical", cluster_id=ha_vm["cluster"]["id"]
    )
    r = api.c.put(
        f"/api/hosts/{ha_vm['vm1']['id']}", json={"parent_host_ids": [node2["id"]]}
    )
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["parent_host_ids"] == [node2["id"]]
    assert vm["parent_host_id"] is None


def test_flipping_a_vm_to_physical_clears_its_placement(api, ha_vm):
    r = api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={"kind": "physical"})
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["parent_host_ids"] == [] and vm["parent_host_id"] is None


def test_a_node_vms_run_on_cannot_become_virtual(api, make_client, ha_vm):
    """Only a physical host is a parent (#394): the flip is refused, nothing
    is dropped behind the user, and the backup still restores."""
    node = ha_vm["node1"]
    r = api.c.put(f"/api/hosts/{node['id']}", json={"kind": "virtual"})
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "host_runs_vms"
    assert _host(api, node["id"])["kind"] == "physical"
    assert _host(api, ha_vm["vm1"]["id"])["parent_host_ids"] == [node["id"]]
    _, r = _reimport(api, make_client)
    assert r.status_code == 200, r.text
    # Once its VMs have moved off it, it can.
    api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={"parent_host_ids": []})
    r = api.c.put(f"/api/hosts/{node['id']}", json={"kind": "virtual"})
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------------
# What a cluster change does — and no longer does — to a placement
# ---------------------------------------------------------------------

def test_deleting_the_cluster_keeps_ha_placement(api, ha_vm):
    """Its nodes all become cluster-less together, so they still agree. A VM
    keeps running where it runs; deleting a Cluster row says nothing about the
    hardware. This used to wipe the placement."""
    api.c.delete(f"/api/clusters/{ha_vm['cluster']['id']}")
    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]
    assert vm["parent_host_id"] == ha_vm["node1"]["id"]
    assert _host(api, ha_vm["node1"]["id"])["cluster_id"] is None


def test_removing_a_lone_parent_node_from_the_cluster_keeps_it(api, ha_vm):
    """A single eligible node always agrees with itself, whatever cluster it
    ends up in — its cluster is not the VM's business."""
    r = api.c.put(
        f"/api/clusters/{ha_vm['cluster']['id']}", json={"host_ids": []}
    )
    assert r.status_code == 200, r.text
    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]


def test_moving_one_of_two_parent_nodes_away_drops_only_that_node(api, ha_vm):
    """node2 leaves for another cluster: it stops being a failover peer of
    node1, so it leaves the VM's set — and the VM falls back to unknown when
    that node was where it was running."""
    node2 = api.host("node2", kind="physical", cluster_id=ha_vm["cluster"]["id"])
    r = api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={
        "parent_host_ids": [ha_vm["node1"]["id"], node2["id"]],
        "parent_host_id": node2["id"],
    })
    assert r.status_code == 200, r.text

    lab = api._post("/api/clusters", {"name": "lab"})
    r = api.c.put(f"/api/hosts/{node2['id']}", json={"cluster_id": lab["id"]})
    assert r.status_code == 200, r.text

    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]
    assert vm["parent_host_id"] is None


def test_moving_a_parent_node_out_via_the_cluster_endpoint_prunes_too(api, ha_vm):
    """Same pruning when the membership change comes from the cluster side."""
    node2 = api.host("node2", kind="physical", cluster_id=ha_vm["cluster"]["id"])
    api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={
        "parent_host_ids": [ha_vm["node1"]["id"], node2["id"]],
    })
    lab = api._post("/api/clusters", {"name": "lab"})
    r = api.c.put(f"/api/clusters/{lab['id']}", json={"host_ids": [node2["id"]]})
    assert r.status_code == 200, r.text

    vm = _host(api, ha_vm["vm1"]["id"])
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]


def test_clearing_the_vm_cluster_keeps_its_placement(api, ha_vm):
    k8s = api._post("/api/clusters", {"name": "k8s"})
    api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={"cluster_id": k8s["id"]})
    r = api.c.put(f"/api/hosts/{ha_vm['vm1']['id']}", json={"cluster_id": None})
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["cluster_id"] is None
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]


def test_moving_the_vm_to_another_cluster_keeps_its_placement(api, ha_vm):
    other = api._post("/api/clusters", {"name": "k8s"})
    r = api.c.put(
        f"/api/hosts/{ha_vm['vm1']['id']}", json={"cluster_id": other["id"]}
    )
    assert r.status_code == 200, r.text
    vm = r.json()
    assert vm["cluster_id"] == other["id"]
    assert vm["parent_host_ids"] == [ha_vm["node1"]["id"]]


# ---------------------------------------------------------------------
# Export / import
# ---------------------------------------------------------------------

def test_round_trip_preserves_a_cluster_less_placement(api, make_client, ha_vm):
    """The document older releases refused to restore: a VM with parent nodes
    and no cluster. It is simply valid now — no warning, links intact."""
    other, r = _reimport(api, make_client)
    assert r.status_code == 200, r.text
    assert r.json()["warnings"] == []
    hosts = {h["hostname"]: h for h in other.get("/api/hosts").json()}
    assert hosts["vm1"]["parent_host_ids"] == [hosts["node1"]["id"]]
    assert hosts["vm1"]["parent_host_id"] == hosts["node1"]["id"]


def test_round_trip_after_cluster_delete_is_clean(api, make_client, ha_vm):
    api.c.delete(f"/api/clusters/{ha_vm['cluster']['id']}")
    other, r = _reimport(api, make_client)
    assert r.status_code == 200, r.text
    assert r.json()["warnings"] == []
    hosts = {h["hostname"]: h for h in other.get("/api/hosts").json()}
    assert hosts["vm1"]["parent_host_ids"] == [hosts["node1"]["id"]]


def test_round_trip_preserves_an_unknown_current_node(api, make_client):
    """A VM eligible on two nodes with no primary must not come back pinned to
    the first one — the importer does not invent a fact the export never
    claimed."""
    cluster = api._post("/api/clusters", {"name": "pve"})
    n1 = api.host("node1", kind="physical", cluster_id=cluster["id"])
    n2 = api.host("node2", kind="physical", cluster_id=cluster["id"])
    api.host("vm1", kind="virtual", parent_host_ids=[n1["id"], n2["id"]])

    other, r = _reimport(api, make_client)
    assert r.status_code == 200, r.text
    vm = next(h for h in other.get("/api/hosts").json() if h["hostname"] == "vm1")
    assert len(vm["parent_host_ids"]) == 2
    assert vm["parent_host_id"] is None


def test_import_drops_a_placement_spanning_two_clusters(api, make_client, ha_vm):
    """Only a hand-edited document can carry it (the API refuses to create it),
    and refusing the whole restore for it would be worse than dropping it."""
    doc = api.c.get("/api/export").json()
    lab = {**doc["clusters"][0], "_ref": "c_lab", "name": "lab"}
    doc["clusters"].append(lab)
    doc["hosts"].append({
        "_ref": "h_node2", "hostname": "node2", "kind": "physical",
        "cluster_ref": "c_lab", "label_refs": [],
    })
    vm = next(h for h in doc["hosts"] if h["hostname"] == "vm1")
    vm["parent_host_refs"] = [vm["parent_host_refs"][0], "h_node2"]
    vm["parent_host_ref"] = None

    other, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["warnings"]) == 1 and "vm1" in body["warnings"][0], body
    assert "same cluster" in body["warnings"][0]
    hosts = {h["hostname"]: h for h in other.get("/api/hosts").json()}
    assert hosts["vm1"]["parent_host_ids"] == []
    assert hosts["vm1"]["parent_host_id"] is None


def test_import_still_rejects_structurally_broken_placements(api, make_client, ha_vm):
    """Dropping is for what the app itself could leave behind (#133, #538):
    a parent the document doesn't hold is a malformed document, a 422."""
    doc = api.c.get("/api/export").json()
    vm = next(h for h in doc["hosts"] if h["hostname"] == "vm1")
    vm["parent_host_refs"], vm["parent_host_ref"] = ["h_NOPE"], None
    _, r = _import_as_new_user(make_client, doc)
    assert r.status_code == 422
    assert r.json()["code"] == "import_host_ref_not_found"


# ---------------------------------------------------------------------
# An import error names its row in parts, not only in English (#334)
# ---------------------------------------------------------------------

def test_an_import_error_names_its_row_in_parts(user_client):
    doc = {
        "$schema": "ipmaze-export-v1",
        "hosts": [{"_ref": "h_0", "hostname": "web-1"}],
        "interfaces": [{"host_ref": "h_0", "network_ref": "n_NOPE"}],
    }
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    body = r.json()
    # `detail` reads as it always has; `row` lets the SPA word it.
    assert body["detail"] == "Interface #0 (unnamed): network_ref 'n_NOPE' does not match any network"
    assert body["params"]["row"] == {"kind": "interface", "name": None, "index": 0}


def test_a_backup_of_a_large_workspace_restores(api):
    """The import stopped at 10,000 rows of a kind; the export doesn't (#563)."""
    api.site()
    doc = api.c.get("/api/export").json()
    doc["labels"] = [{"_ref": f"l{i}", "name": f"label-{i}"} for i in range(10_001)]
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text[:300]
    assert r.json()["imported"]["labels"] == 10_001


def test_checking_the_cables_takes_time_in_proportion(api, monkeypatch):
    """Every cable rebuilt the set of the interfaces already cabled (#570):
    this document took the square of its size to be refused."""
    monkeypatch.setattr("routers.transfer.MAX_IMPORT_ROWS", 100_000)
    n = 30_000
    api.site()
    doc = api.c.get("/api/export").json()
    doc["hosts"] = [{"_ref": "h", "hostname": "web-01", "kind": "physical"}]
    doc["interfaces"] = [{"_ref": f"i{i}", "host_ref": "h"} for i in range(2 * n)]
    doc["host_links"] = [{"interface_a_ref": f"i{2 * i}", "interface_b_ref": f"i{2 * i + 1}"} for i in range(n)]
    # The last cable is refused: the checks run, nothing is written.
    doc["host_links"].append({"interface_a_ref": "i0", "interface_b_ref": "i0"})
    started = time.process_time()
    r = api.c.post("/api/import", json=doc)
    took = time.process_time() - started
    assert r.status_code == 422, r.text[:300]
    assert r.json()["code"] == "import_interface_linked_to_self"
    assert took < 8, f"{took:.1f}s"

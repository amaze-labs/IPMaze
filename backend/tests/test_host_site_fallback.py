"""A host nothing votes for is where the others put it (#584): the nodes it
may run on, else its cluster's other members, on what those say by
themselves. Never a host whose own votes disagree."""

from __future__ import annotations

import pytest


@pytest.fixture
def two(api):
    a, b = api.site("site-a"), api.site("site-b")
    return {"a": a, "b": b, "net_a": api.network(a["id"], "10.20.0.0/24"), "net_b": api.network(b["id"], "10.30.0.0/24")}


def _site(api, host):
    """Its site, the same wherever it is shown."""
    sites = {h["id"]: h["site_id"] for h in api.c.get("/api/hosts/overview").json()}
    for s in api.c.get("/api/sites/overview").json():
        assert s["hosts"] == list(sites.values()).count(s["site_id"]), s["site_name"]
    return sites[host["id"]]


def _at(api, host, *networks):
    for i, n in enumerate(networks):
        api.interface(host["id"], f"eth{i}", network_id=n["id"])


def _cluster(api, name="virt-a"):
    return api._post("/api/clusters", {"name": name, "type": "proxmox"})["id"]


def test_the_nodes_then_the_cluster(api, two):
    virt, k8s = _cluster(api), _cluster(api, "k8s-a")
    node = api.host("node-a", kind="physical", cluster_id=virt)
    peer = api.host("k8s-1", cluster_id=k8s)
    vm = api.host("vm-1", kind="virtual", cluster_id=k8s, parent_host_ids=[node["id"]])
    assert _site(api, vm) is None
    _at(api, peer, two["net_b"])
    assert _site(api, vm) == two["b"]["id"]  # the nodes say nothing yet
    _at(api, node, two["net_a"])
    assert _site(api, vm) == two["a"]["id"]
    _at(api, vm, two["net_b"])
    assert _site(api, vm) == two["b"]["id"]  # its own vote, always first


def test_a_conflict_is_never_settled(api, two):
    virt = _cluster(api)
    node, other = (api.host(n, kind="physical", cluster_id=virt) for n in ("node-a", "node-b"))
    _at(api, node, two["net_a"])
    torn = api.host("vm-1", kind="virtual", parent_host_ids=[node["id"]])
    _at(api, torn, two["net_a"], two["net_b"])
    assert _site(api, torn) is None
    # nor is the nodes' own disagreement, not even by the cluster
    _at(api, other, two["net_b"])
    k8s = _cluster(api, "k8s-a")
    _at(api, api.host("k8s-1", cluster_id=k8s), two["net_a"])
    vm = api.host("vm-2", kind="virtual", cluster_id=k8s, parent_host_ids=[node["id"], other["id"]])
    assert _site(api, vm) is None


def test_a_guess_is_no_evidence(api, two):
    """vm-2's node is itself placed by a guess: nobody's rests on another's."""
    virt = _cluster(api)
    known, silent = (api.host(n, kind="physical", cluster_id=virt) for n in ("node-a", "node-b"))
    _at(api, known, two["net_a"])
    assert _site(api, silent) == two["a"]["id"]
    vm = api.host("vm-2", kind="virtual", parent_host_ids=[silent["id"]])
    assert _site(api, vm) is None


def test_the_line_of_a_host_placed_by_its_cluster(api, two):
    """Its addresses are at that site, and they place nobody in turn."""
    c = _cluster(api)
    _at(api, api.host("srv-1", cluster_id=c), two["net_a"])
    edge = api.host("srv-2", cluster_id=c)
    wan = api.interface(edge["id"], "wan0")
    r = api.c.put(f"/api/interfaces/{wan['id']}/uplink", json={"kind": "fiber", "public_addresses": ["198.51.100.25"]})
    assert r.status_code == 200, r.text
    [a] = api.c.get("/api/public-addresses").json()
    assert (a["derived_site_id"], _site(api, edge)) == (two["a"]["id"], two["a"]["id"])
    rented = api.host("srv-3")
    nic = api.interface(rented["id"], "eth0")
    r = api.c.put(f"/api/public-addresses/{a['id']}", json={"interface_id": nic["id"]})
    assert r.status_code == 200, r.text
    assert _site(api, rented) is None

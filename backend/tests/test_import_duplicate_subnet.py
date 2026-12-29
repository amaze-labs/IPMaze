"""A document can't hold one subnet twice in one place (#466, #724): the rule
of `routers/_subnet_place.py`, on the whole document."""

import copy

import pytest

DOC = {
    "$schema": "ipmaze-export-v1",
    "sites": [
        {"_ref": "s0", "name": "site-a", "latitude": 45.0, "longitude": 9.0},
        {"_ref": "s1", "name": "site-b", "latitude": 46.0, "longitude": 9.0},
    ],
    "networks": [
        {"_ref": "n0", "site_ref": "s0", "subnet": "10.20.0.0/24"},
        {"_ref": "n1", "site_ref": "s0", "subnet": "10.20.0.0/24"},
    ],
}


def _check(client, headers):
    r = client.post("/api/import", json=DOC, headers=headers)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "import_duplicate_subnet"
    assert r.json()["params"]["subnet"] == "10.20.0.0/24"
    assert client.get("/api/networks", headers=headers).json() == []


def test_a_workspace_import_refuses_a_subnet_twice(user_client):
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    _check(user_client, {"X-Tenant-ID": t})


def test_a_personal_import_says_which_subnet(user_client):
    _check(user_client, {})


@pytest.mark.parametrize("workspace", [False, True])
def test_a_subnet_at_two_sites_and_in_two_virtual_networks_comes_back(user_client, workspace):
    c = user_client
    if workspace:
        c.headers["X-Tenant-ID"] = c.post("/api/tenants", json={"name": "acme"}).json()["id"]
    doc = copy.deepcopy(DOC)
    doc["networks"][1]["site_ref"] = "s1"
    doc["sites"].append({"_ref": "s2", "name": "cloud-a", "cloud": True})
    doc["appliances"] = [
        {"_ref": f"a{i}", "name": f"vnet-{i}", "kind": "vnet", "site_ref": "s2"} for i in range(2)
    ]
    doc["networks"] += [
        {"_ref": f"c{i}", "site_ref": "s2", "subnet": "10.20.0.0/24", "cloud_network_ref": ref}
        for i, ref in enumerate(("a0", "a1", None))
    ]
    assert c.post("/api/import", json=doc).status_code == 200
    out = c.get("/api/export").json()
    assert len(out["networks"]) == 5
    r = c.post("/api/import", json=out)
    assert r.status_code == 200, r.text
    assert len(c.get("/api/networks").json()) == 5

    # The same virtual network twice is still refused.
    next(n for n in out["networks"] if n.get("cloud_network_ref"))["cloud_network_ref"] = next(
        n["cloud_network_ref"] for n in reversed(out["networks"]) if n.get("cloud_network_ref"))
    assert c.post("/api/import", json=out).json()["code"] == "import_duplicate_subnet"


def test_two_meshes_may_share_a_range(user_client):
    """#343 M13: mesh ranges are exempt, as in the index."""
    doc = {
        "$schema": "ipmaze-export-v1",
        "networks": [
            {"_ref": "m0", "kind": "mesh", "subnet": "100.64.0.0/10"},
            {"_ref": "m1", "kind": "mesh", "subnet": "100.64.0.0/10"},
        ],
        "overlays": [
            {"_ref": "o0", "name": "mesh-a", "provider": "x", "subnet": "100.64.0.0/10", "network_ref": "m0"},
            {"_ref": "o1", "name": "mesh-b", "provider": "x", "subnet": "100.64.0.0/10", "network_ref": "m1"},
        ],
    }
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text

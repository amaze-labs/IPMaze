"""A document can't hold one subnet twice among its site networks (#466).
Personal scope had a unique index for it (a generic 409 from the database);
a workspace has only the create route's check, which the importer skipped:
both networks were stored."""

DOC = {
    "$schema": "ipmaze-export-v1",
    "sites": [
        {"_ref": "s0", "name": "site-a", "latitude": 45.0, "longitude": 9.0},
        {"_ref": "s1", "name": "site-b", "latitude": 46.0, "longitude": 9.0},
    ],
    "networks": [
        {"_ref": "n0", "site_ref": "s0", "subnet": "10.20.0.0/24"},
        {"_ref": "n1", "site_ref": "s1", "subnet": "10.20.0.0/24"},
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

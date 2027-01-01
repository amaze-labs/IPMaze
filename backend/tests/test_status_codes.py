"""Creates answer 201 Created; everything else stays 200.

REST semantics, and what lets a metering proxy in front of IPMaze tell a
resource creation apart from an action without IPMaze knowing about it."""

CREATES = {
    ("post", "/api/sites"),
    ("post", "/api/wifis"),
    ("post", "/api/networks"),
    ("post", "/api/public-addresses"),
    ("post", "/api/interfaces"),
    ("post", "/api/in-line-devices"),
    ("post", "/api/hosts"),
    ("post", "/api/vips"),
    ("post", "/api/reservations"),
    ("post", "/api/networks/{network_id}/scan-ignores"),
    ("post", "/api/clusters"),
    ("post", "/api/labels"),
    ("post", "/api/pages"),
    ("post", "/api/bonds"),
    ("post", "/api/appliances"),
    ("post", "/api/appliances/{appliance_id}/duplicate"),
    ("post", "/api/appliances/{appliance_id}/ports"),
    ("post", "/api/site-vpns"),
    ("post", "/api/interfaces/{interface_id}/link"),
    ("post", "/api/interfaces/{vm_interface_id}/bridge"),
    ("post", "/api/appliances/{appliance_id}/ports/{port_id}/link"),
    ("post", "/api/users/me/api-tokens"),
    ("post", "/api/users/me/passkeys"),
    ("post", "/api/tenants"),
    ("post", "/api/personal/convert-to-tenant"),
    ("post", "/api/tenants/{tenant_id}/invitations"),
    ("post", "/api/tenants/{tenant_id}/tokens"),
    ("post", "/api/overlays"),
    ("post", "/api/overlays/{overlay_id}/members"),
    ("post", "/api/overlays/{overlay_id}/routes"),
}


def test_openapi_documents_201_exactly_on_the_creates(client):
    doc = client.get("/openapi.json").json()
    documented_201 = set()
    for path, item in doc["paths"].items():
        for method, op in item.items():
            if method == "post" and "201" in op.get("responses", {}):
                documented_201.add((method, path))
    assert documented_201 == CREATES


def test_openapi_documents_204_exactly_where_there_is_nothing_to_say(client):
    doc = client.get("/openapi.json").json()
    silent = {
        (method, path) for path, item in doc["paths"].items() for method, op in item.items() if "204" in op["responses"]
    }
    assert silent == {("put", "/api/sites/{site_id}/public-ip"), ("post", "/api/sites/{site_id}/agent/scan")}


def test_create_returns_201_with_the_body(user_client):
    r = user_client.post(
        "/api/sites", json={"name": "Home", "latitude": 45.0, "longitude": 9.0}
    )
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "Home"


def test_actions_and_edits_stay_200(api):
    site = api.site()
    r = api.c.put(f"/api/sites/{site['id']}", json={"name": "Lab"})
    assert r.status_code == 200
    r = api.c.post("/api/logout")
    assert r.status_code == 200

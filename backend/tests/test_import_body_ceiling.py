"""The import's larger body ceiling is for someone who may import (#444).

`MAX_IMPORT_BYTES` (32 MB) used to be granted by the path alone, and FastAPI
reads and parses a body before any dependency runs: an anonymous caller could
make the one worker parse 32 MB of JSON before being told 401. Now a caller
who could not import gets the ordinary ceiling, 413 before the body is read."""

import json

from tests.conftest import Api, join, login, register

# Above MAX_BODY_BYTES (2 MB), below MAX_IMPORT_BYTES (32 MB).
BIG = b"[" + b" " * (3 * 1024 * 1024) + b"]"
JSON = {"Content-Type": "application/json"}


def _big_export(user_client) -> bytes:
    """A real export, padded with whitespace to more than 2 MB."""
    api = Api(user_client)
    for i in range(3):
        api.site(f"site-{i}")
    body = json.dumps(user_client.get("/api/export").json()).encode()
    # Pad with whitespace: still the same document, now over the 2 MB cap.
    return body + b" " * (3 * 1024 * 1024 - len(body))


def test_an_anonymous_import_gets_the_ordinary_ceiling(client):
    r = client.post("/api/import", content=BIG, headers=JSON)
    assert r.status_code == 413, r.text
    assert r.json()["code"] == "request_body_too_large"


def test_an_unknown_token_gets_the_ordinary_ceiling(client):
    r = client.post(
        "/api/import", content=BIG,
        headers={**JSON, "Authorization": "Bearer ipmz_" + "0" * 43},
    )
    assert r.status_code == 413, r.text


def test_a_small_anonymous_import_is_still_a_401(client):
    r = client.post("/api/import", content=b"{}", headers=JSON)
    assert r.status_code == 401, r.text


def test_the_owner_still_imports_a_big_document(user_client):
    body = _big_export(user_client)
    assert len(body) > 2 * 1024 * 1024
    r = user_client.post("/api/import", content=body, headers=JSON)
    assert r.status_code == 200, r.text
    assert r.json()["imported"]["sites"] == 3


def test_a_workspace_manager_gets_the_ordinary_ceiling(user_client, make_client):
    r = user_client.post("/api/tenants", json={"name": "acme"})
    tid = r.json()["id"]
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    join(user_client, bob, tid, "bob", "manager")

    r = bob.post("/api/import", content=BIG, headers={**JSON, "X-Tenant-ID": tid})
    assert r.status_code == 413, r.text
    # The workspace's admin keeps the import ceiling there.
    r = user_client.post("/api/import", content=BIG, headers={**JSON, "X-Tenant-ID": tid})
    assert r.status_code == 422, r.text


# ---- #445: a ref list inside a row is bounded like a list of rows --------
def test_a_ref_list_longer_than_any_document_is_refused(user_client, monkeypatch):
    """Whatever the operator raises `MAX_IMPORT_ROWS` to."""
    from routers import transfer
    from routers.transfer import _IMPORT_LIST_MAX

    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 10 * _IMPORT_LIST_MAX)
    doc = {
        "$schema": "ipmaze-export-v1",
        "sites": [{"_ref": "s0", "name": "site-a", "latitude": 45.0, "longitude": 9.0}],
        "wifis": [{"_ref": "w0", "ssid": "home-wifi"}],
        "appliances": [{"_ref": "a0", "site_ref": "s0", "name": "ap-a", "kind": "ap",
                        "wifi_refs": ["w0"] * (_IMPORT_LIST_MAX + 1)}],
    }
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    assert r.json()["detail"][0]["loc"][-1] == "wifi_refs"

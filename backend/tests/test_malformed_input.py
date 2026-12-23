"""Input nobody can store is refused by name, never a 500 (#562)."""

import pytest

H = {"Content-Type": "application/json"}


def _doc(api, last_seen):
    o = api.c.post("/api/overlays", json={"name": "mesh", "provider": "x"}).json()
    r = api.c.post(f"/api/overlays/{o['id']}/members", json={"name": "phone", "last_seen": "2026-08-01T10:00:00+02:00"})
    assert r.status_code == 201, r.text
    doc = api.c.get("/api/export").json()
    assert doc["overlay_members"][0]["last_seen"]
    doc["overlay_members"][0]["last_seen"] = last_seen
    return doc


@pytest.mark.parametrize("value", ["yesterday", "2026-13-01T00:00:00Z", "0001-01-01T00:00:00+14:00", "9999-12-31T23:59:59-14:00"])
def test_an_import_refuses_a_last_seen_that_is_no_date(api, value):
    r = api.c.post("/api/import", json=_doc(api, value))
    assert r.status_code == 422, r.text
    assert "last_seen" in r.text


@pytest.mark.parametrize("value,stored", [
    ("2026-08-01T10:00:00+02:00", "2026-08-01T08:00:00Z"),
    ("2026-08-01T08:00:00", "2026-08-01T08:00:00Z"),
    ("", None),
    (None, None),
])
def test_an_import_keeps_a_last_seen_that_is_one(api, value, stored):
    r = api.c.post("/api/import", json=_doc(api, value))
    assert r.status_code == 200, r.text
    o = api.c.get("/api/overlays").json()[0]
    got = api.c.get(f"/api/overlays/{o['id']}/members").json()[0]["last_seen"]
    assert (got and got.replace("+00:00", "Z")) == stored


def test_a_member_refuses_a_last_seen_out_of_range(api):
    o = api.c.post("/api/overlays", json={"name": "mesh", "provider": "x"}).json()
    r = api.c.post(f"/api/overlays/{o['id']}/members", json={"name": "p", "last_seen": "0001-01-01T00:00:00+14:00"})
    assert r.status_code == 422, r.text


@pytest.mark.parametrize("body", [
    r'{"name": "\ud800", "latitude": 45, "longitude": 9}',
    r'{"name": "a", "latitude": "\ud800", "longitude": 9}',
    r'{"name": "a", "latitude": {"\udfff": 1}, "longitude": 9}',
    r'{"\ud800": 1}',
])
def test_half_a_surrogate_pair_is_a_422(api, body):
    r = api.c.post("/api/sites", headers=H, content=body)
    assert r.status_code == 422, r.text


def test_an_import_with_one_is_a_422(api):
    doc = _doc(api, None)
    doc["overlay_members"][0]["name"] = "@@"
    import json

    r = api.c.post("/api/import", headers=H, content=json.dumps(doc).replace("@@", r"\ud800"))
    assert r.status_code == 422, r.text


def test_a_path_that_is_no_file_name(tmp_path):
    from main import _spa_file

    (tmp_path / "logo.svg").write_text("x")
    assert _spa_file(tmp_path, "logo.svg").name == "logo.svg"
    assert _spa_file(tmp_path, "hosts/1") is None
    assert _spa_file(tmp_path, "") is None
    from api_errors import ApiError

    with pytest.raises(ApiError) as e:
        _spa_file(tmp_path, "../secret")
    assert e.value.status_code == 404
    # No file: the app's own page or a 404, as this Python's pathlib has it.
    for bad in ("\0", "a\0b", "x" * 5000, "\ud800"):
        try:
            assert _spa_file(tmp_path, bad) is None
        except ApiError as e:
            assert e.status_code == 404


def test_a_long_server_name_does_not_cost_the_measurement(api):
    site = api.site()
    r = api.c.post(f"/api/sites/{site['id']}/agent/report", json={
        "download_mbps": 900, "upload_mbps": 300, "server": "s" * 200, "isp": "i" * 121,
    })
    assert r.status_code in (200, 201), r.text
    assert (r.json()["server"], r.json()["isp"]) == ("s" * 120, "i" * 120)


def test_one_that_no_field_check_catches_is_a_422(client):
    r = client.post("/api/login", headers=H, content=r'{"username": "\ud800", "password": "\udfff"}')
    assert r.status_code in (401, 422), r.text
    r = client.post("/api/register", headers=H, content=r'{"username": "bob", "password": "long enough pass \ud800"}')
    assert r.status_code == 422, r.text


def _nested(kind, depth):
    return "[" * depth + "]" * depth if kind == "list" else '{"a":' * depth + "1" + "}" * depth


@pytest.mark.parametrize("kind", ["list", "dict"])
@pytest.mark.parametrize("depth", [20, 900, 1000, 5000])
@pytest.mark.parametrize("path,body", [
    ("/api/login", '{"username": %s, "password": "x"}'),
    ("/api/sites", '{"name": %s, "latitude": 45, "longitude": 9}'),
    ("/api/import", '{"$schema": "ipmaze-export-v1", "labels": %s}'),
    ("/api/import", '{"$schema": "ipmaze-export-v1", "labels": [{"_ref": "l_0", "name": %s}]}'),
])
def test_a_deeply_nested_body_is_refused_as_any_other(api, app, path, body, depth, kind):
    from fastapi.testclient import TestClient

    # The answer, not the exception: pytest takes minutes to print one that deep.
    client = TestClient(app, raise_server_exceptions=False)
    if path != "/api/login":
        client.cookies = api.c.cookies
    r = client.post(path, headers=H, content=body % _nested(kind, depth))
    # 400 when Python's own JSON reader gives up first.
    assert r.status_code in ((422,) if depth <= 900 else (400, 422)), r.text[:200]
    assert r.json()["detail"]


def test_the_422_still_repeats_a_normal_input(api):
    r = api.c.post("/api/sites", json={"name": {"a": [{"b": 1}]}, "latitude": 45, "longitude": 9})
    assert r.status_code == 422, r.text
    assert {"a": [{"b": 1}]} in [e["input"] for e in r.json()["detail"]]


@pytest.mark.parametrize("content_type", ["text/plain", "application/x-www-form-urlencoded", None])
@pytest.mark.parametrize("body", [b"\xff\xfe", b"\0" * 100_000, b'{"username": "a", "password": "b"}'])
def test_a_body_that_is_not_json_is_a_422_that_does_not_repeat_it(client, api, content_type, body):
    headers = {"Content-Type": content_type} if content_type else {}
    for c, path in ((client, "/api/login"), (client, "/api/register"), (api.c, "/api/sites")):
        r = c.post(path, headers=headers, content=body)
        assert r.status_code == 422, r.text[:200]
        assert [e["input"] for e in r.json()["detail"]] == ["(not JSON)"]


def test_a_422_repeats_the_start_of_a_long_input(api):
    long = "x" * 500_000 + "\U0001f3e0"
    for body in (
        {"name": long, "latitude": long, "longitude": 9},
        {"description": [long] * 3},                       # the same input once per missing key
        {"name": {f"key-{i}": "value" for i in range(50_000)}},
        {"name": {long: 1}},
        [[1] * 500_000],
    ):
        r = api.c.post("/api/sites", json=body)
        assert r.status_code == 422, r.text[:200]
        assert len(r.content) < 50_000
        assert all(e["loc"] and e["msg"] and e["type"] for e in r.json()["detail"])


def test_a_422_lists_the_first_errors(api):
    host = api.host()
    r = api.c.put(f"/api/hosts/{host['id']}/interfaces/order", json={"interface_ids": ["no"] * 1024})
    assert r.status_code == 422, r.text[:200]
    assert len(r.json()["detail"]) == 100
    assert [e["loc"][-1] for e in r.json()["detail"]] == list(range(100))


def test_an_error_names_the_start_of_a_long_value():
    from api_errors import TEXT_MAX, api_error, invalid

    long = "\U0001f3e0" * 50_000
    e = api_error("import_ref_duplicate", kind="host", ref=long)
    assert e.params == {"kind": "host", "ref": "\U0001f3e0" * TEXT_MAX + "…"}
    assert len(e.detail) < TEXT_MAX + 100
    e = api_error("import_row_invalid", label="a", message="b", row={"name": long})
    assert len(e.params["row"]["name"]) == TEXT_MAX + 1
    assert len(invalid("dhcp_dns_invalid", value=long).message()) < TEXT_MAX + 100


@pytest.mark.parametrize("field, value", [
    ("gateway", "1"), ("dhcp_dns", ["1"]), ("dhcp_dns", ["10.20.0.1", "1"]),
])
def test_a_long_address_is_refused_by_its_length(api, field, value):
    site = api.site()
    long = [v * 100_000 if v == "1" else v for v in value] if isinstance(value, list) else value * 100_000
    r = api.c.post("/api/networks", json={"subnet": "10.20.0.0/24", "site_id": site["id"], field: long})
    assert r.status_code == 422, r.text[:300]
    (error,) = r.json()["detail"]
    assert error["loc"] == ["body", field]
    assert len(error["msg"]) < 100


def test_a_mac_takes_any_separators_within_reason():
    from models import _normalize_mac

    assert _normalize_mac("02 - 00 - 5e - 00 - 53 - 01") == "02:00:5E:00:53:01"
    with pytest.raises(ValueError):
        _normalize_mac("02:00:5e:00:53:01" + " " * 1000)

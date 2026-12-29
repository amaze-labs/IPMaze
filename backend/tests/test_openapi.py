"""What clients, tool generators and agents read first (#338): the OpenAPI
schema, whose operationIds are the route functions' names, and /llms.txt."""

import collections
import re

import pytest


def test_operation_ids_are_unique_function_names(client):
    doc = client.get("/openapi.json").json()
    ids = [op["operationId"] for item in doc["paths"].values() for op in item.values()]
    dups = [i for i, n in collections.Counter(ids).items() if n > 1]
    assert not dups, f"two routes share a function name: {dups}"
    generated = ("_get", "_post", "_put", "_patch", "_delete")
    assert not [i for i in ids if i.endswith(generated)], "FastAPI's generated ids are back"
    assert "read_hosts_overview" in ids


def test_llms_txt_is_served_and_names_only_real_operations(client):
    """The primer is served without auth, and every `METHOD /api/...` it names
    exists — a renamed route must not leave an agent calling a dead path."""
    r = client.get("/llms.txt")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/markdown")
    assert r.text.startswith("# IPMaze")

    norm = lambda p: re.sub(r"\{[^}]*\}", "{}", p)
    ops = {
        (m.upper(), norm(p))
        for p, item in client.get("/openapi.json").json()["paths"].items()
        for m in item
    }
    named = {(m, norm(p)) for m, p in re.findall(r"`(GET|POST|PUT|PATCH|DELETE) (/api/[^`?\s]*)", r.text)}
    assert len(named) > 10
    assert named <= ops, f"llms.txt names unknown operations: {named - ops}"


# ---------------------------------------------------------------------
# The document says what the API answers (#419)
# ---------------------------------------------------------------------

def test_the_guard_reports_a_status_an_operation_does_not_declare(app):
    from tests.contract_guard import undeclared

    seen = {
        ("GET", "/api/version"): {200, 418},
        ("GET", "/api/nowhere"): {404},          # no route: not an operation
    }
    assert undeclared(app, seen) == ["GET /api/version answered 418"]


def test_errors_and_security_are_declared(client):
    doc = client.get("/openapi.json").json()
    assert set(doc["components"]["schemas"]["ApiError"]["required"]) == {"detail", "code", "params"}
    assert set(doc["components"]["securitySchemes"]) == {"cookieSession", "apiToken", "tenantToken"}

    site = doc["paths"]["/api/sites/{site_id}"]["put"]
    assert {"401", "403", "404", "409", "422"} <= set(site["responses"])
    assert site["responses"]["404"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ApiError"
    }
    assert {"oneOf"} == set(site["responses"]["422"]["content"]["application/json"]["schema"])
    assert {"apiToken"} in [set(s) for s in site["security"]]
    assert {"tenantToken"} in [set(s) for s in site["security"]]

    tokens = doc["paths"]["/api/users/me/api-tokens"]["get"]
    assert {"tenantToken"} not in [set(s) for s in tokens["security"]]    # a user route
    assert doc["paths"]["/api/version"]["get"]["security"] == []          # public
    assert "Retry-After" in doc["paths"]["/api/login"]["post"]["responses"]["429"]["headers"]


def test_a_route_keeps_what_it_says_of_its_own_errors(client):
    paths = client.get("/openapi.json").json()["paths"]
    responses = paths["/api/import"]["post"]["responses"]
    for status, code in {
        "408": "import_upload_timeout", "413": "import_too_many_rows",
        "415": "import_not_json", "429": "import_busy",
    }.items():
        assert code in responses[status]["description"]
        assert responses[status]["content"]["application/json"]["schema"] == {"$ref": "#/components/schemas/ApiError"}
    assert "Retry-After" in responses["429"]["headers"]
    assert {"oneOf"} == set(responses["422"]["content"]["application/json"]["schema"])
    # And the others the general text.
    assert paths["/api/login"]["post"]["responses"]["429"]["description"] == "Too many requests."
    assert "415" not in paths["/api/sites"]["post"]["responses"]


def test_an_api_error_body_matches_the_declared_schema(user_client):
    r = user_client.get("/api/sites/00000000-0000-0000-0000-000000000000")
    assert r.status_code == 404
    assert set(r.json()) == {"detail", "code", "params"}


@pytest.mark.parametrize(
    "method, path",
    [
        ("DELETE", "/api/hosts/overview"),
        ("PUT", "/api/sites/overview"),
        ("DELETE", "/api/networks/usage"),
        ("PUT", "/api/appliances/overview"),
        ("DELETE", "/api/wifis/overview"),
        ("PUT", "/api/users/me"),
        ("PATCH", "/api/users/me/passkeys/options"),
        ("PATCH", "/api/users/me/passkeys/proof-options"),
    ],
)
def test_a_method_a_literal_path_lacks_is_405_not_a_bad_id(user_client, method, path):
    """`/api/hosts/overview` is not a host id (#419): the id routes take
    only a UUID, so the wrong method on the literal path is a 405."""
    assert user_client.request(method, path, json={}).status_code == 405


def test_an_id_in_any_spelling_still_reaches_its_route(api):
    site = api._post("/api/sites", {"name": "site-a", "latitude": 45.0, "longitude": 9.0})
    for spelling in (site["id"].upper(), site["id"].replace("-", "")):
        assert api.c.get(f"/api/sites/{spelling}").status_code == 200


def test_a_unix_timestamp_is_documented_and_accepted(user_client):
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    r = user_client.get(f"/api/tenants/{t}/audit", params={"since": 1700000000})
    assert r.status_code == 200, r.text


@pytest.mark.parametrize(
    "number, taken",
    [("-62135596800000.03", False), ("-62135596800000", True), ("253402300799999.03", True), ("253402300800000", False)],
)
def test_a_timestamp_is_refused_where_the_document_says(user_client, number, taken):
    """#592: the last millisecond of the year 9999 has fractions too."""
    t = user_client.post("/api/tenants", json={"name": "team"}).json()["id"]
    r = user_client.get(f"/api/tenants/{t}/audit", params={"until": number})
    assert r.status_code == (200 if taken else 422), r.text
    doc = user_client.get("/openapi.json").json()
    until = next(p for p in doc["paths"]["/api/tenants/{tenant_id}/audit"]["get"]["parameters"] if p["name"] == "until")
    limits = next(s for s in until["schema"]["anyOf"] if s["type"] == "number")
    assert (limits["minimum"] <= float(number) < limits["exclusiveMaximum"]) == taken


@pytest.mark.parametrize("schema, field", [
    ("OverlayMemberCreate", "last_seen"), ("OverlayMemberUpdate", "last_seen"), ("AccountDeletionRequest", "active_until"),
])
def test_a_date_in_a_body_documents_the_unix_time_it_takes(user_client, schema, field):
    """#719: the number was accepted and the schema said a string only."""
    doc = user_client.get("/openapi.json").json()["components"]["schemas"]
    kinds = _kinds(doc[schema]["properties"][field])
    assert {("string", "date-time"), ("number", None), ("null", None)} == kinds
    # what is answered is always a string
    assert _kinds(doc["OverlayMemberRead"]["properties"]["last_seen"]) == {("string", "date-time"), ("null", None)}


def _kinds(schema) -> set:
    if "anyOf" in schema:
        return set().union(*(_kinds(s) for s in schema["anyOf"]))
    return {(schema["type"], schema.get("format"))}


@pytest.mark.parametrize("number, taken", [
    (300, True), (-62135596800000, True), (253402300799999, True), (253402300800000, False), (True, False),
])
def test_a_member_takes_a_last_seen_in_unix_time(api, number, taken):
    o = api._post("/api/overlays", {"name": "mesh", "provider": "x"})
    r = api.c.post(f"/api/overlays/{o['id']}/members", json={"name": "phone", "kind": "unknown", "last_seen": number})
    assert r.status_code == (201 if taken else 422), r.text
    if number == 300:
        assert r.json()["last_seen"].startswith("1970-01-01T00:05:00")


def test_the_routers_own_errors_carry_a_code(user_client):
    """No route, wrong method, a body that isn't JSON, too big a body: the
    same {detail, code, params} as every other error (#419)."""
    r = user_client.get("/api/sites/not-a-uuid")
    assert r.status_code == 404 and r.json() == {"detail": "Not Found", "code": "path_not_found", "params": {}}

    r = user_client.request("PATCH", "/api/hosts/overview")
    assert r.status_code == 405 and r.json()["code"] == "method_not_allowed"
    assert r.headers["allow"] == "GET"

    r = user_client.post("/api/sites", content=b"{not json", headers={"Content-Type": "application/json"})
    assert r.status_code in (400, 422)
    assert set(r.json()) >= {"detail"}
    if r.status_code == 400:
        assert r.json()["code"] == "request_body_unreadable"

    r = user_client.post("/api/sites", content=b"x" * (3 * 1024 * 1024), headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["code"] == "request_body_too_large"


def test_a_405_lists_every_method_of_the_path(api):
    site = api._post("/api/sites", {"name": "site-a", "latitude": 45.0, "longitude": 9.0})
    r = api.c.request("PATCH", f"/api/sites/{site['id']}")
    assert r.status_code == 405
    assert r.headers["allow"] == "DELETE, GET, PUT"


def test_an_offset_past_any_page_is_refused_not_a_500(user_client):
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    r = user_client.get(f"/api/tenants/{t}/audit", params={"offset": 2**63})
    assert r.status_code == 422

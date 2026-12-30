"""The request examples and the create links of `/openapi.json` (#421)."""

from __future__ import annotations

import json
import pathlib

import pytest

import openapi_examples
from openapi_examples import EXAMPLES, REPORTS

DEMO = json.loads(
    (pathlib.Path(__file__).resolve().parents[2] / "docs" / "demo-workspace.json").read_text()
)


def _is_id(key: str) -> bool:
    return key.endswith(("_id", "_ids"))


@pytest.mark.parametrize("name", sorted(EXAMPLES))
def test_an_example_is_a_demo_record(name):
    """Every value that isn't an id is the demo row's own: the examples
    stay the demo's invented data, coherent as the demo is."""
    table, key, body = EXAMPLES[name]
    table, _, inside = table.partition(".")
    rows = [x for r in DEMO[table] for x in r[inside]] if inside else DEMO[table]
    rows = [r for r in rows if all(r.get(k) == v for k, v in key.items())]
    assert len(rows) == 1, f"{name}: no single demo row {key} in {table}"
    differ = {k: (v, rows[0].get(k)) for k, v in body.items() if not _is_id(k) and rows[0].get(k) != v}
    assert differ == {}


@pytest.mark.parametrize("name", sorted({**EXAMPLES, **REPORTS}))
def test_an_example_is_a_valid_request(app, name):
    """Every field is one the schema has, and the example passes the
    request model's own validators (the 422 rules a schema can't say)."""
    from fastapi.routing import APIRoute

    schema = app.openapi()["components"]["schemas"][name]
    body = REPORTS[name] if name in REPORTS else EXAMPLES[name][2]
    assert set(body) <= set(schema["properties"]), set(body) - set(schema["properties"])
    model = next(
        r.body_field.field_info.annotation for r in app.routes
        if isinstance(r, APIRoute) and r.body_field is not None
        and getattr(r.body_field.field_info.annotation, "__name__", "") == name
    )
    model.model_validate(body)


def test_the_scan_example_is_of_a_demo_network(app):
    media = app.openapi()["paths"]["/api/sites/{site_id}/agent/scan"]["post"]["requestBody"]["content"]
    report = media["application/json"]["examples"]["report"]["value"]
    assert report["subnet"] in {n["subnet"] for n in DEMO["networks"] if n["site_ref"] == DEMO["sites"][0]["_ref"]}


def test_every_resource_create_has_an_example(app):
    doc = app.openapi()
    missing = []
    for path, item in doc["paths"].items():
        op = item.get("post", {})
        if "201" not in op.get("responses", {}) or not path.startswith(("/api/sites", "/api/networks", "/api/hosts",
                                                                          "/api/interfaces", "/api/wifis", "/api/labels",
                                                                          "/api/clusters", "/api/vips", "/api/reservations",
                                                                          "/api/site-vpns", "/api/appliances", "/api/bonds",
                                                                          "/api/overlays", "/api/public-addresses", "/api/pages")):
            continue
        if path.endswith(("/link", "/bridge")):
            continue  # a cable or a bridge: two ids, nothing of the demo to show
        media = op["requestBody"]["content"]["application/json"]
        if "examples" not in media:
            missing.append(path)
    assert missing == []


def test_placeholder_ids_are_said_to_be_placeholders(app):
    media = app.openapi()["paths"]["/api/networks"]["post"]["requestBody"]["content"]["application/json"]
    demo = media["examples"]["demo"]
    assert demo["value"]["site_id"] == openapi_examples.placeholder_id("site")
    assert "placeholders" in demo["description"]
    site = app.openapi()["paths"]["/api/sites"]["post"]["requestBody"]["content"]["application/json"]
    assert "placeholders" not in site["examples"]["demo"]["description"]


def test_a_create_links_to_what_works_on_its_record(app):
    doc = app.openapi()
    links = doc["paths"]["/api/overlays/{overlay_id}/members"]["post"]["responses"]["201"]["links"]
    assert links["update_member"]["parameters"] == {
        "overlay_id": "$request.path.overlay_id", "member_id": "$response.body#/id",
    }
    site_links = doc["paths"]["/api/sites"]["post"]["responses"]["201"]["links"]
    assert {"read_site", "update_site", "delete_site", "list_speedtests"} <= set(site_links)
    # Every link names a real operation, and passes every path parameter it needs.
    operations = {
        op["operationId"]: path for path, item in doc["paths"].items() for op in item.values()
    }
    for path, item in doc["paths"].items():
        for link in item.get("post", {}).get("responses", {}).get("201", {}).get("links", {}).values():
            target = operations[link["operationId"]]
            needed = {p[1:-1] for p in target.split("/") if p.startswith("{")}
            assert set(link["parameters"]) == needed, (path, link)

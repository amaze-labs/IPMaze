"""What clients, tool generators and agents read first (#338): the OpenAPI
schema, whose operationIds are the route functions' names, and /llms.txt."""

import collections
import re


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

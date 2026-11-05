"""The schema is what clients and tool generators are built from (#338):
operationIds are the route functions' names, so they must stay unique."""

import collections


def test_operation_ids_are_unique_function_names(client):
    doc = client.get("/openapi.json").json()
    ids = [op["operationId"] for item in doc["paths"].values() for op in item.values()]
    dups = [i for i, n in collections.Counter(ids).items() if n > 1]
    assert not dups, f"two routes share a function name: {dups}"
    generated = ("_get", "_post", "_put", "_patch", "_delete")
    assert not [i for i in ids if i.endswith(generated)], "FastAPI's generated ids are back"
    assert "read_hosts_overview" in ids

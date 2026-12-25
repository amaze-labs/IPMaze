"""How many errors one request can make the validation build.

pydantic makes an object per wrong item, before any handler of ours runs. A
maximum bounds them for a list; for a set or a dict it does not.
"""
from math import inf
from typing import Annotated, Dict, List, Optional, Set, Union
from uuid import UUID

import pytest
from annotated_types import MaxLen
from fastapi.routing import APIRoute
from pydantic import AfterValidator, BaseModel, FailFast, TypeAdapter
from sqlmodel import Session

import main
from dependencies import engine
from models import LIST_MAX, Network

# The most a body can cause. A front panel's save comes closest: its lists
# hold one row per port.
ERRORS_MAX = 10_000


def _children(schema):
    """The schemas right inside a core schema, whatever its kind."""
    for key, value in schema.items():
        if key in ("metadata", "serialization", "function"):
            continue
        for item in value if isinstance(value, list) else [value]:
            item = item[0] if isinstance(item, tuple) else item
            if isinstance(item, dict) and "type" in item:
                yield item


def most_errors(schema, defs=None, inside=()) -> float:
    """The most errors a value can cause, `inf` when it depends on its size.

    On the compiled schema, not on the annotation: that is where a maximum
    written after a validator turns out not to be the list's."""
    defs = {} if defs is None else defs
    kind = schema["type"]
    if kind == "definitions":
        defs.update({d["ref"]: d for d in schema["definitions"]})
        return most_errors(schema["schema"], defs, inside)
    if kind == "definition-ref":
        ref = schema["schema_ref"]
        return inf if ref in inside else most_errors(defs[ref], defs, (*inside, ref))
    if kind in ("set", "frozenset", "dict", "generator", "tuple"):
        return inf
    if kind == "list":
        if schema.get("max_length") is None:
            return inf
        item = most_errors(schema["items_schema"], defs, inside) if "items_schema" in schema else 1
        return item if schema.get("fail_fast") else item * schema["max_length"]
    if kind == "model-fields":
        return sum(most_errors(f["schema"], defs, inside) for f in schema["fields"].values())
    return max(1, sum(most_errors(child, defs, inside) for child in _children(schema)))


def _parameters():
    def flat(dependant):
        yield from (*dependant.body_params, *dependant.query_params)
        for inner in dependant.dependencies:
            yield from flat(inner)

    for route in main.app.routes:
        if isinstance(route, APIRoute):
            for field in flat(route.dependant):
                yield f"{'/'.join(sorted(route.methods))} {route.path} {field.name}", field.field_info


def _schema(annotation):
    return TypeAdapter(annotation).core_schema


def test_no_request_can_cause_errors_without_end():
    found = {
        name: most_errors(_schema(Annotated[info.annotation, info])) for name, info in _parameters()
    }
    assert any(name.startswith("POST /api/hosts ") for name in found)
    over = {name: most for name, most in found.items() if most > ERRORS_MAX}
    assert not over, f"a list without a max_length, or a set / dict: {over}"


class _Row(BaseModel):
    a: int
    b: int


class _Tree(BaseModel):
    children: Annotated[List["_Tree"], MaxLen(2)] = []


@pytest.mark.parametrize("annotation, most", [
    (List[int], inf),
    (Annotated[List[int], FailFast()], inf),
    (Annotated[List[int], AfterValidator(list), MaxLen(5)], inf),
    (Annotated[Set[int], MaxLen(5)], inf),
    (Annotated[Dict[str, int], MaxLen(5)], inf),
    (_Tree, inf),
    (Optional[List[_Row]], inf),
    (Annotated[List[int], MaxLen(5), AfterValidator(list)], 5),
    (Optional[Annotated[List[_Row], MaxLen(5)]], 10),
    (Annotated[List[_Row], MaxLen(5), FailFast()], 2),
    (Annotated[List[Annotated[List[int], MaxLen(5)]], MaxLen(5)], 25),
    (Union[int, _Row], 3),
])
def test_the_count_itself(annotation, most):
    assert most_errors(_schema(annotation)) == most


# No row has it. Fixed: it is in the tests' names (tests/conftest.py).
NOBODY = "00000000-0000-4000-8000-000000000000"


@pytest.mark.parametrize("method, path, body, name, item", [
    ("POST", "/api/hosts", {"hostname": "a"}, "label_ids", NOBODY),
    ("POST", "/api/hosts", {"hostname": "a"}, "parent_host_ids", NOBODY),
    ("POST", "/api/wifis", {"ssid": "a"}, "network_ids", NOBODY),
    ("POST", "/api/networks", {"subnet": "10.20.0.0/24"}, "dhcp_dns", "10.20.0.53"),
    ("POST", "/api/clusters", {"name": "a"}, "host_ids", NOBODY),
    ("PUT", f"/api/overlays/{NOBODY}/sites/{NOBODY}", {}, "entries", {"subnet": "10.20.0.0/24"}),
])
def test_a_list_too_long_or_wrong_is_one_error(user_client, method, path, body, name, item):
    def errors(items):
        r = user_client.request(method, path, json={**body, name: items})
        assert r.status_code == 422, r.text[:300]
        return [(e["type"], e["loc"]) for e in r.json()["detail"]]

    assert errors([item] * (LIST_MAX + 1)) == [("too_long", ["body", name])]
    for count in (2, LIST_MAX + 1):
        ((_, loc),) = errors([1] * count)
        assert loc == ["body", name, 0]


def test_a_longer_list_already_stored_is_still_read_and_restored(user_client):
    """The maximum is for what a request writes, not for what is there."""
    site = user_client.post("/api/sites", json={"name": "site-a"}).json()
    made = user_client.post("/api/networks", json={"subnet": "10.20.0.0/24", "site_id": site["id"]}).json()
    with Session(engine) as session:
        network = session.get(Network, UUID(made["id"]))
        network.dhcp_dns = ["10.20.0.53"] * (LIST_MAX + 1)
        session.add(network)
        session.commit()

    r = user_client.get(f"/api/networks/{made['id']}")
    assert r.status_code == 200 and len(r.json()["dhcp_dns"]) == LIST_MAX + 1
    r = user_client.post("/api/import", json=user_client.get("/api/export").json())
    assert r.status_code == 200, r.text[:300]

"""In-line devices (#749) in an export and an import."""

import copy

import pytest

from tests.test_in_line import _at, _ports, cables, device, site  # noqa: F401


def _paths(api) -> dict:
    """Every path by the names of its ends, from the first one."""
    found = {}
    for d in api.c.get("/api/in-line-devices/overview").json():
        for p in d["passes"]:
            a, b = ((e or {}).get("hostname") or (e or {}).get("appliance_name") for e in (p["a"], p["b"]))
            path = [(s["name"], s["position"]) for s in p["path"]]
            # Two hosts are in the order of their ids, new at every import.
            found.update({(a, b): path} if (a or "") <= (b or "") else {(b, a): path[::-1]})
    return found


@pytest.fixture
def doc(api, site, device, cables):  # noqa: F811
    panel = device(positions=24, name="panel", description="In the rack")
    socket = device("wall_socket", "socket", positions=8)
    injector = device("poe_injector", "injector", poe_standard="at")
    modem = device("modem", "modem")
    for n, which in enumerate(("ports", "host", "hosts"), start=1):
        path = [_at(panel, n), _at(socket, n)] + ([_at(injector)] if which == "host" else [])
        assert cables[which].connect(path).status_code == 201
    rt = api.appliance(site, "gw-home", "router")
    port = _ports(api, rt)[1]
    r = api.c.put(f"/api/appliances/{rt['id']}/ports/{port}/uplink", json={
        "kind": "dsl", "make_wan": True, "path": [_at(panel, 9), _at(modem)],
    })
    assert r.status_code == 200, r.text
    return api.c.get("/api/export").json()


def test_every_path_comes_back(api, doc):
    before = _paths(api)
    assert before[("nas-01", "pc-01")] == [("panel", 3), ("socket", 3)]
    assert len(before) == 4
    for _ in range(4):  # the ids of two hosts fall either way round
        r = api.c.post("/api/import", json=doc)
        assert r.status_code == 200, r.text
        assert r.json()["warnings"] == []
        assert _paths(api) == before
    again = api.c.get("/api/export").json()
    assert [d["name"] for d in again["in_line_devices"]] == [d["name"] for d in doc["in_line_devices"]]
    assert next(d for d in again["in_line_devices"] if d["name"] == "panel")["description"] == "In the rack"


def test_a_document_from_before_has_none(api, doc):
    del doc["in_line_devices"]
    for rows in (doc["appliance_links"], doc["host_links"], doc["uplinks"]):
        for row in rows:
            del row["path"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert api.c.get("/api/in-line-devices").json() == []


def _cable(doc):
    return doc["appliance_links"][0]


def _ref(doc, name):
    return next(d["_ref"] for d in doc["in_line_devices"] if d["name"] == name)


@pytest.mark.parametrize("change,said", [
    (lambda d: _cable(d)["path"][0].update(device_ref="il_99"), "il_99"),
    (lambda d: _cable(d)["path"][0].update(position=25), "panel"),
    (lambda d: _cable(d)["path"][0].update(position=0), "panel"),
    (lambda d: _cable(d)["path"][0].update(position=-10**30), "panel"),
    (lambda d: _cable(d)["path"][0].update(position=None), "panel"),
    (lambda d: _cable(d)["path"][0].update(position=9), "panel"),
    (lambda d: _cable(d)["path"].append({"device_ref": _ref(d, "panel"), "position": 20}), "panel"),
    (lambda d: _cable(d)["path"].append({"device_ref": _ref(d, "modem")}), "modem"),
    (lambda d: d["uplinks"][0]["path"].append({"device_ref": _ref(d, "injector")}), "injector"),
    (lambda d: d["in_line_devices"][0].update(site_ref="s_99"), "s_99"),
    (lambda d: d["in_line_devices"][0].update(positions=0), "panel"),
])
def test_what_an_import_refuses(api, doc, change, said):
    before = _paths(api)
    broken = copy.deepcopy(doc)
    change(broken)
    r = api.c.post("/api/import", json=broken)
    assert r.status_code == 422 and said in r.text, r.text
    assert _paths(api) == before

"""Regression tests for #750: ID lists must use a single bind parameter.

PostgreSQL rejects statements with more than 65,535 bind parameters and SQLite
rejects more than 32,766. Passing workspace-sized id lists to `.in_(...)` hits
those limits on large workspaces. `ids_in()` sends one array parameter on
PostgreSQL and one JSON parameter (`json_each`) on SQLite.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from uuid import uuid4

from sqlalchemy import event, select
from sqlalchemy.dialects import postgresql, sqlite

from db_types import ids_in
from dependencies import engine
from models import Host


class _FakeSession:
    def __init__(self, dialect_name: str):
        self._dialect_name = dialect_name

    def get_bind(self):
        return SimpleNamespace(dialect=SimpleNamespace(name=self._dialect_name))


def _max_params_for(client, path: str) -> tuple[int, int]:
    """Run GET `path` and return (max bind params in one statement, status)."""
    counts: list[int] = []

    def _before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if isinstance(parameters, (tuple, list)):
            counts.append(len(parameters))
        elif isinstance(parameters, dict):
            counts.append(len(parameters))
        else:
            counts.append(0)

    event.listen(engine, "before_cursor_execute", _before_cursor_execute)
    try:
        resp = client.get(path)
    finally:
        event.remove(engine, "before_cursor_execute", _before_cursor_execute)
    assert resp.status_code == 200, f"{path}: {resp.status_code} {resp.text}"
    return (max(counts, default=0), len(counts))


def _seed_hosts_and_interfaces(api, site_id: str, net_id: str, count: int, start: int):
    hosts = []
    for i in range(start, start + count):
        h = api.host(hostname=f"host-{i}")
        hosts.append(h)
        api.interface(h["id"], f"eth0", network_id=net_id, ip=f"10.0.{i // 100}.{(i * 2 + 1) % 250 + 1}", addressing="static")
        api.interface(h["id"], f"eth1", network_id=net_id, ip=f"10.0.{i // 100}.{(i * 2 + 2) % 250 + 1}", addressing="static")
        api.appliance(site_id, name=f"sw-{i}", kind="switch", ports=4)
    return hosts


def test_ids_in_compiles_single_param_on_postgres_and_sqlite():
    ids = [uuid4(), uuid4(), uuid4()]
    dup_ids = [ids[0], ids[1], ids[0], ids[2]]

    pg_expr = ids_in(_FakeSession("postgresql"), Host.id, dup_ids)
    pg_compiled = select(Host.id).where(pg_expr).compile(dialect=postgresql.dialect())
    assert len(pg_compiled.params) == 1
    (pg_param,) = pg_compiled.params.values()
    assert pg_param == ids
    assert "ANY (" in str(pg_compiled) or "ANY(" in str(pg_compiled)

    sq_expr = ids_in(_FakeSession("sqlite"), Host.id, dup_ids)
    sq_compiled = select(Host.id).where(sq_expr).compile(dialect=sqlite.dialect())
    assert len(sq_compiled.params) == 1
    (sq_param,) = sq_compiled.params.values()
    assert json.loads(sq_param) == [i.hex for i in ids]
    assert "json_each" in str(sq_compiled)

    empty_expr = ids_in(_FakeSession("sqlite"), Host.id, [])
    empty_compiled = select(Host.id).where(empty_expr).compile(dialect=sqlite.dialect())
    assert len(empty_compiled.params) == 0


def test_bind_params_do_not_grow_with_workspace_size(api, user_client):
    site = api.site("HQ")
    net = api.network(site["id"], "10.0.0.0/16")

    # Small workspace: 3 hosts, 6 interfaces, 3 switches.
    _seed_hosts_and_interfaces(api, site["id"], net["id"], count=3, start=0)
    endpoints = [
        "/api/hosts/overview",
        "/api/hosts",
        "/api/interfaces",
        "/api/appliances/overview",
        "/api/export",
    ]
    small = {path: _max_params_for(user_client, path)[0] for path in endpoints}

    # Double the workspace: 6 hosts, 12 interfaces, 6 switches.
    _seed_hosts_and_interfaces(api, site["id"], net["id"], count=3, start=3)
    big = {path: _max_params_for(user_client, path)[0] for path in endpoints}

    for path in endpoints:
        assert big[path] == small[path], (
            f"{path} bind parameter count grew with workspace size: {small[path]} -> {big[path]}"
        )


def test_hosts_overview_preserves_labels_and_interfaces(api, user_client):
    site = api.site("HQ")
    net = api.network(site["id"], "10.0.0.0/24")
    lbl = api._post("/api/labels", {"name": "prod"})
    h = api.host(hostname="alpha", label_ids=[lbl["id"]])
    api.interface(h["id"], "eth0", network_id=net["id"], ip="10.0.0.10", addressing="static")
    api.interface(h["id"], "eth1", network_id=net["id"], ip="10.0.0.11", addressing="static")

    r = user_client.get("/api/hosts/overview")
    assert r.status_code == 200
    rows = r.json()
    assert len(rows) == 1
    assert rows[0]["hostname"] == "alpha"
    assert [l["name"] for l in rows[0]["labels"]] == ["prod"]
    assert sorted(i["name"] for i in rows[0]["interfaces"]) == ["eth0", "eth1"]

    r_hosts = user_client.get("/api/hosts")
    assert r_hosts.status_code == 200
    assert r_hosts.json()[0]["label_ids"] == [lbl["id"]]

    r_ifaces = user_client.get("/api/interfaces")
    assert r_ifaces.status_code == 200
    assert sorted(i["name"] for i in r_ifaces.json()) == ["eth0", "eth1"]

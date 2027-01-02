"""Regression tests for #750: ID lists must use a single bind parameter.

PostgreSQL rejects statements with more than 65,535 bind parameters and SQLite
rejects more than 32,766. Passing workspace-sized id lists to `.in_(...)` hits
those limits on large workspaces. `ids_in()` sends one array parameter on
PostgreSQL and one JSON parameter (`json_each`) on SQLite.
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import event, select
from sqlalchemy.dialects import postgresql, sqlite

from db_types import ids_in
from dependencies import engine
from models import Host
from tests.test_authorization_matrix import DEMO, _ids_for
from tests.test_site_routes import _routes
from tests.test_token_workspaces import _in, _tenant

BACKEND = Path(__file__).resolve().parents[1]

# Every list that still goes through `.in_()`, one parameter per value, as
# (file, function, what is between the brackets), and why it stays short
# however big the workspace is. What a request names is at most `LIST_MAX`.
SHORT = {
    ("account_deletion.py", "_hold", "held"): "the workspaces one person owns",
    ("account_deletion.py", "name_owners", "tenant_ids"): "the same",
    ("account_deletion.py", "workspaces_of", "mine"): "the workspaces one person is in",
    ("account_email.py", "accounts_with_email", "_spellings(key)"): "the spellings of one email",
    ("account_schedule.py", "closing_workspaces", "tenant_ids"): "the workspaces one person is in",
    ("site_choice.py", "held_limit_of", "limit.site_ids"): "the sites one access is kept to",
    ("site_choice.py", "hold_choice", "wanted"): "the sites a request names",
    ("site_choice.py", "limits_of", "kept"): "the people, or the tokens, of one workspace",
    ("site_choice.py", "named", "limit.site_ids"): "the sites one access is kept to",
    ("site_choice.py", "names_of", "limit.site_ids"): "the same",
    ("token_addresses.py", "_matches", "ips"): "the addresses kept of one token",
    ("token_addresses.py", "own", "ips"): "the same",
    ("token_addresses.py", "record_use", "_surplus(session, column == tok.id)"): "a subquery",
    ("token_workspaces.py", "hold_choice", "wanted"): "the workspaces a request names",
    ("token_workspaces.py", "kept_to", "kept"): "one person's tokens",
    ("token_workspaces.py", "memberships", "wanted"): "the workspaces a request names",
    ("token_workspaces.py", "named_workspaces", "kept.tenant_ids"): "the workspaces one token is kept to",
    ("routers/_appliance_addresses.py", "hold_networks", "further | {management_id} - {None}"): "one appliance's networks",
    ("routers/_appliance_placement.py", "hold_nodes", "wanted"): "the nodes of one appliance",
    ("routers/_appliance_placement.py", "nodes_of_bridges", "ids"): "the bridges a request names",
    ("routers/_appliance_placement.py", "refuse_connected", "ports"): "a subquery",
    ("routers/_around_site.py", "appliances_around", "('router', 'vnet')"): "two kinds",
    ("routers/_around_site.py", "hosts_around", "lines"): "a subquery",
    ("routers/_around_site.py", "hosts_around", "placed"): "a subquery",
    ("routers/_around_site.py", "hosts_around", "ports"): "a subquery",
    ("routers/_cloud.py", "check_stored_site", "CLOUD_APPLIANCE_KINDS | WAY_OUT_KINDS"): "a closed set",
    ("routers/_cloud.py", "check_stored_site", "elsewhere"): "what is refused right after: at another site",
    ("routers/_cloud.py", "refuse_cloud_in_use", "CLOUD_APPLIANCE_KINDS"): "a closed set",
    ("routers/_ha.py", "drop_stale_bridges", "host_ids"): "the one host that changed",
    ("routers/_host_site.py", "hosts_maybe_at", "lines"): "a subquery",
    ("routers/_iface_wifi.py", "wifi_users_pinned", "wifi_ids"): "the Wi-Fis taken off one access point",
    ("routers/_public_address_rows.py", "_recorded_around", "select(AppliancePort.id).where(ids_in(session, AppliancePort.appliance_id, around.appliance_ids))"): "a subquery",
    ("routers/_public_address_rows.py", "_recorded_around", "select(Interface.id).where(ids_in(session, Interface.host_id, around.host_ids))"): "a subquery",
    ("routers/_public_addresses.py", "come_in_at", "lines"): "a subquery",
    ("routers/_public_addresses.py", "come_in_at", "own_lines"): "a subquery",
    ("routers/_router_pair.py", "hold_vip_routers", "ids"): "the routers a request names",
    ("routers/_router_pair.py", "refuse_leaving_vips", "set(network_ids)"): "one appliance's networks",
    ("routers/_topology_rows.py", "around_network", "select(ApplianceAddress.appliance_id).where(ApplianceAddress.network_id == network_id)"): "a subquery",
    ("routers/_wireless_uplink.py", "_uplink_cabled", "port"): "a subquery",
    ("routers/appliance_overview.py", "read_appliances_overview", "here"): "a subquery",
    ("routers/appliance_overview.py", "read_appliances_overview", "joined"): "a subquery",
    ("routers/appliances.py", "_serialize_appliances", "ours"): "a subquery",
    ("routers/appliances.py", "create_link", "owners"): "the two ends of a cable",
    ("routers/bonds.py", "backfill_bond_devices", "with_device"): "a subquery",
    ("routers/bonds.py", "connect_bonds", "[b.appliance_id for b in (bond, peer) if b.appliance_id is not None]"): "two bonds",
    ("routers/bonds.py", "connect_bonds", "[b.host_id for b in (bond, peer) if b.host_id is not None]"): "two bonds",
    ("routers/bonds.py", "connect_bonds", "[bond_id, peer_id]"): "two bonds",
    ("routers/clusters.py", "_sync_host_membership", "target_set"): "the members a request names",
    ("routers/clusters.py", "_sync_vip_membership", "target_set"): "the same",
    ("routers/host_links.py", "attach_bridge", "held"): "the hosts of two interfaces",
    ("routers/host_links.py", "create_host_link", "[iface.id, peer.id]"): "the two ends of a cable",
    ("routers/search.py", "_hosts_at", "clusters"): "a subquery",
    ("routers/search.py", "_hosts_at", "select(maybe.c[0])"): "a subquery",
    ("routers/search.py", "_hosts_at", "some"): "a subquery",
    ("routers/search.py", "_told", "select(Network.id)"): "a subquery",
    ("routers/search.py", "_appliance_ways", "self.appliance_kinds"): "a closed set",
    ("routers/search.py", "reasons", "self.in_line_kinds"): "a closed set",
    ("routers/search.py", "reasons", "around"): "the subnets one address can be in, 33 or 129",
    ("routers/search.py", "site", "prefixes(self.address)"): "the same",
    ("routers/search_choices.py", "_elsewhere", "mesh"): "a subquery",
    ("routers/search_choices.py", "_elsewhere", "public"): "a subquery",
    ("routers/search_choices.py", "_here", "self._elsewhere(site_id)"): "a subquery",
    ("routers/search_choices.py", "_plug", "family"): "a closed set",
    ("routers/search_choices.py", "address_holder", "CLOUD_ADDRESS_KINDS"): "a closed set",
    ("routers/search_choices.py", "address_holder", "select(own.host_id).join(Uplink, Uplink.interface_id == own.id)"): "a subquery",
    ("routers/search_choices.py", "bond", "two_plugs"): "a subquery",
    ("routers/search_choices.py", "bridge", "attached"): "a subquery",
    ("routers/search_choices.py", "bridge", "nodes"): "a subquery",
    ("routers/search_choices.py", "bridge", "taken"): "an interface and its bridge",
    ("routers/search_choices.py", "interface", "ends"): "a subquery",
    ("routers/search_choices.py", "members", "types"): "a closed set",
    ("routers/search_choices.py", "mesh_peer", "CLOUD_APPLIANCE_KINDS"): "a closed set",
    ("routers/appliances.py", "read_appliances", "further"): "a subquery",
    ("routers/appliances.py", "read_appliances", "kind"): "a closed set",
    ("routers/appliances.py", "read_appliances", "on_air"): "a subquery",
    ("routers/appliances.py", "read_appliances", "seen"): "a subquery",
    ("routers/appliances.py", "read_links", "own"): "a subquery",
    ("routers/host_links.py", "read_host_links", "own"): "a subquery",
    ("routers/host_overview.py", "read_hosts_overview", "seen"): "a subquery",
    ("routers/host_links.py", "read_interface_bridges", "own"): "a subquery",
    ("routers/users.py", "login", "[typed, trimmed]"): "two spellings of one username",
}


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


def _twice(demo: dict[str, Any]) -> dict[str, Any]:
    """The demo and a second copy of all it has, the labels shared: a label's
    hosts are twice as many too."""
    def copy(value: Any, key: str = "") -> Any:
        if isinstance(value, dict):
            return {k: copy(v, k) for k, v in value.items()}
        if isinstance(value, list):
            return [copy(v, key) for v in value]
        renamed = key in {"name", "hostname", "ssid", "title"} or (key.endswith(("_ref", "_refs")) and key != "label_refs")
        return f"{value}-b" if renamed and isinstance(value, str) else value

    return {
        k: v + [copy(row) for row in v] if isinstance(v, list) and k != "labels" else v for k, v in demo.items()
    }


def _parameters_by_statement(app, client, tenant: str, label: str) -> dict[tuple[str, str], int]:
    """(path, statement) -> its parameters, for every GET on a workspace's records."""
    found: dict[tuple[str, str], int] = {}
    for method, path, scoped in _routes(app):
        if method != "GET" or not scoped:
            continue

        def listen(conn, cursor, statement, parameters, context, executemany):
            # A list is written out in the statement: the same text, however long.
            key = path, re.sub(r"\(\?(, \?)*\)", "(?)", statement)
            found[key] = max(found.get(key, 0), len(parameters))

        names = tuple(re.findall(r"\{(\w+)\}", path))
        url = path.format(**_ids_for(names, None, UUID(tenant))) if names else path
        params = {"label": label} if path.startswith("/api/inventory/") else None
        if path == "/api/search/choices":
            params = {"purpose": "record"}  # the others: tests/test_search_choices.py
        event.listen(engine, "before_cursor_execute", listen)
        try:
            r = client.get(url, params=params, headers=_in(tenant))
        finally:
            event.remove(engine, "before_cursor_execute", listen)
        assert r.status_code == 200, f"{path}: {r.text}"
    return found


def test_no_read_sends_more_parameters_for_twice_the_records(app, user_client):
    """Every read there is, on the demo: it has an example of everything."""
    tenant = _tenant(user_client, "Acme Labs")
    demo = json.loads(DEMO.read_text())
    label = demo["labels"][0]["name"]
    sent = []
    for doc in (demo, _twice(demo)):
        r = user_client.post("/api/import", json=doc, headers=_in(tenant))
        assert r.status_code == 200, r.text
        sent.append(_parameters_by_statement(app, user_client, tenant, label))
    once, twice = sent
    assert len({path for path, _ in once}) > 40
    grown = [(path, once[path, sql], n, sql) for (path, sql), n in twice.items() if n > once.get((path, sql), n)]
    assert grown == [], "a list that grows with the workspace goes through `ids_in`"


def _in_lists() -> set[tuple[str, str, str]]:
    """(file, function, what is between the brackets) of every `.in_()` / `.not_in()`."""
    found = set()

    def look(node: ast.AST, name: str, function: str) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            function = node.name
        if isinstance(node, ast.Call) and getattr(node.func, "attr", None) in {"in_", "not_in", "notin_"}:
            found.add((name, function, ast.unparse(node.args[0])))
        for child in ast.iter_child_nodes(node):
            look(child, name, function)

    for path in sorted(BACKEND.rglob("*.py")):
        name = path.relative_to(BACKEND).as_posix()
        if name.split("/")[0] not in {"tests", "alembic", ".venv"}:
            look(ast.parse(path.read_text(encoding="utf-8")), name, "")
    return found


def test_every_list_sent_one_by_one_is_known_to_stay_short():
    """A new `.in_()`: `ids_in` when its list grows with the workspace, a line
    in SHORT with the reason when it doesn't."""
    found = {(f, function, arg) for f, function, arg in _in_lists() if "json_each" not in arg}
    assert found - SHORT.keys() == set(), "`ids_in`, or a line in SHORT with the reason"
    assert SHORT.keys() - found == set(), "a line in SHORT whose list is gone"

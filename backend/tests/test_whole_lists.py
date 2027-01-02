"""A whole list reads plain rows, not an object for each (#753), and answers
byte for byte what it answers with the objects: the same rows in the same
order, the same things hidden. Here `select_rows` is put back to `select` to
get the other answer. Nothing is timed."""

from __future__ import annotations

import json
from uuid import UUID

import pytest
from fastapi.encoders import jsonable_encoder
from sqlalchemy import event, inspect
from sqlalchemy.dialects import postgresql, sqlite
from sqlmodel import Session, select

import models as m
from db_types import select_rows
from dependencies import engine
from routers import _around, appliance_overview, appliances, host_overview, hosts, interfaces
from routers.appliance_overview import read_appliances_overview
from routers.appliances import read_appliances
from routers.host_overview import read_hosts_overview
from routers.hosts import read_hosts
from routers.interfaces import read_interfaces
from routers.site_overview import read_sites_overview
from site_reach import KINDS
from tests.test_access_end_date import _workspace
from tests.test_demo_workspace import DEMO
from tests.test_read_one_record import Full
from tests.test_site_members import _in, _limit
from tests.test_site_reach_same import connection, long_lists  # noqa: F401 (fixtures)
from tests.test_site_tokens import _make
from tests.test_token_limits import without

LISTS = (
    "/api/hosts", "/api/interfaces", "/api/appliances",
    "/api/hosts/overview", "/api/appliances/overview", "/api/sites/overview",
)
READERS = (_around, appliance_overview, appliances, host_overview, hosts, interfaces)
# What the overviews keep by id (`ById`).
BY_ID = {
    "/api/hosts/overview": {m.Host, m.Network, m.Cluster, m.Wifi, m.NetworkAppliance},
    "/api/appliances/overview": {m.NetworkAppliance, m.AppliancePort, m.Network, m.Site},
    "/api/sites/overview": {
        m.Site, m.Network, m.Host, m.NetworkAppliance, m.Overlay, m.OverlayMember, m.OverlayRoute, m.Cluster,
    },
}
# Hidden from the limited token; each shows in one of the lists or more.
HIDDEN = ("hosts.description", "interfaces.ip", "interfaces.mac", "appliances.model")


@pytest.fixture
def with_objects(monkeypatch):
    """The same call with an object for each row, as `select(model)` gives."""
    def of(call, *args):
        with monkeypatch.context() as patch:
            for module in READERS:
                patch.setattr(module, "select_rows", select)
            return call(*args)

    return of


@pytest.fixture
def held(monkeypatch):
    """What the read keeps by id: (model, its rows)."""
    made: list[tuple[type, dict]] = []
    init = _around.ById.__init__

    def one(self, session, ctx, model, *where, whole):
        made.append((model, self))
        init(self, session, ctx, model, *where, whole=whole)

    monkeypatch.setattr(_around.ById, "__init__", one)
    return made


@pytest.fixture
def loaded():
    """The kinds of the objects a session makes from rows."""
    kinds: list[type] = []

    def one(_, row):
        kinds.append(type(row))

    event.listen(Session, "loaded_as_persistent", one)
    yield kinds
    event.remove(Session, "loaded_as_persistent", one)


@pytest.mark.parametrize("model", KINDS, ids=lambda model: model.__name__)
@pytest.mark.parametrize("dialect", (sqlite, postgresql), ids=("sqlite", "postgresql"))
def test_the_statement_is_the_same(model, dialect):
    """So the plan is, and the order of a list that asks for none."""
    rows, objects = (str(s.compile(dialect=dialect.dialect())) for s in (select_rows(model), select(model)))
    assert rows == objects


@pytest.mark.parametrize("seed", range(20))
def test_odd_workspaces(connection, seed, with_objects):  # noqa: F811
    """With every odd case that can be stored, an access kept to some sites
    or not."""
    odd = Full(connection, seed)

    def read(sites) -> list[list[str]]:
        with odd.session(sites) as s:
            ctx = odd.ctx()
            answers = (
                read_interfaces(s, ctx, None),
                read_hosts(s, ctx, None, None),
                read_appliances(s, ctx, None, None, None, None, None),
                read_hosts_overview(None, None, None, None, s, ctx),
                read_appliances_overview(None, None, s, ctx),
                read_sites_overview(None, s, ctx),
            )
            return [[json.dumps(jsonable_encoder(row)) for row in rows] for rows in answers]

    whole = read(None)
    assert all(whole) and whole == with_objects(read, None)
    for sites in odd.some_sites():
        kept = read(sites)
        assert kept == with_objects(read, sites), sites
        assert len(kept[1]) < len(whole[1]) or len(sites) == len(odd.sites)


def across_sites(client, headers) -> str:
    """The demo keeps to itself what is at a site: a VM on a node of another
    one, and a cable between two. Returns the first site."""
    def get(path: str) -> list[dict]:
        return client.get(path, headers=headers).json()

    here, there = sorted(get("/api/sites"), key=lambda s: s["name"])[-2:]
    network = {s["id"]: next(n for n in get("/api/networks") if n["site_id"] == s["id"]) for s in (here, there)}
    node = next(h for h in get("/api/hosts/overview") if h["site_id"] == there["id"] and h["kind"] == "physical")
    body = {"hostname": "vm-moved", "kind": "virtual", "parent_host_ids": [node["id"]], "parent_host_id": node["id"]}
    vm = client.post("/api/hosts", headers=headers, json=body)
    assert vm.status_code == 201, vm.text
    body = {"host_id": vm.json()["id"], "network_id": network[here["id"]]["id"], "addressing": "dhcp"}
    r = client.post("/api/interfaces", headers=headers, json=body)
    assert r.status_code == 201, r.text
    ends = []
    for site in (here, there):
        body = {"kind": "switch", "name": f"sw-{site['name']}", "site_id": site["id"]}
        switch = client.post("/api/appliances", headers=headers, json=body)
        assert switch.status_code == 201, switch.text
        port = client.post(f"/api/appliances/{switch.json()['id']}/ports", headers=headers, json={"number": 40})
        assert port.status_code == 201, port.text
        ends.append((switch.json()["id"], port.json()["id"]))
    (mine, port), (_, peer) = ends
    r = client.post(f"/api/appliances/{mine}/ports/{port}/link", headers=headers, json={"peer_port_id": peer})
    assert r.status_code == 201, r.text
    return here["id"]


@pytest.fixture
def callers(user_client, make_client):
    """Who reads the demo: {name: read(path)}; and one of an empty workspace."""
    demo, empty = _workspace(user_client, "Acme Labs"), _workspace(user_client, "Empty Labs")
    r = user_client.post("/api/import", headers=_in(demo), json=json.loads(DEMO.read_text()))
    assert r.status_code == 200, r.text
    site = across_sites(user_client, _in(demo))
    limited = _make(user_client, demo)
    with Session(engine) as s:
        s.get(m.TenantToken, UUID(limited["id"])).limits = without(*HIDDEN).stored()
        s.commit()

    def token(made: dict):
        return make_client(), {"Authorization": f"Bearer {made['token']}"}

    def reader(client, headers):
        def read(path: str):
            r = client.get(path, headers=headers)
            assert r.status_code == 200, r.text
            return r

        return read

    return {name: reader(*who) for name, who in {
        "member": (user_client, _in(demo)),
        "kept": token(_make(user_client, demo, sites=_limit(site))),
        "limited": token(limited),
        "empty": (user_client, _in(empty)),
    }.items()}


def test_the_answers_are_the_same_for_everybody(callers, with_objects):
    answers = {}
    for who, read in callers.items():
        for path in LISTS:
            new, old = read(path), with_objects(read, path)
            assert new.content == old.content, (who, path)
            for name in ("content-type", "cache-control", "content-length"):
                assert new.headers[name] == old.headers[name], (who, path, name)
            assert new.headers["cache-control"] == "no-store"
            answers[who, path] = new.json()
    for path in LISTS:
        member, kept, limited = (answers[who, path] for who in ("member", "kept", "limited"))
        assert answers["empty", path] == []
        assert 0 < len(kept) < len(member) == len(limited)
    # And each limit is at work on them.
    withheld = [path for path in LISTS if "_withheld" in json.dumps(answers["kept", path])]
    # An interface here names nothing that is there: one that is, is left out.
    assert withheld == [path for path in LISTS if path != "/api/interfaces"]
    for path, names in (
        ("/api/hosts", ["description"]), ("/api/interfaces", ["ip", "mac"]), ("/api/appliances", ["model"]),
    ):
        for name in names:
            assert any(row[name] for row in answers["member", path])
            assert all(row[name] is None and name in row["_withheld"] for row in answers["limited", path])


def test_a_row_says_what_is_stored(callers):
    """Every column of an interface and of a port, by its name."""
    ports = [p for a in callers["member"]("/api/appliances").json() for p in a["ports"]]
    for model, read, rows in (
        (m.Interface, m.InterfaceRead, callers["member"]("/api/interfaces").json()),
        (m.AppliancePort, m.AppliancePortRead, ports),
    ):
        names = [c.key for c in inspect(model).column_attrs if c.key in read.model_fields]
        with Session(engine) as s:
            stored = {row.id: {name: getattr(row, name) for name in names} for row in s.exec(select(model)).all()}
        assert len(rows) == len(stored) > 0
        for row in map(read.model_validate, rows):
            assert {name: getattr(row, name) for name in names} == stored[row.id]


# What a read by id or a join of a few rows still makes an object of is left
# out here; the rows held by `ById` are looked at themselves, whatever they are.
@pytest.mark.parametrize("path, kinds", (
    ("/api/hosts", {m.Host, m.HostLabel, m.HostParent}),
    ("/api/interfaces", {m.Interface}),
    ("/api/appliances", {m.NetworkAppliance, m.AppliancePort, m.ApplianceLink}),
    ("/api/hosts/overview", {m.HostLabel, m.HostParent, m.HostLink, m.Cluster, m.Wifi}),
    ("/api/appliances/overview", {m.ApplianceLink}),
    ("/api/sites/overview", {m.Cluster, m.OverlayMember, m.OverlayRoute}),
))
def test_no_object_for_each_row(callers, loaded, held, path, kinds):
    callers["member"](path)
    assert loaded and not kinds & set(loaded)
    assert {model for model, rows in held if rows} == BY_ID.get(path, set())
    assert [model.__name__ for model, rows in held if any(isinstance(row, model) for row in rows.values())] == []

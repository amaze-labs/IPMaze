"""The filter that holds a session to some sites (#742): `site_access.py`."""

from __future__ import annotations

import ast
import pathlib
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, func, insert, text, update
from sqlalchemy.orm import aliased
from sqlmodel import Session, select

import models as m
import site_access
from dependencies import RequestSession, engine
from site_access import SiteAccess, everywhere, limit_session
from tests.test_site_reach import Net

BACKEND = pathlib.Path(__file__).resolve().parents[1]


@pytest.fixture
def net(_server):
    """Stored, unlike `test_site_reach`'s: other connections have to see it."""
    with Session(engine) as s:
        n = Net(s)
        for name, lan in (("milan", n.lan_milan), ("rome", n.lan_rome)):
            n.nic(n.host(f"nas-{name}"), lan, ip="10.1.0.9" if name == "milan" else "10.2.0.9")
        s.commit()
        yield n


def _limited(net: Net, *sites: UUID) -> Session:
    s = RequestSession(engine)
    limit_session(s, net.tenant, SiteAccess(frozenset(sites)))
    return s


def _names(s: Session) -> list[str]:
    return sorted(s.exec(select(m.Host.hostname)).all())


def test_every_way_of_reading_is_filtered(net):
    H, I = m.Host, m.Interface
    with Session(engine) as s:
        hidden = s.exec(select(H.id).where(H.hostname == "nas-rome")).one()
    with _limited(net, net.milan) as s:
        assert s.get(H, hidden) is None
        for query in (
            select(H.hostname), select(aliased(H).hostname), select(H.hostname).distinct(),
            select(H.hostname).join(I, I.host_id == H.id), select(select(H.hostname).subquery()),
            select(H.hostname).where(select(I.id).where(I.host_id == H.id).exists()),
            select(H.hostname).union(select(H.hostname)), select(func.max(H.hostname)),
        ):
            assert s.scalars(query).all() == ["nas-milan"], str(query)
        assert s.exec(select(func.count()).select_from(H)).one() == 1
        assert s.exec(select(select(H.id).where(H.id == hidden).exists())).one() is False
        assert s.exec(update(H).values(hostname="x")).rowcount == 1
        s.rollback()


def test_link_tables_go_with_the_record_they_belong_to(net):
    wifi = net.add(m.Wifi(ssid="corp"))
    for lan in (net.lan_milan, net.lan_rome):
        net.add(m.NetworkWifi(network_id=lan, wifi_id=wifi))
    net.s.commit()
    with _limited(net, net.milan) as s:
        assert [x.network_id for x in s.exec(select(m.NetworkWifi)).all()] == [net.lan_milan]


def test_no_sites_is_nothing(net):
    with _limited(net) as s:
        assert _names(s) == [] and s.exec(select(m.Site)).all() == []


def test_it_fails_closed(net, monkeypatch):
    """The sites couldn't be worked out: every later query is an error."""
    def broken(*args):
        raise ValueError("no")

    monkeypatch.setattr(site_access, "Reach", broken)
    with RequestSession(engine) as s:
        with pytest.raises(ValueError):
            limit_session(s, net.tenant, SiteAccess(frozenset({net.milan})))
        with pytest.raises(RuntimeError):
            _names(s)
        with pytest.raises(RuntimeError):
            s.get(m.Host, uuid4())


def test_a_limit_without_a_workspace_is_an_error(net):
    with RequestSession(engine) as s, pytest.raises(RuntimeError):
        limit_session(s, None, SiteAccess(frozenset({net.milan})))


@pytest.mark.parametrize("make", [
    lambda: text("SELECT hostname FROM host"),
    lambda: select(m.Host.__table__.c.hostname),
    lambda: select(m.Host).from_statement(text("SELECT * FROM host")),
    lambda: everywhere(select(m.Host)),
    lambda: everywhere(update(m.Host).values(hostname="x")),
], ids=["text", "table", "from_statement", "record", "update"])
def test_what_the_filter_cannot_reach_is_refused(net, make):
    with _limited(net, net.milan) as s, pytest.raises(RuntimeError):
        s.exec(make()).all()


def test_everywhere_counts_what_is_hidden(net):
    with _limited(net, net.milan) as s:
        assert len(s.exec(everywhere(select(m.Host.hostname))).all()) == 2
        assert _names(s) == ["nas-milan"]


def test_who_sees_everything_has_no_filter_and_no_query(net):
    seen: list[str] = []
    listen = lambda *a: seen.append(a[2])  # noqa: E731
    event.listen(engine, "before_cursor_execute", listen)
    try:
        with RequestSession(engine) as s:
            limit_session(s, net.tenant, None)
            assert seen == [] and s.info == {}
            assert _names(s) == ["nas-milan", "nas-rome"]
    finally:
        event.remove(engine, "before_cursor_execute", listen)
    assert len(seen) == 1 and "json_each" not in seen[0]


def test_nothing_passes_from_one_request_to_another(net):
    """Same pooled connections, same cached statements, many at once."""
    milan, rome = ((net.milan,), ["nas-milan"]), ((net.rome,), ["nas-rome"])

    def one(i: int) -> bool:
        who = (milan, rome, None)[i % 3]
        if who is None:
            with RequestSession(engine) as s:
                return _names(s) == ["nas-milan", "nas-rome"]
        with _limited(net, *who[0]) as s:
            return _names(s) == who[1]

    with ThreadPoolExecutor(6) as pool:
        assert all(pool.map(one, range(120)))


def test_more_records_than_a_query_has_parameters(net):
    many = [uuid4() for _ in range(70_000)]
    with Session(engine) as s:
        s.exec(insert(m.Host), params=[{"id": i, "hostname": "n", "tenant_id": net.tenant} for i in many])
        s.exec(insert(m.Interface), params=[
            {"id": uuid4(), "host_id": i, "network_id": net.lan_milan, "tenant_id": net.tenant} for i in many])
        s.commit()
    with _limited(net, net.milan) as s:
        assert s.exec(select(func.count()).select_from(m.Host)).one() == 70_001


# ---- what the filter doesn't see, found by reading the code ----

# (file, what) -> why it never runs on behalf of somebody kept to some sites.
PAST_THE_FILTER = {
    ("main.py", "text"): "SELECT 1: is the database there",
    ("main.py", "connect"): "the same, at the start",
    ("main.py", "Session"): "the start, an import (refused to them), a row of the audit log",
    ("mfa.py", "Session"): "a command, and the start",
    ("account_recovery.py", "Session"): "a command",
    ("account_deletion.py", "Session"): "the hourly job",
    ("tenant_access.py", "Session"): "the hourly job",
    ("routers/auth_oidc.py", "Session"): "a refused sign-in in the audit log",
    ("dependencies.py", "RequestSession"): "`get_session`, the one a request has",
    ("db_lock.py", "connection"): "`read_snapshot`: BEGIN",
    ("site_access.py", "connection"): "works out the filter itself",
    ("site_reach.py", "__table__"): "the same",
    ("site_rows.py", "connection"): "the same",
    ("models.py", "text"): "the WHERE of an index",
}
RAW = {
    "text", "Session", "RequestSession", "sessionmaker", "connect", "begin", "connection", "exec_driver_sql",
    "raw_connection", "from_statement", "text_clause", "literal_column", "table",
}


def _past_the_filter() -> set[tuple[str, str]]:
    found = set()
    for path in sorted(BACKEND.rglob("*.py")):
        name = path.relative_to(BACKEND).as_posix()
        if name.split("/")[0] in {"tests", "alembic", ".venv"}:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Attribute) and node.attr in {"__table__", "metadata"}:
                found.add((name, node.attr))
            if isinstance(node, ast.Call):
                called = getattr(node.func, "id", getattr(node.func, "attr", None))
                if called in RAW:
                    found.add((name, "connection" if called == "exec_driver_sql" else called))
            elif isinstance(node, ast.Attribute) and node.attr == "connection":  # handed on, called elsewhere
                found.add((name, "connection"))
    return found


def test_every_way_past_the_filter_is_known():
    assert _past_the_filter() == set(PAST_THE_FILTER)


def test_only_counting_addresses_looks_everywhere():
    users = {
        path.relative_to(BACKEND).as_posix()
        for path in BACKEND.rglob("*.py")
        if path.relative_to(BACKEND).parts[0] not in {"tests", ".venv"} and "everywhere(" in path.read_text(encoding="utf-8")
    }
    # ... and the in-line devices (#749): a position taken is taken whoever
    # asks, and a step at a hidden site is told to be there. A scan is compared
    # with everything recorded (#595), or what is hidden would be found as
    # unknown.
    assert users == {
        "site_access.py", "routers/_ip_validation.py", "routers/_in_line.py", "routers/in_line_devices.py",
        "routers/_scan.py",
    }

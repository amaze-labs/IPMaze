"""GET /api/search (#752): what it finds, for whom, and at what cost. The order
and the rows themselves are in `test_search_cases.py`, shared with the browser."""

from __future__ import annotations

import json
from uuid import UUID

import pytest
from sqlalchemy import event
from sqlmodel import Session, select

import models as m
import token_limits as t
from dependencies import engine
from tests.test_search_cases import QUERIES, fill, find, uid
from tests.test_site_routes import acme, demo, erin, keep  # noqa: F401 (fixtures)
from tests.test_token_limits import limited  # noqa: F401 (fixture)


def _names(client, q, kind, **kw) -> list[str]:
    return [h["name"] for h in find(client, q, **kw)["hits"] if h["kind"] == kind]


@pytest.fixture
def filled(user_client):
    fill()
    return user_client


def _in_acme(tenant: str) -> None:
    """Moves everything `fill` saved to the workspace."""
    with Session(engine) as s:
        for model in (m.Site, m.Cluster, m.Label, m.NetworkAppliance, m.Network, m.Overlay, m.Wifi, m.Host, m.Interface, m.Vip, m.PublicAddress, m.Uplink):
            if "tenant_id" in model.model_fields:
                for row in s.exec(select(model)):
                    row.tenant_id = UUID(tenant)
        s.commit()


@pytest.fixture
def shared(user_client, acme):  # noqa: F811
    fill()
    _in_acme(acme)
    user_client.headers["X-Tenant-ID"] = acme
    return user_client


def test_another_scope_is_never_searched(shared, acme):  # noqa: F811
    assert _names(shared, "nas", "host")
    del shared.headers["X-Tenant-ID"]
    assert find(shared, "nas") == {"hits": []}
    assert find(shared, "10.20.0.5") == {"address": "10.20.0.5", "hits": []}


def test_a_host_is_found_by_the_site_its_overview_shows(shared):
    """The site is derived: by the host's addresses, by the nodes a VM runs on,
    by its cluster, or by where a rented server's public address comes in."""
    sites = {s["id"]: s["name"] for s in shared.get("/api/sites").json()}
    at: dict[str, set] = {name: set() for name in sites.values()}
    for h in shared.get("/api/hosts/overview").json():
        if h["site_id"]:
            at[sites[h["site_id"]]].add(h["id"])
    assert str(uid("vm-on-node")) in at["site-a"] and str(uid("node-2")) in at["site-a"]
    assert str(uid("rented-1")) in at["colo"]
    for name, hosts in at.items():
        r = shared.get("/api/search", params={"q": name, "kinds": "host", "limit": 50})
        assert {h["id"] for h in r.json()["hits"]} == hosts, name


def test_kept_to_a_site_nothing_hidden_is_found_ordered_or_told(shared, erin, keep):  # noqa: F811
    """`nas-b` has an address at two sites: it is seen from each, and says
    nothing of the other."""
    with Session(engine) as s:
        owner = s.exec(select(m.User.id).where(m.User.username == "alice")).one()
        tenant = s.exec(select(m.Site.tenant_id)).first()
        mine = {"user_id": owner, "tenant_id": tenant}
        s.add(m.Interface(host_id=uid("nas-b"), name="far", ip="10.30.0.77", mac="02:00:00:00:00:77",
                          network_id=uid("nord"), addressing="static", **mine))
        s.commit()
    keep(uid("site-b"))
    seen = _names(erin, "nas", "host")
    assert seen == ["nas-01"]
    for hidden in ("10.30.0.77", "02:00:00:00:00:77", "Étage", "site-a", "203.0.113.3", "rt-a", "vnet", "www"):
        assert find(erin, hidden)["hits"] == [], hidden
        assert find(shared, hidden)["hits"], hidden
    told = json.dumps([find(erin, q if isinstance(q, str) else q[0]) for q in QUERIES], ensure_ascii=False)
    for hidden in ("site-a", "tage nord", "10.30.", "203.0.113.", "Example Net", "vnet-", "www"):
        # An address comes back as it was typed; nothing else may name it.
        assert hidden not in told.replace('{"address": "203.0.113.', "{"), hidden


def test_every_site_kept_to_answers_what_its_lists_hold(user_client, erin, acme, demo, keep):  # noqa: F811
    lists = {"site": "sites", "network": "networks", "host": "hosts", "appliance": "appliances", "vip": "vips",
             "cluster": "clusters", "wifi": "wifis", "label": "labels"}
    for site in demo.values():
        keep(UUID(str(site)))
        allowed = {kind: {row["id"] for row in erin.get(f"/api/{path}").json()} for kind, path in lists.items()}
        for q in ("", "a", "e", "1", "10.", "home", "192.168.1.1", "203.0.113.10"):
            r = erin.get("/api/search", params={"q": q, "limit": 50})
            assert r.status_code == 200, r.text
            for hit in r.json()["hits"]:
                assert hit["id"] in allowed[hit["kind"]], (q, hit)


def test_a_hidden_record_takes_no_place(shared, erin, keep):  # noqa: F811
    """Ten `web-…` hosts come first; kept to a site with one that comes last,
    that one is found all the same."""
    with Session(engine) as s:
        nic = s.exec(select(m.Interface).where(m.Interface.host_id == uid("web-02"))).one()
        nic.host_id = uid("a-web")
        s.commit()
    assert "a-web" not in _names(shared, "web", "host")
    keep(uid("Étage nord"))
    assert _names(erin, "web", "host") == ["a-web"]


def test_a_wifi_password_is_neither_found_nor_told(filled):
    for q in ("the-passphrase", "passphrase", "home-net", "WPA3", ""):
        assert "passphrase" not in json.dumps(find(filled, q)["hits"]), q
    assert find(filled, "the-passphrase")["hits"] == []


def test_what_it_takes(filled):
    def status(**params) -> int:
        return filled.get("/api/search", params=params).status_code

    assert status(q="a" * 200) == 200 and status(q="a" * 201) == 422
    assert status(limit=1) == status(limit=50) == 200
    assert status(limit=0) == status(limit=51) == status(kinds="page") == status(appliance_kinds="toaster") == 422
    assert find(filled, "nas\x00") == {"hits": []}
    r = filled.get("/api/search", params={"q": "nas", "kinds": ["host", "label"], "limit": 2})
    assert [(h["kind"], h["name"]) for h in r.json()["hits"]] == [("host", "nas-01")] * 2


def test_a_limited_token_is_refused_and_a_plain_one_is_not(limited, user_client):  # noqa: F811
    assert limited.get("/api/search", None).status_code == 200
    everything = t.Limits(frozenset(t.AREAS), frozenset(t.PROPERTIES))
    assert limited.get("/api/search", everything).status_code == 403


def _statements(client, q) -> int:
    ran = []

    def statement(_conn, _cursor, sql, *_):
        ran.append(sql)

    event.listen(engine, "before_cursor_execute", statement)
    try:
        find(client, q)
    finally:
        event.remove(engine, "before_cursor_execute", statement)
    return len(ran)


def test_the_statements_grow_neither_with_the_workspace_nor_with_the_hits(filled):
    queries = ("", "web", "10.20.0", "10.20.0.5", "203.0.113.3", "site-a", "02:00:00:00:00")
    before = {q: _statements(filled, q) for q in queries}
    with Session(engine) as s:
        owner = s.exec(select(m.User.id).where(m.User.username == "alice")).one()
        for i in range(60):
            host = m.Host(hostname=f"web-more-{i:02}", kind="physical", role="server", user_id=owner)
            s.add(host)
            s.flush()
            s.add(m.Interface(host_id=host.id, name="eth0", ip=f"10.20.0.{i + 120}", mac=f"02:00:00:00:00:{i + 100:02X}",
                              network_id=uid("a-20"), addressing="static"))
        s.commit()
    assert {q: _statements(filled, q) for q in queries} == before
    assert max(before.values()) < 60, before

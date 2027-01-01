"""GET /api/search (#752): what it finds, for whom, and at what cost. The order
and the rows themselves are in `test_search_cases.py`, shared with the browser."""

from __future__ import annotations

import json
import re
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event
from sqlmodel import Session, select

import models as m
import token_limits as t
from dependencies import engine
from routers.search import _Search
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
        for model in (m.Site, m.Cluster, m.Label, m.NetworkAppliance, m.AppliancePort, m.Network, m.Overlay, m.Wifi, m.Host, m.Interface, m.Vip, m.PublicAddress, m.Uplink, m.InLineDevice):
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
    by its cluster, or by where a rented server's public address comes in. An
    address on a network a mesh VPN took over says nothing of it."""
    with Session(engine) as s:
        mine = {"user_id": None, "tenant_id": s.exec(select(m.Site.tenant_id)).first()}
        taken = m.Network(subnet="10.98.0.0/24", kind="site", site_id=uid("site-b"), **mine)
        vm = m.Host(hostname="vm-on-vpn", kind="virtual", role="server", **mine)
        s.add_all([taken, vm])
        s.flush()
        s.add(m.Overlay(name="old-vpn", provider="other", network_id=taken.id, **mine))
        s.add(m.HostParent(vm_host_id=vm.id, parent_host_id=uid("node-1")))
        s.add(m.Interface(host_id=vm.id, network_id=taken.id, ip="10.98.0.5", addressing="static", **mine))
        s.commit()
    sites = {s["id"]: s["name"] for s in shared.get("/api/sites").json()}
    at: dict[str, set] = {name: set() for name in sites.values()}
    for h in shared.get("/api/hosts/overview").json():
        if h["site_id"]:
            at[sites[h["site_id"]]].add(h["id"])
    assert str(uid("vm-on-node")) in at["site-a"] and str(uid("node-2")) in at["site-a"]
    assert str(uid("rented-1")) in at["colo"] and str(_id("vm-on-vpn")) in at["site-a"]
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
    for hidden in ("10.30.0.77", "02:00:00:00:00:77", "Étage", "site-a", "203.0.113.3", "rt-a", "vnet", "www", "keystone"):
        assert find(erin, hidden)["hits"] == [], hidden
        assert find(shared, hidden)["hits"], hidden
    told = json.dumps([find(erin, q if isinstance(q, str) else q[0]) for q in QUERIES], ensure_ascii=False)
    for hidden in ("site-a", "tage nord", "10.30.", "203.0.113.", "Example Net", "vnet-", "www", "Keystone"):
        # An address comes back as it was typed; nothing else may name it.
        assert hidden not in told.replace('{"address": "203.0.113.', "{"), hidden


def test_every_site_kept_to_answers_what_its_lists_hold(user_client, erin, acme, demo, keep):  # noqa: F811
    lists = {"site": "sites", "network": "networks", "host": "hosts", "appliance": "appliances", "vip": "vips",
             "cluster": "clusters", "wifi": "wifis", "label": "labels", "in-line-device": "in-line-devices"}
    for site in demo.values():
        keep(UUID(str(site)))
        allowed = {kind: {row["id"] for row in erin.get(f"/api/{path}").json()} for kind, path in lists.items()}
        for q in ("", "a", "e", "1", "10.", "home", "192.168.1.1", "203.0.113.10"):
            r = erin.get("/api/search", params={"q": q, "limit": 50})
            assert r.status_code == 200, r.text
            for hit in r.json()["hits"]:
                assert hit["id"] in allowed[hit["kind"]], (q, hit)


def _across(site: UUID, far: UUID, *, said: bool) -> None:
    """At `site`: two appliances with an address on `far`, a network of another
    site, the management one and a further one, and a host that is also on a
    mesh VPN nobody at the site is in. `said`: each of those addresses is
    also written in the description of the other one."""
    with Session(engine) as s:
        here = s.exec(select(m.Network).where(m.Network.site_id == site)).first()
        mine = {"user_id": here.user_id, "tenant_id": here.tenant_id}
        mesh = m.Network(subnet="10.99.0.0/24", kind="mesh", **mine)
        box = {"kind": "switch", "model": "Model Q", "site_id": site, **mine}
        one = m.NetworkAppliance(name="edge-2", management_ip="10.30.0.88", management_network_id=far,
                                 description="10.30.0.89" if said else None, **box)
        two = m.NetworkAppliance(name="edge-1", description="10.30.0.88" if said else None, **box)
        host = m.Host(hostname="edge-h2", kind="physical", role="server", **mine)
        other = m.Host(hostname="edge-h1", kind="physical", role="server",
                       description="10.99.0.7" if said else None, **mine)
        s.add_all([mesh, one, two, host, other])
        s.flush()
        s.add(m.ApplianceAddress(appliance_id=two.id, network_id=far, ip="10.30.0.89"))
        for h in (host, other):
            s.add(m.Interface(host_id=h.id, name="lan", network_id=here.id, addressing="dhcp", **mine))
        s.add(m.Interface(host_id=host.id, name="wg0", network_id=mesh.id, ip="10.99.0.7", addressing="static", **mine))
        # Two owners of one value: a public subnet of the host, and the mesh.
        lan = s.exec(select(m.Interface).where(m.Interface.host_id == other.id)).one()
        s.add(m.PublicAddress(address="10.99.0.0/29", site_id=site, interface_id=lan.id, **mine))
        s.commit()


def test_an_address_on_a_hidden_network_is_neither_found_nor_told(shared, erin, keep):  # noqa: F811
    _across(uid("site-b"), uid("nord"), said=True)

    def found(client, q):
        return [(h["kind"], h["name"]) for h in find(client, q)["hits"] if h["name"].startswith("edge-")]

    assert found(shared, "10.30.0.88") == [("appliance", "edge-2"), ("appliance", "edge-1")]
    assert found(shared, "10.30.0.89") == [("appliance", "edge-1"), ("appliance", "edge-2")]
    assert found(shared, "10.99.0.7") == [("host", "edge-h2"), ("host", "edge-h1")]
    keep(uid("site-b"))
    # By what is written about them, and in the order that gives.
    assert found(erin, "10.30.0.88") == [("appliance", "edge-1")]
    assert found(erin, "10.30.0.89") == [("appliance", "edge-2")]
    # `edge-h1` has the public subnet, and no own address says otherwise.
    assert find(erin, "10.99.0.7")["hits"] == [
        {"kind": "host", "id": str(_id("edge-h1")), "name": "edge-h1", "type": "physical", "found": "machine",
         "address": "10.99.0.7", "site": "site-b"}]
    told = find(erin, "edge")["hits"]
    assert [(h["name"], h.get("address"), h.get("model")) for h in told] == [
        ("edge-h1", None, None), ("edge-h2", None, None), ("edge-1", None, "Model Q"), ("edge-2", None, "Model Q")]


def _id(hostname: str) -> UUID:
    with Session(engine) as s:
        return s.exec(select(m.Host.id).where(m.Host.hostname == hostname)).one()


def test_a_kept_member_is_told_only_what_their_lists_say(user_client, erin, acme, demo, keep):  # noqa: F811
    """Whatever a hit says is in the lists they can read, and an address or a
    MAC those withhold finds nothing but the network or the site around it."""
    lists = ("sites", "sites/overview", "networks", "hosts/overview", "interfaces", "appliances", "appliances/overview",
             "vips", "clusters", "wifis", "labels", "public-addresses", "overlays", "in-line-devices")

    def read() -> str:
        answers = [erin.get(f"/api/{path}") for path in lists]
        assert {r.status_code for r in answers} == {200}
        return " ".join(r.text for r in answers)

    values = re.compile(r"(?<![\w.:])(?:\d+\.\d+\.\d+\.\d+|(?:[0-9A-F]{2}:){5}[0-9A-F]{2})(?![\w.:])")
    sites = [UUID(str(i)) for i in demo.values()]
    with Session(engine) as s:
        networks = {n.site_id: n.id for n in s.exec(select(m.Network).where(m.Network.site_id.is_not(None)))}
    here = next(i for i in sites if i in networks)
    _across(here, next(n for i, n in networks.items() if i != here), said=False)
    whole = {path: user_client.get(f"/api/{path}", headers={"X-Tenant-ID": acme}).json() for path in lists}
    every = set(values.findall(json.dumps(whole)))
    withheld: set[str] = set()
    for site in sites:
        keep(site)
        theirs = read()
        known = set(values.findall(theirs))
        for q in ("", "a", "e", "1", "10.", "edge", "192.168.", *sorted(known)[:5]):
            for hit in erin.get("/api/search", params={"q": q, "limit": 50}).json()["hits"]:
                for field in ("name", "address", "mac", "interface", "description", "model", "gateway", "site"):
                    # An address that was asked for comes back as it was typed.
                    if (value := hit.get(field)) is not None and not (field == "address" and hit.get("found")):
                        assert json.dumps(value, ensure_ascii=False) in theirs, (q, field, hit)
        # All that is withheld of the records they do see; some of the rest.
        ids = {row.get("id") or row.get("site_id") for path in lists for row in erin.get(f"/api/{path}").json()}
        seen = [row for rows in whole.values() for row in rows if (row.get("id") or row.get("site_id")) in ids]
        near = set(values.findall(json.dumps(seen))) - known
        for hidden in sorted(near) + sorted(every - known - near)[::20]:
            withheld.add(hidden)
            for hit in find(erin, hidden)["hits"]:
                if (hit["name"], hit["found"]) == ("edge-h1", "machine"):
                    continue  # its own public subnet, which they see, has the address in it
                assert hit["kind"] in ("site", "network") and hit["found"] != "machine", (hidden, hit)
    assert {"10.30.0.88", "10.30.0.89"} <= withheld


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
    assert status(in_line_kinds="toaster") == 422
    assert find(filled, "nas\x00") == {"hits": []}
    r = filled.get("/api/search", params={"q": "nas", "kinds": ["host", "label"], "limit": 2})
    assert [(h["kind"], h["name"]) for h in r.json()["hits"]] == [("host", "nas-01")] * 2


def test_a_limited_token_is_refused_and_a_plain_one_is_not(limited, user_client):  # noqa: F811
    assert limited.get("/api/search", None).status_code == 200
    everything = t.Limits(frozenset(t.AREAS), frozenset(t.PROPERTIES))
    assert limited.get("/api/search", everything).status_code == 403


def _ran(client, q) -> list[str]:
    ran = []

    def statement(_conn, _cursor, sql, *_):
        ran.append(sql)

    event.listen(engine, "before_cursor_execute", statement)
    try:
        find(client, q)
    finally:
        event.remove(engine, "before_cursor_execute", statement)
    return ran


def _statements(client, q) -> int:
    return len(_ran(client, q))


def test_the_addresses_of_others_are_not_read(shared):
    """The hosts at a site are looked for among the scope's own addresses."""
    read = [sql for sql in _ran(shared, "colo") if "interface.network_id IS NULL" in sql and "JOIN public_address" in sql]
    assert read and all("public_address.tenant_id = " in sql for sql in read)


def test_a_record_deleted_meanwhile_is_left_out(filled, monkeypatch):
    """Between the statement that finds the records and the one that reads
    them: found, and not there any more."""
    before = [find(filled, q if isinstance(q, str) else q[0]) for q in QUERIES]
    first, twice = _Search._first, _Search._twice
    monkeypatch.setattr(_Search, "_first", lambda self, *a: [uuid4(), *first(self, *a)])
    assert [find(filled, q if isinstance(q, str) else q[0]) for q in QUERIES] == before
    monkeypatch.setattr(_Search, "_twice", lambda self, ids: dict(list(twice(self, ids).items())[1:]))
    assert find(filled, "10.50.1.9")["hits"]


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

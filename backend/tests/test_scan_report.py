"""What a network scanner reports about a network (#595): the last scan of
each network, kept as it came, and a token that can do nothing else."""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from fastapi.routing import APIRoute
from sqlmodel import Session, select

import models as m
import token_limits as t
import token_writes as tw
from dependencies import engine
from tests.conftest import Api, join, login, register
from tests.test_authorization_matrix import DEMO, _ids_for, _me

SUBNET = "10.20.0.0/24"
REPORT = {
    "subnet": SUBNET, "method": "arp", "interval_seconds": 3600, "excluded": ["10.20.0.200/29"],
    "answers": [{
        "ip": "10.20.0.57", "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "Example Devices, Inc."}],
        "name": "printer-02.lan",
    }],
}


def seen(ip="10.20.0.57", mac="00:00:5E:00:53:57", **more) -> dict:
    return {"ip": ip, "macs": [{"mac": mac}], **more}


def send(c, site, headers=None, **over):
    return c.post(f"/api/sites/{site['id']}/agent/scan", json={**REPORT, **over}, headers=headers)


def code(r) -> str:
    return r.json().get("code") or r.json()["detail"][0]["type"]


@pytest.fixture
def rows():
    def read(model) -> list:
        with Session(engine) as s:
            return list(s.exec(select(model)).all())

    return read


def add(*made) -> None:
    with Session(engine) as s:
        s.add_all(made)
        s.commit()


@pytest.fixture
def site(api):
    site = api.site("site-a")
    site["network"] = api.network(site["id"], SUBNET)
    return site


# ------------------------------------------------------------ what is kept


def test_a_report_is_stored_and_replaced(api, site, rows):
    before = datetime.now(timezone.utc)
    r = send(api.c, site)
    assert (r.status_code, r.content) == (204, b""), r.text
    [scan], [answer] = rows(m.NetworkScan), rows(m.NetworkScanAnswer)
    network_id = UUID(site["network"]["id"])
    assert (scan.network_id, scan.method, scan.interval_seconds, scan.excluded, scan.created_by_token_id) == (
        network_id, "arp", 3600, ["10.20.0.200/29"], None,
    )
    assert before <= scan.scanned_at <= datetime.now(timezone.utc)
    assert (answer.network_id, answer.ip, answer.name, answer.port) == (
        network_id, "10.20.0.57", "printer-02.lan", None,
    )
    assert answer.macs == REPORT["answers"][0]["macs"]

    # An empty list is a scan too, and nothing of the one before is left.
    assert send(api.c, site, answers=[], excluded=[], interval_seconds=None).status_code == 204
    [again] = rows(m.NetworkScan)
    assert again.scanned_at > scan.scanned_at
    assert (again.excluded, again.interval_seconds) == ([], None)
    assert rows(m.NetworkScanAnswer) == []


def test_a_ping_scan_says_the_port(api, site, rows):
    answers = [{"ip": "10.20.0.57", "port": 443}, {"ip": "10.20.0.58"}]
    assert send(api.c, site, method="ping", answers=answers).status_code == 204
    assert {(a.ip, a.port, len(a.macs)) for a in rows(m.NetworkScanAnswer)} == {
        ("10.20.0.57", 443, 0), ("10.20.0.58", None, 0),
    }


def test_values_are_kept_in_their_usual_form(api, site, rows):
    answers = [{"ip": "10.20.0.57", "macs": [{"mac": "00-00-5e-00-53-57", "vendor": " "}], "name": ""}]
    r = send(api.c, site, subnet="10.20.0.9/24", excluded=["10.20.0.201/29", "10.20.0.5"], answers=answers)
    assert r.status_code == 204, r.text
    [scan], [answer] = rows(m.NetworkScan), rows(m.NetworkScanAnswer)
    assert scan.excluded == ["10.20.0.200/29", "10.20.0.5/32"]
    assert (answer.macs, answer.name) == ([{"mac": "00:00:5E:00:53:57", "vendor": None}], None)


def test_a_report_changes_no_record(api, site):
    def recorded():
        return {k: v for k, v in api.c.get("/api/export").json().items() if k != "exported_at"}

    before, network = recorded(), api.c.get(f"/api/networks/{site['network']['id']}").json()
    assert send(api.c, site).status_code == 204
    assert recorded() == before
    assert api.c.get(f"/api/networks/{site['network']['id']}").json() == network


def test_a_scan_goes_with_its_network(api, site, rows):
    add(m.NetworkScanIgnore(network_id=UUID(site["network"]["id"]), ip="10.20.0.9"))
    assert send(api.c, site).status_code == 204
    assert api.c.delete(f"/api/networks/{site['network']['id']}").status_code == 200
    assert [rows(x) for x in (m.NetworkScan, m.NetworkScanAnswer, m.NetworkScanIgnore)] == [[], [], []]


def test_long_texts_are_cut(api, site, rows):
    answers = [{"ip": "10.20.0.57", "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "v" * 300}], "name": "n" * 400}]
    assert send(api.c, site, answers=answers).status_code == 204
    [answer] = rows(m.NetworkScanAnswer)
    assert (answer.name, answer.macs[0]["vendor"]) == ("n" * 253, "v" * 100)


@pytest.mark.parametrize("sent, kept", [
    ("Exa\x00mple\x1b[1m\x85", "Example[1m"), ("Exa\ud800mple", "Example"), ("\x00 \udfff\n", None),
    ("\x00" * 300 + " Example", "Example"), ("Caf\u00e9 \U0001f5a8", "Caf\u00e9 \U0001f5a8"),
])
def test_what_a_text_can_not_hold_is_left_out(api, site, rows, sent, kept):
    """They come from the network: never a reason to lose a scan."""
    answers = [{"ip": "10.20.0.57", "macs": [{"mac": "00:00:5E:00:53:57", "vendor": sent}], "name": sent}]
    r = api.c.post(
        f"/api/sites/{site['id']}/agent/scan", content=json.dumps({**REPORT, "answers": answers}),
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 204, r.text
    [answer] = rows(m.NetworkScanAnswer)
    assert (answer.name, answer.macs[0]["vendor"]) == (kept, kept)


def test_a_mac_twice_in_an_answer_is_one(api, site, rows):
    first, second = "00:00:5E:00:53:57", "00:00:5E:00:53:58"
    macs = [
        {"mac": first}, {"mac": second, "vendor": "Other"}, {"mac": "00-00-5e-00-53-57", "vendor": "Example"},
        {"mac": first, "vendor": "Late"},
    ]
    assert send(api.c, site, answers=[{"ip": "10.20.0.57", "macs": macs}]).status_code == 204
    [answer] = rows(m.NetworkScanAnswer)
    assert answer.macs == [{"mac": first, "vendor": "Example"}, {"mac": second, "vendor": "Other"}]
    # The limit is on what was sent.
    r = send(api.c, site, answers=[{"ip": "10.20.0.57", "macs": [{"mac": first}] * 9}])
    assert (r.status_code, code(r)) == (422, "too_long")


# -------------------------------------------------------- which network it is


def test_the_network_is_found_at_the_site(api, site, rows):
    r = send(api.c, site, subnet="10.30.0.0/24", excluded=[], answers=[])
    assert (r.status_code, code(r)) == (404, "scan_network_not_found")
    assert r.json()["params"] == {"subnet": "10.30.0.0/24"}
    other = api.site("site-b")
    r = send(api.c, other)
    assert (r.status_code, code(r)) == (404, "scan_network_not_found")
    theirs = api.network(other["id"], SUBNET)
    assert send(api.c, other).status_code == 204
    assert [str(s.network_id) for s in rows(m.NetworkScan)] == [theirs["id"]]


def test_two_networks_with_the_subnet(api, site, rows):
    with Session(engine) as s:
        first = s.get(m.Network, UUID(site["network"]["id"]))
        s.add(m.Network(subnet=SUBNET, kind="site", site_id=first.site_id, user_id=first.user_id))
        s.commit()
    r = send(api.c, site)
    assert (r.status_code, code(r)) == (409, "scan_network_ambiguous")
    assert rows(m.NetworkScan) == []


# ------------------------------------------------------------ what is refused


@pytest.mark.parametrize("over, expected", [
    ({"answers": [seen("10.30.0.1")]}, "scan_address_outside"),
    ({"answers": [seen("10.20.0.201")]}, "scan_address_excluded"),
    ({"answers": REPORT["answers"] * 2}, "scan_address_twice"),
    ({"method": "ping"}, "scan_mac_by_ping"),
    ({"answers": [{"ip": "10.20.0.57", "macs": []}]}, "scan_mac_missing"),
    ({"answers": [{**REPORT["answers"][0], "port": 443}]}, "scan_port_by_arp"),
    ({"subnet": "10.0.0.0/8"}, "scan_subnet_size"),
    ({"subnet": "10.20.0.0/19"}, "scan_subnet_size"),
    ({"subnet": "10.20.0.0/31"}, "scan_subnet_size"),
    ({"subnet": "2001:db8::/64"}, "cidr_invalid"),
    ({"answers": [seen("2001:db8::7")]}, "ipv4_invalid"),
    ({"answers": [seen(mac="nonsense")]}, "mac_invalid"),
    ({"method": "nmap"}, "literal_error"),
    ({"interval_seconds": 59}, "greater_than_equal"),
    ({"interval_seconds": 31_536_001}, "less_than_equal"),
    ({"method": "ping", "answers": [{"ip": "10.20.0.57", "port": 0}]}, "greater_than_equal"),
    ({"method": "ping", "answers": [{"ip": "10.20.0.57", "port": 65_536}]}, "less_than_equal"),
])
def test_what_is_refused(api, site, rows, over, expected):
    assert send(api.c, site).status_code == 204
    before = rows(m.NetworkScan), rows(m.NetworkScanAnswer)
    r = send(api.c, site, **over)
    assert (r.status_code, code(r)) == (422, expected), r.text
    assert (rows(m.NetworkScan), rows(m.NetworkScanAnswer)) == before


@pytest.mark.parametrize("subnet", ["10.20.0.0/20", "10.20.0.0/30"])
def test_the_largest_and_the_smallest_subnet(api, site, rows, subnet):
    api.network(site["id"], subnet)
    assert send(api.c, site, subnet=subnet, excluded=[], answers=[]).status_code == 204
    assert len(rows(m.NetworkScan)) == 1


def test_too_many(api, site, rows):
    api.network(site["id"], "10.20.0.0/20")
    many = [seen(f"10.20.{i // 256}.{i % 256}") for i in range(1, 4096)]
    macs = [{"mac": f"00:00:5E:00:53:{i:02X}"} for i in range(9)]
    for over in (
        {"answers": many}, {"answers": [{"ip": "10.20.0.57", "macs": macs}]}, {"excluded": ["10.20.1.0/30"] * 101},
    ):
        r = send(api.c, site, **{"subnet": "10.20.0.0/20", "excluded": [], **over})
        assert (r.status_code, code(r)) == (422, "too_long"), r.text[:300]
    assert rows(m.NetworkScan) == []
    r = send(
        api.c, site, subnet="10.20.0.0/20", excluded=["10.20.15.255"] * 100,
        answers=[{"ip": "10.20.0.1", "macs": macs[:8]}, *many[1:4094]],
    )
    assert r.status_code == 204, r.text[:300]
    assert len(rows(m.NetworkScanAnswer)) == 4094


# ------------------------------------------------------- the ignored devices


def test_a_report_updates_what_is_ignored(api, site, rows):
    network_id, long_ago = UUID(site["network"]["id"]), datetime.now(timezone.utc) - timedelta(days=9)
    elsewhere = UUID(api.network(site["id"], "10.20.1.0/24")["id"])
    add(
        m.NetworkScanIgnore(network_id=network_id, mac="00:00:5E:00:53:57", note="Guest phone",
                            vendor="Old name", last_ip="10.20.0.143", last_seen_at=long_ago),
        m.NetworkScanIgnore(network_id=network_id, mac="00:00:5E:00:53:99", last_ip="10.20.0.99", last_seen_at=long_ago),
        m.NetworkScanIgnore(network_id=network_id, ip="10.20.0.58"),
        m.NetworkScanIgnore(network_id=elsewhere, mac="00:00:5E:00:53:57"),
    )

    def ignored():
        return {(i.network_id, i.mac or i.ip): i for i in rows(m.NetworkScanIgnore)}

    before = ignored()
    assert send(api.c, site).status_code == 204
    [scan], now = rows(m.NetworkScan), ignored()
    phone = now[network_id, "00:00:5E:00:53:57"]
    assert (phone.last_ip, phone.last_seen_at, phone.vendor, phone.note) == (
        "10.20.0.57", scan.scanned_at, "Example Devices, Inc.", "Guest phone",
    )
    # Silent, or ignored on another network: as it was.
    for key in ((network_id, "00:00:5E:00:53:99"), (network_id, "10.20.0.58"), (elsewhere, "00:00:5E:00:53:57")):
        assert now[key] == before[key]

    # Behind a router no MAC is seen: by address. No vendor is not another one.
    assert send(api.c, site, method="ping", answers=[{"ip": "10.20.0.58"}]).status_code == 204
    [scan], now = rows(m.NetworkScan), ignored()
    assert (now[network_id, "10.20.0.58"].last_ip, now[network_id, "10.20.0.58"].last_seen_at) == (
        "10.20.0.58", scan.scanned_at,
    )
    assert now[network_id, "00:00:5E:00:53:57"] == phone
    assert send(api.c, site, answers=[seen("10.20.0.60")]).status_code == 204
    phone = ignored()[network_id, "00:00:5E:00:53:57"]
    assert (phone.last_ip, phone.vendor) == ("10.20.0.60", "Example Devices, Inc.")


@pytest.mark.parametrize("of", [{}, {"mac": "00:00:5E:00:53:57", "ip": "10.20.0.57"}])
def test_an_ignored_device_is_a_mac_or_an_address(site, of):
    from sqlalchemy.exc import IntegrityError

    with pytest.raises(IntegrityError):
        add(m.NetworkScanIgnore(network_id=UUID(site["network"]["id"]), **of))


# ------------------------------------------------------------ two at a time


def _while_another_writes(write, request):
    """`request()` while `write(session)` is flushed and not committed."""
    out = {}
    with Session(engine) as other:
        write(other)
        other.flush()
        thread = threading.Thread(target=lambda: out.update(r=request()))
        thread.start()
        time.sleep(0.7)
        assert thread.is_alive(), "the report did not wait for the write in progress"
        other.commit()
    thread.join(20)
    return out["r"]


def test_two_reports_at_once_leave_one_whole_scan(api, site, rows):
    network_id = UUID(site["network"]["id"])

    def another(s):
        now = datetime.now(timezone.utc)
        s.add(m.NetworkScan(network_id=network_id, method="arp", scanned_at=now, excluded=[]))
        s.add_all(m.NetworkScanAnswer(network_id=network_id, ip=ip, macs=[]) for ip in ("10.20.0.57", "10.20.0.58"))

    r = _while_another_writes(another, lambda: send(api.c, site))
    assert r.status_code == 204, r.text
    assert len(rows(m.NetworkScan)) == 1
    assert [a.ip for a in rows(m.NetworkScanAnswer)] == ["10.20.0.57"]


@pytest.mark.parametrize("change", ["deleted", "another subnet"])
def test_the_network_changes_meanwhile(api, site, rows, change):
    def write(s):
        network = s.get(m.Network, UUID(site["network"]["id"]))
        if change == "deleted":
            s.delete(network)
        else:
            network.subnet = "10.20.0.0/25"

    r = _while_another_writes(write, lambda: send(api.c, site))
    assert (r.status_code, code(r)) == (404, "scan_network_not_found"), r.text
    assert rows(m.NetworkScan) == rows(m.NetworkScanAnswer) == []


# -------------------------------------------------------------- who reports


def _member(make_client, name):
    c = make_client()
    register(c, name)
    login(c, name)
    return c


def _bearer(token) -> dict:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def workspace(user_client):
    """alice's shared workspace: (its header, its site)."""
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    user_client.headers["X-Tenant-ID"] = tenant
    api = Api(user_client)
    site = api.site("site-a")
    site["network"] = api.network(site["id"], SUBNET)
    del user_client.headers["X-Tenant-ID"]
    return tenant, site


def test_who_may_report(user_client, make_client, workspace, rows):
    tenant, site = workspace
    bob, carol = _member(make_client, "bob"), _member(make_client, "carol")
    join(user_client, bob, tenant, "bob", "viewer")
    reader = user_client.post("/api/users/me/api-tokens", json={"name": "ro", "scope": "read"}).json()["token"]
    tokens = {
        role: user_client.post(f"/api/tenants/{tenant}/tokens", json={"name": role, "role": role}).json()
        for role in ("viewer", "manager")
    }
    for c, headers, expected in (
        (bob, {}, (403, "read_only_role")), (bob, {"X-Tenant-ID": tenant}, (403, "read_only_role")),
        (carol, {}, (404, "site_not_found")), (carol, {"X-Tenant-ID": tenant}, (403, "not_a_member")),
        (make_client(), _bearer(reader), (403, "read_only_token")),
        (make_client(), _bearer(tokens["viewer"]["token"]), (403, "read_only_role")),
        (make_client(), {}, (401, "not_authenticated")),
    ):
        r = send(c, site, headers=headers)
        assert (r.status_code, code(r)) == expected, r.text
    assert rows(m.NetworkScan) == []

    assert send(make_client(), site, headers=_bearer(tokens["manager"]["token"])).status_code == 204
    [scan] = rows(m.NetworkScan)
    assert str(scan.created_by_token_id) == tokens["manager"]["id"]
    # The scan stays when its token goes.
    assert user_client.delete(f"/api/tenants/{tenant}/tokens/{tokens['manager']['id']}").status_code == 200
    [scan] = rows(m.NetworkScan)
    assert scan.created_by_token_id is None


def test_a_service_token_reports_for_its_own_workspace(user_client, make_client, workspace, api, rows):
    tenant, _ = workspace
    personal = api.site("home")
    api.network(personal["id"], SUBNET)
    token = user_client.post(f"/api/tenants/{tenant}/tokens", json={"name": "x", "role": "manager"}).json()["token"]
    r = send(make_client(), personal, headers=_bearer(token))
    assert (r.status_code, code(r)) == (404, "site_not_found")
    assert rows(m.NetworkScan) == []


@pytest.fixture(params=["user", "workspace"])
def scanner(request, user_client, make_client, workspace):
    """A caller with a token of the Scanner purpose, and a site it reports on."""
    tenant, site = workspace
    limits = t.PURPOSES["scanner"].stored()
    if request.param == "user":
        path, scope = "/api/users/me/api-tokens", {"scope": "read-write"}
    else:
        path, scope = f"/api/tenants/{tenant}/tokens", {"role": "manager"}
    made = user_client.post(path, json={"name": "scanner", **scope, "limits": limits})
    assert made.status_code == 201, made.text
    c = make_client()
    c.headers.update(_bearer(made.json()["token"]))
    return c, site


def test_the_scanner_purpose_reaches_nothing_else(app, scanner, rows):
    """Not even how many networks there are: every route that asks who is
    calling, tried with a token that reports."""
    from dependencies import get_context, verify_jwt, verify_jwt_suspended_too
    from openapi_contract import _calls

    c, site = scanner
    r = send(c, site)
    assert (r.status_code, r.content) == (204, b""), r.text
    before = rows(m.Network), rows(m.NetworkScan), rows(m.NetworkScanAnswer)

    tried, report = set(), ("POST", "/api/sites/{site_id}/agent/scan")
    for route in app.routes:
        if not isinstance(route, APIRoute) or not _calls(route) & {get_context, verify_jwt, verify_jwt_suspended_too}:
            continue
        ids = {p.name: site["network"]["id"] if p.name == "network_id" else site["id"]
               for p in route.dependant.path_params}
        for method in route.methods - {"HEAD", "OPTIONS"}:
            if (method, route.path_format) == report:
                continue
            # A write counts for what it sends: something the route knows.
            write = tw.WRITES.get((method, route.path_format))
            body = {f: "x" for f, known in write.fields.items() if known.needs} if write else {}
            r = c.request(method, route.path_format.format(**ids), json=None if method == "GET" else body)
            # A workspace's token is nobody on the account's own routes.
            allowed = (403,) if get_context in _calls(route) else (401, 403)
            assert r.status_code in allowed, (method, route.path_format, r.status_code, r.text[:200])
            tried.add((method, route.path_format))
    assert tw.WRITES.keys() - {report} <= tried and {("GET", path) for path in t.ROUTES} <= tried
    assert (rows(m.Network), rows(m.NetworkScan), rows(m.NetworkScanAnswer)) == before


def test_the_scanner_purpose_changes_nothing_with_nothing(app, scanner, user_client, rows):
    """A write that sends no field needs none of them, and would tell whether
    the record exists: tried on the demo's own records."""
    c, site = scanner
    tenant = site["network"]["tenant_id"] if "ipmzt_" in c.headers["Authorization"] else None
    scope = {"X-Tenant-ID": tenant} if tenant else {}
    r = user_client.post("/api/import", json=json.loads(DEMO.read_text()), headers=scope)
    assert r.status_code == 200, r.text
    owner, params = _me(user_client), {
        (method, route.path_format): tuple(p.name for p in route.dependant.path_params)
        for route in app.routes if isinstance(route, APIRoute) for method in route.methods
    }
    events = {e.id for e in rows(m.AuditEvent) if e.action != "access.denied"}
    for method, path in tw.WRITES:
        ids = _ids_for(params[method, path], owner, UUID(tenant) if tenant else None)
        if path.endswith("/agent/scan"):
            continue
        for body in ({}, []):
            r = c.request(method, path.format(**ids), json=body)
            assert r.status_code == 403, (method, path, body, r.status_code, r.text[:200])
            assert r.json()["code"] in ("limited_token_route", "limited_token_write"), (method, path, r.text)
    assert {e.id for e in rows(m.AuditEvent) if e.action != "access.denied"} == events


def test_an_error_tells_the_scanner_only_its_code(scanner):
    c, site = scanner
    r = send(c, site, subnet="10.30.0.0/24", excluded=[], answers=[])
    assert (r.status_code, r.json()["code"], r.json()["params"]) == (404, "scan_network_not_found", {})


def test_a_public_range_needs_nothing_more(scanner, rows):
    """The addresses of a scan are what was seen, not records."""
    c, site = scanner
    with Session(engine) as s:
        own = s.get(m.Site, UUID(site["id"]))
        s.add(m.Network(subnet="198.51.100.0/28", site_id=own.id, tenant_id=own.tenant_id, user_id=own.user_id))
        s.commit()
    r = send(c, site, subnet="198.51.100.0/28", excluded=["198.51.100.1"], answers=[seen("198.51.100.7")])
    assert r.status_code == 204, r.text
    assert [a.ip for a in rows(m.NetworkScanAnswer)] == ["198.51.100.7"]


# ------------------------------------------------------------- the activity log


def test_a_report_is_not_in_the_audit_log(user_client, make_client, workspace, rows):
    tenant, site = workspace
    bob = _member(make_client, "bob")
    join(user_client, bob, tenant, "bob", "viewer")
    named, known = {"X-Tenant-ID": tenant}, {e.id for e in rows(m.AuditEvent)}

    def new_events():
        return [(e.action, e.status, e.actor_label) for e in rows(m.AuditEvent) if e.id not in known]

    assert send(user_client, site, headers=named).status_code == 204
    assert new_events() == []
    assert send(bob, site, headers=named).status_code == 403
    assert new_events() == [("access.denied", 403, "bob")]
    assert send(user_client, site, headers=named, subnet="10.30.0.0/24", excluded=[], answers=[]).status_code == 404
    assert [status for _, status, _ in new_events()] == [403, 404]


# -------------------------------------------------------------- the pool's switch


def test_the_switch_of_a_network(api, site):
    path = f"/api/networks/{site['network']['id']}"
    assert site["network"]["scan_ignores_pool"] is False
    r = api.c.put(path, json={"scan_ignores_pool": True})
    assert (r.status_code, r.json()["scan_ignores_pool"]) == (200, True), r.text
    assert api.c.put(path, json={"description": "lan"}).json()["scan_ignores_pool"] is True
    r = api.c.put(path, json={"scan_ignores_pool": None})
    assert (r.status_code, code(r)) == (422, "field_not_nullable")

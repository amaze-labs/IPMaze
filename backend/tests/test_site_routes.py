"""What somebody kept to some sites (#742) may call, and what goes out."""

from __future__ import annotations

import json
import re
from collections import Counter
from urllib.parse import quote, unquote
from uuid import UUID, uuid4

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import event
from sqlmodel import Session, select

import models as m
import site_access
import site_answers
from api_errors import REGISTRY, api_error, template_fields
from dependencies import engine, get_context
from openapi_contract import _calls
from site_access import SiteAccess
from site_reach import KINDS, Reach, rows_of
from site_routes import ALLOWED
from tests.conftest import join, login, register
from tests.test_authorization_matrix import DEMO, _ids_for
from tests.test_token_workspaces import _events, _in, _said, _tenant

MARK = "zz-hidden"
REFUSED = (403, "site_access_route")

# What they can't call, and why. A new route is on one side or the other.
CLOSED = {
    "GET /api/export": "a part of a backup can't be restored safely",
    "POST /api/import": "it replaces the whole workspace",
    "GET /api/pages": "a page belongs to no site",
    "POST /api/pages": "a page belongs to no site",
    "GET /api/pages/{page_id}": "a page belongs to no site",
    "PUT /api/pages/{page_id}": "a page belongs to no site",
    "DELETE /api/pages/{page_id}": "a page belongs to no site",
    "PUT /api/wifi-vault": "it is the whole workspace's",
    "POST /api/wifi-vault/disable": "it is the whole workspace's",
    "POST /api/wifi-vault/reset": "it is the whole workspace's",
    "PUT /api/tenants/{tenant_id}": "administration",
    "DELETE /api/tenants/{tenant_id}": "administration",
    "GET /api/tenants/{tenant_id}/audit": "it names what they can't see",
    "GET /api/tenants/{tenant_id}/audit/actions": "it goes with the log",
    "POST /api/tenants/{tenant_id}/convert-to-personal": "administration",
    "GET /api/tenants/{tenant_id}/invitations": "who else is in the workspace",
    "POST /api/tenants/{tenant_id}/invitations": "administration",
    "DELETE /api/tenants/{tenant_id}/invitations/{invitation_id}": "administration",
    "PATCH /api/tenants/{tenant_id}/members/{member_user_id}": "administration",
    "PUT /api/tenants/{tenant_id}/mfa-policy": "administration",
    "PUT /api/tenants/{tenant_id}/owners/{member_user_id}": "administration",
    "DELETE /api/tenants/{tenant_id}/owners/{member_user_id}": "administration",
    "GET /api/tenants/{tenant_id}/tokens": "administration",
    "POST /api/tenants/{tenant_id}/tokens": "administration",
    "PATCH /api/tenants/{tenant_id}/tokens/{token_id}": "administration",
    "DELETE /api/tenants/{tenant_id}/tokens/{token_id}": "administration",
    "GET /api/tenants/{tenant_id}/tokens/{token_id}/addresses": "administration",
}

# The errors that name a record, or may: only their code is left.
WITHHELD_VALUES = set("""
    ap_clients_pinned_off_site ap_clients_pinned_wifi appliance_cabled appliance_cloud_port
    appliance_holds_vip appliance_kind_cloud appliance_virtual cloud_component_in_use cloud_network_invalid
    cloud_site_required cloud_subnet_outside host_has_port host_on_wifi host_runs_vms host_takes_poe
    in_line_in_use in_line_position_used
    integrated_ap_has_uplinks mesh_address_outside mesh_iface_exists mesh_iface_not_on_mesh
    mesh_member_address_taken mesh_router_listed_twice mesh_router_wrong_site network_ap_pinned_interface
    network_ap_pinned_interfaces network_gateway_recorded network_wifi_interface network_wifi_interfaces
    pages_full path_cable_only path_device_taken path_device_twice path_line_only path_position_missing
    path_position_required path_position_taken public_address_at_site public_address_on_appliance public_address_on_interface
    public_address_on_line public_address_on_port public_address_on_vip site_cloud_in_use
    subnet_address_outside subnet_exists uplink_over_air vip_held_by_routers vip_router_no_address
    vip_router_only way_out_invalid way_out_other_network wifi_network_interface wifi_network_interfaces
    wireless_uplink_loop
""".split())


def _routes(app) -> list[tuple[str, str, bool]]:
    """(method, path, whether it works on a workspace's records)."""
    out = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        scoped = get_context in _calls(route)
        if scoped or route.path_format.startswith("/api/tenants/{tenant_id}"):
            out += [(method, route.path_format, scoped) for method in sorted(route.methods - {"HEAD"})]
    return out


@pytest.fixture
def acme(user_client) -> str:
    return _tenant(user_client, "Acme Labs")


@pytest.fixture
def erin(make_client, user_client, acme):
    c = make_client()
    register(c, "erin")
    login(c, "erin")
    join(user_client, c, acme, "erin", "manager")
    c.headers["X-Tenant-ID"] = acme
    return c


@pytest.fixture
def keep(monkeypatch):
    """Keeps every member but an admin to these sites."""
    def _keep(*sites: UUID) -> None:
        monkeypatch.setattr(
            site_access, "access_of",
            lambda session, who: None if who.role == m.ROLE_ADMIN else SiteAccess(frozenset(sites)),
        )
    return _keep


@pytest.fixture
def demo(user_client, acme):
    r = user_client.post("/api/import", json=json.loads(DEMO.read_text()), headers=_in(acme))
    assert r.status_code == 200, r.text
    with Session(engine) as s:
        return {name: i for i, name in s.exec(select(m.Site.id, m.Site.name).where(m.Site.tenant_id == UUID(acme)))}


def test_every_route_is_allowed_or_closed(app):
    routes = {f"{method} {path}" for method, path, _ in _routes(app)}
    allowed = {f"{method} {path}" for path, methods in ALLOWED.items() for method in methods.split()}
    assert allowed & CLOSED.keys() == set()
    assert routes - allowed - CLOSED.keys() == set(), "decide: site_routes.py, or CLOSED here with a reason"
    assert (allowed | CLOSED.keys()) - routes == set(), "a route in the list is gone"


def test_what_is_closed_is_refused(app, erin, acme, keep):
    keep(uuid4())
    wrong = []
    for method, path, scoped in _routes(app):
        if f"{method} {path}" not in CLOSED:
            continue
        url = re.sub(r"\{[^}]+\}", str(uuid4()), path.replace("{tenant_id}", acme))
        said = _said(erin.request(method, url, json=None if method == "GET" else {}))
        # Administration says "admins only" first; never anything else.
        fine = said == REFUSED or (said[0] == 403 and not scoped) or (said[0] == 422 and not scoped)
        if not fine:
            wrong.append((method, path, said))
    assert wrong == []


def test_members_shows_only_their_own_row(erin, user_client, acme, keep):
    path = f"/api/tenants/{acme}/members"
    assert len(erin.get(path).json()) == 2
    keep()
    assert [x["username"] for x in erin.get(path).json()] == ["erin"]
    assert len(user_client.get(path).json()) == 2
    assert erin.get(f"/api/tenants/{acme}").json()["name"] == "Acme Labs"


def test_they_can_leave(erin, acme, keep):
    keep()
    me = erin.get("/api/users/me").json()["id"]
    assert erin.delete(f"/api/tenants/{acme}/members/{me}").status_code == 200


# --- what goes out ----------------------------------------------------------

_TEXTS = {
    "name", "hostname", "description", "note", "label", "ssid", "title", "body", "carrier",
    "model", "external_id", "client_version", "region", "zone", "speedtest_server",
}


def _mark_hidden(tenant: str, sites: frozenset[UUID]) -> set[str]:
    """Writes MARK in every text of every record hidden from `sites`, and
    returns what must not go out: their ids, and the addresses nobody visible has."""
    secrets, public = set(), set()
    with Session(engine) as s:
        reach = Reach(rows_of(s.connection, UUID(tenant)))
        for model, kind in KINDS.items():
            if kind.of is not None:
                continue
            for row in s.exec(select(model).where(model.tenant_id == UUID(tenant))).all():
                addresses = {str(v) for k in ("ip", "management_ip", "subnet", "gateway", "mac", "address", "overlay_ip")
                             if (v := getattr(row, k, None))}
                if reach.sees(model, row.id, sites):
                    public |= addresses | {str(row.id)}
                    continue
                secrets |= addresses | {str(row.id)}
                for column in _TEXTS & set(row.__table__.columns.keys()):
                    if getattr(row, column) is not None:
                        setattr(row, column, f"{MARK} {uuid4().hex[:8]}")
                        s.add(row)
        s.commit()
    return secrets - public


# What an access without the passwords, and a limited token, can't ask.
LEFT_OUT = ("wifi_passwords_hidden", "limited_token_route")


def _reads(app, tenant: str, sites: frozenset[UUID], answer) -> list[tuple[str, str]]:
    """(path, text) of every GET of a workspace; where it takes a record, on
    some they see and some they don't."""
    with Session(engine) as s:
        visible = Reach(rows_of(s.connection, UUID(tenant))).visible(sites)
    out = []
    for method, path, scoped in _routes(app):
        if method != "GET" or not scoped or f"GET {path}" in CLOSED:
            continue
        names = tuple(re.findall(r"\{(\w+)\}", path))
        urls, seen = [path], [path]
        if path.startswith("/api/inventory/"):
            seen = visible[m.Label]
            with Session(engine) as s:
                labels = s.exec(select(m.Label.name).where(m.Label.tenant_id == UUID(tenant))).all()
            urls = [f"{path}?label={quote(x)}" for x in labels]
        if path == "/api/search/choices":
            about = {"interface": ("interface_id", m.Interface), "appliance": ("interface_id", m.Interface),
                     "uplink": ("appliance_id", m.NetworkAppliance), "bridge": ("interface_id", m.Interface),
                     "bond": ("bond_id", m.Bond), "mesh_peer": ("site_id", m.Site)}
            urls = [f"{path}?purpose={x}&all=true&limit=50" for x in ("host", "node", "record", "address_holder")]
            urls += [f"{path}?purpose={x}&all=true&limit=50&{name}={i}" for x, (name, model) in about.items()
                     for i in list(visible[model])[:3]]
        if names:
            model = {"site_id": m.Site, "network_id": m.Network, "host_id": m.Host, "interface_id": m.Interface,
                     "vip_id": m.Vip, "cluster_id": m.Cluster, "label_id": m.Label, "wifi_id": m.Wifi,
                     "appliance_id": m.NetworkAppliance, "bond_id": m.Bond, "vpn_id": m.SiteVpn,
                     "overlay_id": m.Overlay, "address_id": m.PublicAddress, "device_id": m.InLineDevice}[names[0]]
            assert len(names) == 1, path
            with Session(engine) as s:
                ids = s.exec(select(model.id).where(model.tenant_id == UUID(tenant))).all()
            assert ids, path
            seen = [i for i in ids if i in visible[model]]
            some = seen[:4] + [i for i in ids if i not in visible[model]][:2]
            urls = [path.replace("{%s}" % names[0], str(i)) for i in some]
        answered = set()
        for url in urls:
            r = answer(url)
            answered.add(r.status_code)
            if r.status_code == 403 and r.json()["code"] in LEFT_OUT:
                continue
            assert r.status_code in (200, 404, 409, 422), (url, r.text)
            asked = unquote(url.partition("=")[2])  # said back, when it isn't found
            out.append((path, r.text.replace(asked, "") if asked else r.text))
        # A read that only ever fails would pass every test below.
        assert answered & {200, 403} or not seen, (path, answered)
    return out


def test_no_read_has_a_hidden_id(app, erin, acme, demo, keep):
    """The demo, held to each of its sites in turn."""
    leaks, texts = [], 0
    for name, site in demo.items():
        keep(site)
        with Session(engine) as s:
            visible = Reach(rows_of(s.connection, UUID(acme))).visible(frozenset({site}))
            hidden = {str(i) for model, kind in KINDS.items() if kind.of is None
                      for i in s.exec(select(model.id).where(model.tenant_id == UUID(acme))).all()
                      if i not in visible[model]}
        for path, text in _reads(app, acme, frozenset({site}), erin.get):
            texts += 1
            found = sorted(i for i in hidden if i in text)
            if found:
                leaks.append((name, path, found[:3]))
    assert leaks == []
    assert texts > 100


def test_no_read_says_anything_hidden(app, erin, acme, demo, keep):
    """Every text and address of every record at another site."""
    leaks = []
    site = next(iter(demo.values()))
    keep(site)
    secrets = _mark_hidden(acme, frozenset({site}))
    assert len(secrets) > 100
    for path, text in _reads(app, acme, frozenset({site}), erin.get):
        words = {w for w in secrets if w in text and re.search(rf"(?<![\w.:]){re.escape(w)}(?![\w.:])", text)}
        if MARK in text or words:
            leaks.append((path, sorted(words)[:3] or text[max(0, text.index(MARK) - 80):][:120]))
    assert leaks == []


def _also_on(site: UUID, far: UUID) -> set[str]:
    """Hosts of `site` with an address on `far`, a network of another site, or
    on a mesh, in every way a read shows one: first in the host's order (SSH,
    the inventories), at the end of a cable, on a bond's device, on the air,
    next to a public address. Returns those addresses."""
    with Session(engine) as s:
        here = s.exec(select(m.Network).where(m.Network.site_id == site, m.Network.kind != "mesh")).first()
        mine = {"user_id": here.user_id, "tenant_id": here.tenant_id}
        mesh = m.Network(subnet="10.99.0.0/24", kind="mesh", **mine)
        label = m.Label(name="also-far", **mine)
        wifi = m.Wifi(ssid="also-far", **mine)
        box = m.NetworkAppliance(name="sw-also", kind="switch", site_id=site, **mine)
        ap = m.NetworkAppliance(name="ap-also", kind="ap", site_id=site, **mine)
        s.add_all([mesh, label, wifi, box, ap])
        s.flush()
        s.add_all([m.ApplianceWifi(appliance_id=ap.id, wifi_id=wifi.id),
                   m.NetworkWifi(network_id=here.id, wifi_id=wifi.id)])
        ips = set()
        for n, network_id in enumerate((far, mesh.id)):
            host = m.Host(hostname=f"also-{n}", kind="physical", role="server", ssh_options="User admin", **mine)
            s.add(host)
            s.flush()
            s.add(m.HostLabel(host_id=host.id, label_id=label.id))
            bond = m.Bond(name="bond0", host_id=host.id, **mine)
            ports = [m.AppliancePort(appliance_id=box.id, number=2 * n + i, **mine) for i in (1, 2)]
            s.add_all([bond, *ports])
            s.flush()

            def nic(name, position, **more):
                ip = f"10.99.{n}.{position + 1}"
                ips.add(ip)
                i = m.Interface(host_id=host.id, name=name, position=position, network_id=network_id, ip=ip,
                                addressing="static", **more, **mine)
                s.add(i)
                s.flush()
                return i

            cabled = nic("far0", 0)
            nic("bond0", 1, represents_bond_id=bond.id)
            air = nic("wlan0", 2, wifi_id=wifi.id)
            member = m.Interface(host_id=host.id, name="eth1", position=4, bond_id=bond.id, bond_order=0,
                                 addressing="none", **mine)
            s.add_all([member, m.Interface(host_id=host.id, name="lan", position=3, network_id=here.id,
                                           addressing="dhcp", **mine)])
            s.flush()
            s.add_all([m.InterfaceWifiAp(interface_id=air.id, appliance_id=ap.id),
                       m.ApplianceLink(port_id=ports[0].id, peer_interface_id=cabled.id, **mine),
                       m.ApplianceLink(port_id=ports[1].id, peer_interface_id=member.id, **mine),
                       m.PublicAddress(address=f"198.51.100.{n + 1}", site_id=site, interface_id=cabled.id, **mine)])
        s.commit()
    return ips


def test_no_read_says_an_address_on_a_hidden_network(app, erin, user_client, acme, demo, keep):
    """An interface is theirs to see with its host, its network may not be."""
    site, other = list(demo.values())[:2]
    with Session(engine) as s:
        far = s.exec(select(m.Network.id).where(m.Network.site_id == other, m.Network.kind != "mesh")).first()
    ips = _also_on(site, far)

    def said(answer) -> dict[str, set[str]]:
        found = {}
        for path, text in _reads(app, acme, frozenset({site}), answer):
            if words := {ip for ip in ips if re.search(rf"(?<![\w.:]){re.escape(ip)}(?![\w.:])", text)}:
                found[path] = words
        return found

    everywhere = said(lambda url: user_client.get(url, headers=_in(acme)))
    # The reads that have them, or the rest would prove nothing.
    assert {"/api/hosts/overview", "/api/appliances/overview", "/api/interfaces", "/api/inventory/ssh-config",
            "/api/inventory/ansible"} <= everywhere.keys()
    keep(site)
    assert said(erin.get) == {}
    hosts = {h["hostname"]: h for h in erin.get("/api/hosts/overview").json()}
    # On another site's network the interface is that site's; on a mesh, the host's.
    assert not any(i["name"] == "far0" for h in hosts.values() if h["hostname"] == "also-0" for i in h["interfaces"])
    far0 = next(i for i in hosts["also-1"]["interfaces"] if i["name"] == "far0")
    assert far0["ip"] is None and far0["_withheld"] == ["ip", "network"]
    assert hosts["also-1"]["ssh"]["command"] is None
    [box] = [a for a in erin.get("/api/appliances/overview").json() if a["name"] == "sw-also"]
    for port in box["ports"][2:]:
        withheld = "interface_ip" if port["number"] % 2 else "bond_ip"
        assert port["peer"][withheld] is None and port["peer"]["_withheld"] == [withheld]


def test_no_read_has_a_wifi_password(app, erin, acme, demo, keep, monkeypatch):
    with Session(engine) as s:
        passwords = {p for p in s.exec(select(m.Wifi.password).where(m.Wifi.tenant_id == UUID(acme))) if p}
    assert len(passwords) > 2
    sites = frozenset(demo.values())

    def found() -> set[str]:
        texts = [text for _, text in _reads(app, acme, sites, erin.get)]
        return {p for p in passwords for text in texts if p in text}

    keep(*sites)
    assert found() == set()
    monkeypatch.setattr(site_access, "access_of", lambda session, who: SiteAccess(sites, wifi_passwords=True))
    assert found() == passwords  # they are looked for in the right places


def _withheld(value) -> Counter:
    """How many times each field is said to be withheld, anywhere in an answer."""
    if isinstance(value, list):
        return sum(map(_withheld, value), Counter())
    if not isinstance(value, dict):
        return Counter()
    return sum(map(_withheld, value.values()), Counter(value.get("_withheld", ())))


def test_limits_keep_what_the_sites_withheld(app, erin, user_client, acme, demo, keep):
    """A token whose limits show everything, held to a site: what the site
    left out is still said, never shown as not recorded."""
    from token_limits import AREAS, ROUTES

    limits = {"areas": {area: {"show": list(props)} for area, props in AREAS.items()}}
    tokens = [user_client.post(
        f"/api/tenants/{acme}/tokens", json={"name": "script", "role": "viewer", "limits": x},
    ).json()["token"] for x in (None, limits)]

    def answer(url, token):
        # Alice's client has a cookie: a token is a client of its own.
        return erin.get(url, headers={"Authorization": f"Bearer {token}"})

    site = demo["Office"]  # it has Wi-Fis, and VPNs to two other sites
    keep(site)
    plain, limited = (
        [(path, text) for path, text in _reads(app, acme, frozenset({site}), lambda url: answer(url, t))
         if path in ROUTES and ROUTES[path].shape]
        for t in tokens
    )
    assert [path for path, _ in plain] == [path for path, _ in limited]
    wrong, said = [], set()
    for (path, a), (_, b) in zip(plain, limited):
        before, after = _withheld(json.loads(a)), _withheld(json.loads(b))
        said |= before.keys()
        if lost := before - after or after["_withheld"]:
            wrong.append((path, lost))
    assert wrong == []
    assert {"password", "site_a_id", "peer_site_id"} <= said


def test_a_hidden_far_end_is_said_not_left_out(erin, user_client, acme, keep):
    def post(path, **body):
        r = user_client.post(path, json=body, headers=_in(acme))
        assert r.status_code == 201, r.text
        return r.json()

    here, there = (post("/api/sites", name=n)["id"] for n in ("milan", "rome"))
    switch, other = (post("/api/appliances", kind="switch", name=f"sw-{i}", site_id=x)["id"]
                     for i, x in enumerate((here, there)))
    ports = [post(f"/api/appliances/{x}/ports", number=1)["id"] for x in (switch, other)]
    r = user_client.post(
        f"/api/appliances/{switch}/ports/{ports[0]}/link", json={"peer_port_id": ports[1]}, headers=_in(acme),
    )
    assert r.status_code == 201, r.text
    vpn = post("/api/site-vpns", site_a_id=here, site_b_id=there, ip_a="10.255.0.1", ip_b="10.255.0.2")
    keep(UUID(here))
    [port] = erin.get("/api/appliances/overview").json()[0]["ports"]
    assert port["peer"] is None and port["_withheld"] == ["peer"]
    [link] = erin.get("/api/appliance-links").json()
    assert {link["port_id"], link["peer_port_id"]} == {ports[0], None} and link["_withheld"] == ["peer_port_id"]
    [seen] = erin.get("/api/site-vpns").json()
    assert (seen["id"], seen["ip_a"]) == (vpn["id"], "10.255.0.1")
    assert seen["site_b_id"] is None and seen["ip_b"] is None and seen["_withheld"] == ["ip_b", "site_b_id"]
    [ref] = erin.get("/api/sites/overview").json()[0]["vpns"]
    assert ref["peer_site_id"] is None and ref["peer_ip"] is None
    hidden = erin.get(f"/api/appliances/{other}")
    assert hidden.json() == erin.get(f"/api/appliances/{uuid4()}").json() and hidden.status_code == 404


def test_an_answer_before_the_sites_are_known_never_leaves(erin, keep, monkeypatch):
    keep(uuid4())

    def broken(*args):
        raise ValueError("no")

    monkeypatch.setattr(site_access, "Reach", broken)
    with pytest.raises(ValueError):  # a 500, as the test client says it
        erin.get("/api/sites")
    with pytest.raises(RuntimeError):
        site_answers.site_answer(200, "application/json", b"[]", None)


def test_who_sees_everything_has_the_same_answers_and_queries(app, user_client, acme, demo, monkeypatch):
    """`access_of` aside, nothing runs for them: no query, no pass over the answer."""
    monkeypatch.setattr(site_answers, "site_answer", None)
    monkeypatch.setattr(site_access, "Reach", None)
    monkeypatch.setattr(site_access, "with_loader_criteria", None)
    seen: list[str] = []
    listen = lambda *a: seen.append(a[2])  # noqa: E731
    event.listen(engine, "before_cursor_execute", listen)
    try:
        for path in ("/api/hosts/overview", "/api/topology", "/api/networks"):
            r = user_client.get(path, headers=_in(acme))
            assert r.status_code == 200 and "_withheld" not in r.text
    finally:
        event.remove(engine, "before_cursor_execute", listen)
    assert seen


# --- errors -----------------------------------------------------------------


def test_every_error_with_values_is_decided():
    named = {code for code, (_, template) in REGISTRY.items() if template_fields(template)}
    imports = {c for c in named if c.startswith("import_")}  # refused, whole
    lists = site_answers.KEEPS_VALUES, WITHHELD_VALUES | imports | {"details_withheld"}
    assert lists[0] & lists[1] == set()
    assert named - lists[0] - lists[1] == set(), "decide: KEEPS_VALUES, or WITHHELD_VALUES here"
    assert (lists[0] | lists[1]) - named == set()


def _body(code: str, status: int = 409, **params) -> bytes:
    error = api_error(code, status_code=status, **params)
    return json.dumps({"detail": error.detail, "code": error.code, "params": error.params}).encode()


def test_an_error_that_names_a_record_keeps_only_its_code():
    out = json.loads(site_answers.site_answer(
        409, "application/json", _body("subnet_exists", subnet="10.9.0.0/24", place="rome"), None))
    assert out["code"] == "details_withheld" and out["params"] == {"reason": "subnet_exists"}
    assert "rome" not in out["detail"] and "subnet_exists" in out["detail"]
    for same in (_body("host_not_found", 404), _body("site_color_invalid", 422, allowed="red")):
        assert site_answers.site_answer(409, "application/json", same, None) == same


def test_the_log_and_the_headers_name_nothing_hidden(erin, user_client, acme, demo, keep):
    first, second = list(demo.values())[:2]
    keep(first)
    secrets = _mark_hidden(acme, frozenset({first}))
    r = erin.put(f"/api/sites/{second}", json={"name": "x"})
    assert r.status_code == 404
    said = json.dumps(dict(r.headers)) + json.dumps(_events("http.request"), default=str)
    assert MARK not in said and not any(x in said for x in secrets - {str(second)})

"""A service token kept to some sites (#742), with its limits (#688) or without."""

from __future__ import annotations

import threading
from uuid import UUID

import pytest
from sqlmodel import Session

from db_lock import lock_row
from dependencies import engine
from models import Site, TenantToken, TenantTokenSite
from tests.test_access_end_date import _events, _new, _rows, _said, _workspace
from tests.test_site_members import UNKNOWN, _accept, _delete, _empty, _in, _invited, _limit, _named, _site

MILAN, ROME = "10.0.0.0/24", "10.1.0.0/24"


@pytest.fixture
def team(user_client):
    """alice, the owner of Acme Labs; two sites with a network each."""
    t = _workspace(user_client, "Acme Labs")
    sites = _site(user_client, t, "Milan"), _site(user_client, t, "Rome")
    for site, subnet in zip(sites, (MILAN, ROME)):
        body = {"subnet": subnet, "site_id": site, "description": "Office"}
        r = user_client.post("/api/networks", headers=_in(t), json=body)
        assert r.status_code == 201, r.text
    return t, user_client, *sites


def _post(admin, t: str, role: str = "viewer", **fields):
    return admin.post(f"/api/tenants/{t}/tokens", json={"name": "script", "role": role, **fields})


def _make(admin, t: str, role: str = "viewer", **fields) -> dict:
    r = _post(admin, t, role, **fields)
    assert r.status_code == 201, r.text
    return r.json()


def _patch(admin, t: str, made: dict, **fields):
    return admin.patch(f"/api/tenants/{t}/tokens/{made['id']}", json=fields)


def _call(make_client, made: dict, path: str = "/api/networks", method: str = "GET", **kw):
    return make_client().request(method, path, headers={"Authorization": f"Bearer {made['token']}"}, **kw)


def _subnets(make_client, made: dict) -> list[str]:
    r = _call(make_client, made)
    assert r.status_code == 200, r.text
    return sorted(n["subnet"] for n in r.json())


def test_kept_from_the_start_and_changed_later(team, make_client):
    t, alice, milan, rome = team
    made = _make(alice, t, sites=_limit(milan))
    assert made["sites"] == _limit(milan)
    assert _subnets(make_client, made) == [MILAN]
    assert _patch(alice, t, made, sites=_limit(rome, wifi=True)).json()["sites"] == _limit(rome, wifi=True)
    assert _subnets(make_client, made) == [ROME]
    [listed] = alice.get(f"/api/tenants/{t}/tokens").json()
    assert listed["sites"] == _limit(rome, wifi=True)
    # What isn't sent stays.
    r = _patch(alice, t, made, name="agent", role="manager").json()
    assert (r["name"], r["role"], r["sites"]) == ("agent", "manager", _limit(rome, wifi=True))
    assert _patch(alice, t, made, sites=None).json()["sites"] is None
    assert _subnets(make_client, made) == [MILAN, ROME] and _rows(TenantTokenSite) == []


def test_without_a_choice_it_works_as_before(team, make_client):
    t, alice, *_ = team
    made = _make(alice, t)
    assert made["sites"] is None and _subnets(make_client, made) == [MILAN, ROME]
    assert [e[3] for e in _events("tenant_token.create")] == [{"role": "viewer"}]


def test_the_sites_first_then_the_limits(team, make_client):
    t, alice, milan, _ = team
    limits = {"areas": {"networks": {"show": ["subnet"]}}}
    made = _make(alice, t, limits=limits, sites=_limit(milan))
    [row] = _call(make_client, made).json()
    assert row["subnet"] == MILAN and row["description"] is None and "description" in row["_withheld"]
    # Each is changed without the other.
    assert _patch(alice, t, made, limits=None).json()["sites"] == _limit(milan)
    assert _subnets(make_client, made) == [MILAN]


def test_a_manager_token_writes_only_there(team, make_client):
    t, alice, milan, rome = team
    made = _make(alice, t, "manager", sites=_limit(milan))
    net = {"subnet": "10.9.0.0/24"}
    assert _call(make_client, made, method="POST", json={**net, "site_id": milan}).status_code == 201
    assert _call(make_client, made, method="POST", json={**net, "site_id": rome}).status_code in (403, 404)
    assert _call(make_client, made, f"/api/sites/{rome}").status_code == 404


def test_the_agent_of_a_site_reports_to_it_alone(team, make_client):
    t, alice, milan, rome = team
    made = _make(alice, t, "manager", sites=_limit(milan))
    report = {"download_mbps": 100, "upload_mbps": 50, "latency_ms": 5}
    assert _call(make_client, made, f"/api/sites/{milan}/agent/report", "POST", json=report).status_code == 200
    assert _call(make_client, made, f"/api/sites/{rome}/agent/report", "POST", json=report).status_code == 404


def test_the_choice_is_checked(team):
    t, alice, milan, _ = team
    theirs = _site(alice, _workspace(alice, "Umbrella"), "Oslo")
    assert _empty(_post(alice, t, sites=_limit()))
    assert _said(_post(alice, t, sites=_limit(milan, theirs))) == UNKNOWN
    assert _rows(TenantToken) == []
    made = _make(alice, t, sites=_limit(milan))
    assert _empty(_patch(alice, t, made, sites=_limit()))
    assert _said(_patch(alice, t, made, sites=_limit(theirs))) == UNKNOWN
    assert alice.get(f"/api/tenants/{t}/tokens").json()[0]["sites"] == _limit(milan)


def test_no_site_left_is_nothing_never_everything(team, make_client):
    t, alice, milan, _ = team
    made = _make(alice, t, sites=_limit(milan))
    _delete(alice, t, milan)
    assert _subnets(make_client, made) == []
    assert _patch(alice, t, made, name="other").json()["sites"] == _limit()
    assert _subnets(make_client, made) == []


def test_the_log_says_the_sites(team):
    t, alice, milan, rome = team
    made = _make(alice, t, sites=_limit(milan))
    _patch(alice, t, made, sites=_limit(milan))  # nothing moved
    _patch(alice, t, made, sites=_limit(rome, wifi=True))
    _patch(alice, t, made, sites=None)
    one, other = _named((milan, "Milan")), _named((rome, "Rome"), wifi=True)
    assert [e[3] for e in _events("tenant_token.create")] == [{"role": "viewer", "sites": one}]
    assert [e[3] for e in _events("tenant_token.sites")] == [
        {"sites": other, "previous_sites": one}, {"sites": None, "previous_sites": other},
    ]


def test_two_saves_at_once_never_leave_half_a_choice(team, make_client):
    """One takes the limit off, having read the token before the other put it
    there: what is stored is the last one, whole."""
    t, alice, milan, _ = team
    made = _make(alice, t)
    out: dict = {}
    with Session(engine) as s:
        lock_row(s, TenantToken, UUID(made["id"]), key_share=True)
        thread = threading.Thread(target=lambda: out.update(r=_patch(alice, t, made, sites=None)))
        thread.start()
        thread.join(0.7)
        assert thread.is_alive(), "it did not wait for the other save"
        s.get(TenantToken, UUID(made["id"])).sites_only = True
        s.add(TenantTokenSite(token_id=UUID(made["id"]), site_id=UUID(milan)))
        s.commit()
    thread.join(20)
    assert out["r"].status_code == 200 and out["r"].json()["sites"] is None
    assert _subnets(make_client, made) == [MILAN, ROME] and _rows(TenantTokenSite) == []


def test_deleting_the_token_or_the_site_leaves_no_row(team):
    t, alice, milan, rome = team
    made = _make(alice, t, sites=_limit(milan, rome))
    _delete(alice, t, rome)
    assert [r.site_id for r in _rows(TenantTokenSite)] == [UUID(milan)]
    assert alice.delete(f"/api/tenants/{t}/tokens/{made['id']}").status_code == 200
    assert _rows(TenantTokenSite) == [] and len(_rows(Site)) == 1


def _preview(client, t: str, area: str, **body):
    return client.post("/api/token-limits/preview", headers=_in(t), json={"area": area, **body})


def test_the_preview_is_what_the_token_gets(team, make_client):
    t, alice, milan, rome = team
    [there] = [n["id"] for n in alice.get("/api/networks", headers=_in(t)).json() if n["site_id"] == rome]
    wifi = {"ssid": "office", "security": "WPA2", "password": "correct-horse", "network_ids": [there]}
    assert alice.post("/api/wifis", headers=_in(t), json=wifi).status_code == 201
    limits = {"areas": {"networks": {"show": ["subnet"]}, "wifis": {"show": ["ssid", "password"]}}}
    for sites in (_limit(milan), _limit(rome), _limit(rome, wifi=True)):
        for chosen in (None, limits):
            made = _make(alice, t, sites=sites, limits=chosen)
            for area in ("networks", "wifis", "sites"):
                r = _preview(alice, t, area, sites=sites, limits=chosen)
                assert r.status_code == 200, r.text
                got = _call(make_client, made, f"/api/{area}")
                rows = got.json() if got.status_code == 200 else []
                assert r.json()["record"] == (rows[0] if rows else None), (area, sites, chosen)
    shown = [_preview(alice, t, "wifis", sites=_limit(rome, wifi=on)).json()["record"] for on in (False, True)]
    assert [w["password"] for w in shown] == [None, "correct-horse"] and "password" in shown[0]["_withheld"]
    # A token whose last site was deleted.
    assert _preview(alice, t, "networks", sites=_limit()).json()["record"] is None


def test_the_preview_never_widens_what_the_caller_sees(team, make_client):
    """The sites are an admin's to choose; asked by somebody kept to one, they
    would stand in for their own."""
    t, alice, milan, rome = team
    carol = _new(make_client, "carol")
    _invited(alice, t, "carol", _limit(milan), "manager")
    _accept(carol)
    refused = _preview(carol, t, "networks", sites=_limit(rome))
    assert _said(refused) == (403, "admin_required") and ROME not in refused.text
    assert _preview(carol, t, "networks").json()["record"]["subnet"] == MILAN
    # Sites are a workspace's.
    assert alice.post("/api/token-limits/preview", json={"area": "networks", "sites": _limit(rome)}).status_code == 403


@pytest.mark.parametrize("holder", ["interface", "vip", "port", "cloud", "mesh"])
def test_a_public_address_held_from_a_site_out_of_sight_is_taken(team, make_client, holder):
    """The address is theirs to see by where it comes in, who has it by where
    that is (#784)."""
    t, alice, milan, rome = team

    def post(path: str, **body) -> dict:
        r = alice.post(f"/api/{path}", headers=_in(t), json=body)
        assert r.status_code in (200, 201), r.text
        return r.json()

    here = post("networks", subnet="198.51.100.24/29", site_id=milan)["id"]
    there = post("networks", subnet="10.5.0.0/24", site_id=rome)["id"]
    sites = _limit(milan)
    if holder == "vip":
        kind, has = "vip", {"vip_id": post("vips", hostname="far", ip="10.5.0.9", network_id=there)["id"]}
    elif holder == "port":
        router = post("appliances", name="far", kind="router", site_id=rome)["id"]
        kind, has = "appliance", {"port_id": post(f"appliances/{router}/ports", number=1, role="wan")["id"]}
    elif holder == "cloud":
        cloud = post("sites", name="Cloud", cloud=True)["id"]
        kind, has = "appliance", {"appliance_id": post("appliances", name="far", kind="natgw", site_id=cloud)["id"]}
    else:
        host = post("hosts", hostname="far", kind="physical", role="server")["id"]
        net = {"network_id": there, "ip": "10.5.0.9"}
        if holder == "mesh":
            mesh = post("overlays", name="mesh", provider="any", topology="mesh", subnet="10.99.0.0/24")
            net = {"network_id": mesh["network_id"], "ip": "10.99.0.9"}
            sites = _limit(milan, rome)  # a mesh is at no site, every one chosen or not
        kind, has = "host", {"interface_id": post("interfaces", host_id=host, name="far0", **net)["id"]}
    public = post("public-addresses", address="198.51.100.28", site_id=milan, **has)["id"]

    def row(answer) -> dict:
        assert answer.status_code == 200, answer.text
        [found] = [r for r in answer.json() if r["ip"] == "198.51.100.28"]
        return found

    path = f"/api/networks/{here}/addresses"
    assert (everywhere := row(alice.get(path, headers=_in(t))))["hostname"] == "far"
    made = _make(alice, t, sites=sites)
    told = row(_call(make_client, made, path))
    assert (told["kind"], told["public_address_id"]) == (kind, public) == (everywhere["kind"], public)
    assert told.pop("_withheld") == [{"host": "interface_id"}.get(kind, f"{kind}_id")]
    assert {k for k, v in told.items() if v} == {"ip", "kind", "public_address_id"}

    if holder == "mesh":  # the machine in sight, the mesh its interface is on still not
        post("interfaces", host_id=host, name="near0", network_id=here, ip="198.51.100.27")
        seen = row(_call(make_client, made, path))
        assert (seen["hostname"], seen["interface"], seen["host_id"]) == ("far", "far0", host)

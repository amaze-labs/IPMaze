"""Where a token is used from (#688): one row per token and address."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

import token_addresses
from models import TokenAddress
from tests.conftest import join, login, register

HOME, AWAY = "203.0.113.40", "198.51.100.7"


def _engine():
    from dependencies import engine

    return engine


def _rows() -> dict[str, TokenAddress]:
    with Session(_engine()) as s:
        return {r.ip: r for r in s.exec(select(TokenAddress)).all()}


def _move(ip: str, **ago) -> None:
    """As if the last call from `ip` had been that long ago."""
    with Session(_engine()) as s:
        row = s.exec(select(TokenAddress).where(TokenAddress.ip == ip)).one()
        row.last_seen_at -= timedelta(**ago)
        s.add(row)
        s.commit()


@pytest.fixture
def token(user_client):
    r = user_client.post("/api/users/me/api-tokens", json={"name": "scraper", "scope": "read"})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def call(app):
    def _call(token, ip, method="GET", path="/api/sites", **kw):
        with_ip = TestClient(app, client=(ip, 40000))
        return with_ip.request(method, path, headers={"Authorization": f"Bearer {token['token']}"}, **kw)

    return _call


def _listed(c, token) -> dict:
    return next(t for t in c.get("/api/users/me/api-tokens").json() if t["id"] == token["id"])


def _addresses(c, token) -> list[dict]:
    r = c.get(f"/api/users/me/api-tokens/{token['id']}/addresses")
    assert r.status_code == 200, r.text
    return r.json()


def test_two_addresses_in_the_same_minute_are_both_recorded(user_client, token, call):
    assert _listed(user_client, token)["last_used_from"] is None
    assert call(token, HOME).status_code == 200
    assert call(token, AWAY).status_code == 200
    assert [a["ip"] for a in _addresses(user_client, token)] == [AWAY, HOME]
    assert _listed(user_client, token)["last_used_from"] == AWAY


def test_the_same_address_is_written_at_most_once_a_minute(token, call):
    call(token, HOME)
    first = _rows()[HOME]
    call(token, HOME)
    assert _rows()[HOME].last_seen_at == first.last_seen_at
    _move(HOME, minutes=2)
    call(token, HOME)
    again = _rows()[HOME]
    assert again.last_seen_at >= first.last_seen_at and again.first_seen_at == first.first_seen_at


def test_a_refused_call_counts(token, call):
    assert call(token, AWAY, "POST", json={"name": "site-a"}).status_code == 403
    assert set(_rows()) == {AWAY}


def test_an_unknown_token_leaves_nothing(token, call):
    assert call({"token": "ipmz_nope"}, AWAY).status_code == 401
    assert _rows() == {}


@pytest.mark.parametrize("seen, stored", [
    ("::ffff:203.0.113.40", HOME), ("2001:DB8:0::1", "2001:db8::1"), ("fe80::1%eth0", "fe80::1"),
    ("unknown", None),
])
def test_one_way_to_write_an_address(token, call, seen, stored):
    assert call(token, seen).status_code == 200
    assert list(_rows()) == ([stored] if stored else [])


def test_the_one_unused_for_longest_goes_first(token, call, monkeypatch):
    monkeypatch.setattr(token_addresses, "MAX_ADDRESSES", 2)
    call(token, HOME)
    call(token, AWAY)
    _move(AWAY, minutes=5)
    call(token, "192.0.2.9")
    assert set(_rows()) == {HOME, "192.0.2.9"}


def test_one_network_does_not_push_the_others_out(token, call, monkeypatch):
    monkeypatch.setattr(token_addresses, "MAX_ADDRESSES", 3)
    call(token, "203.0.113.40")
    _move("203.0.113.40", days=9)
    for i in range(1, 6):
        call(token, f"2001:db8:0:{i}::1")
    assert _rows().keys() == {"203.0.113.40", "2001:db8:0:4::1", "2001:db8:0:5::1"}


def test_kept_as_long_as_the_audit_log(user_client, token, call):
    from audit import prune_audit

    call(token, HOME)
    call(token, AWAY)
    _move(HOME, days=91)
    # Not shown any more, and gone at the next cleaning of the audit log.
    assert [a["ip"] for a in _addresses(user_client, token)] == [AWAY]
    with Session(_engine()) as s:
        prune_audit(s)
        s.commit()
    assert set(_rows()) == {AWAY}


def test_a_new_address_clears_the_tokens_old_ones(token, call):
    call(token, HOME)
    _move(HOME, days=91)
    call(token, AWAY)
    assert set(_rows()) == {AWAY}


def test_they_go_with_the_token(user_client, token, call):
    call(token, HOME)
    assert user_client.delete(f"/api/users/me/api-tokens/{token['id']}").status_code == 200
    assert _rows() == {}


def test_two_first_calls_at_once(token):
    """Both find no row for the address: the second one is not an error."""
    from models import UserApiToken

    with Session(_engine()) as s:
        tok = s.get(UserApiToken, UUID(token["id"]))
        now = datetime.now(timezone.utc)
        for later in (0, 1):
            token_addresses.write(s, tok, HOME, now + timedelta(seconds=later))
            s.commit()
    row = _rows()[HOME]
    assert row.last_seen_at - row.first_seen_at == timedelta(seconds=1)


def _matches(c, token) -> dict[str, list[tuple[str, str]]]:
    return {a["ip"]: [(m["kind"], m["name"]) for m in a["matches"]] for a in _addresses(c, token)}


def test_whose_an_address_is(api, token, call):
    site = api.site("site-a")
    net = api.network(site["id"], "10.20.0.0/24")
    host = api.host("nas-01")
    api.interface(host["id"], "eth0", network_id=net["id"], ip="10.20.0.5")
    api._post("/api/vips", {"hostname": "vip-web", "network_id": net["id"], "ip": "10.20.0.6"})
    router = api._post("/api/appliances", {
        "site_id": site["id"], "name": "gw-01", "kind": "router", "port_count": 1,
        "management_network_id": net["id"], "management_ip": "10.20.0.1",
    })
    dmz = api.network(site["id"], "10.30.0.0/24")
    r = api.c.put(f"/api/appliances/{router['id']}", json={
        "addresses": [{"network_id": dmz["id"], "ip": "10.30.0.1"}],
    })
    assert r.status_code == 200, r.text
    api._post("/api/public-addresses", {"address": HOME, "site_id": site["id"]})
    api._post("/api/public-addresses", {"address": "198.51.100.0/29", "site_id": site["id"]})
    for ip in ("10.20.0.5", "10.20.0.6", "10.20.0.1", "10.30.0.1", HOME, "198.51.100.3", "192.0.2.1"):
        call(token, ip)
    assert _matches(api.c, token) == {
        "10.20.0.5": [("host", "nas-01")],
        "10.20.0.6": [("vip", "vip-web")],
        "10.20.0.1": [("appliance", "gw-01")],
        "10.30.0.1": [("appliance", "gw-01")],
        HOME: [("site", "site-a")],
        "198.51.100.3": [("site", "site-a")],
        "192.0.2.1": [],
    }


def test_a_public_address_is_its_machines(api, token, call):
    site = api.site("site-a")
    net = api.network(site["id"], "10.20.0.0/24")
    nic = api.interface(
        api.host("nas-01")["id"], "eth0", network_id=net["id"], ip="10.20.0.5", public_addresses=[HOME],
    )
    assert nic["public_addresses"] == [HOME]
    call(token, HOME)
    assert _matches(api.c, token) == {HOME: [("host", "nas-01")]}


def test_the_same_private_address_at_two_sites(api, token, call):
    for name, subnet in (("site-a", "10.20.0.0/24"), ("site-b", "10.20.0.0/16")):
        net = api.network(api.site(name)["id"], subnet)
        api.interface(api.host(f"nas-{name}")["id"], "eth0", network_id=net["id"], ip="10.20.0.5")
    call(token, "10.20.0.5")
    assert _matches(api.c, token) == {"10.20.0.5": [("host", "nas-site-a"), ("host", "nas-site-b")]}


# ------------------------------------------------------------- who sees them


@pytest.fixture
def workspace(user_client):
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()
    r = user_client.post(f"/api/tenants/{tenant['id']}/tokens", json={"name": "prom", "role": "manager"})
    assert r.status_code == 201, r.text
    return tenant["id"], r.json()


def test_the_admins_of_a_workspace_see_its_tokens(user_client, make_client, workspace, call):
    tenant_id, made = workspace
    assert call(made, HOME).status_code == 200
    path = f"/api/tenants/{tenant_id}/tokens/{made['id']}/addresses"
    assert [a["ip"] for a in user_client.get(path).json()] == [HOME]
    (listed,) = user_client.get(f"/api/tenants/{tenant_id}/tokens").json()
    assert listed["last_used_from"] == HOME

    member = make_client()
    register(member, "bob")
    login(member, "bob")
    assert member.get(path).status_code in (403, 404)
    join(user_client, member, tenant_id, "bob", "manager")
    assert member.get(path).status_code == 403
    assert call(made, HOME, path=path).status_code == 401


def test_a_records_name_never_comes_from_another_scope(api, workspace, call):
    """The owner's personal records say nothing in a workspace's list."""
    tenant_id, made = workspace
    net = api.network(api.site("site-a")["id"], "10.20.0.0/24")
    api.interface(api.host("nas-01")["id"], "eth0", network_id=net["id"], ip="10.20.0.5")
    call(made, "10.20.0.5")
    (row,) = api.c.get(f"/api/tenants/{tenant_id}/tokens/{made['id']}/addresses").json()
    assert row["matches"] == []


def test_a_personal_tokens_are_its_owners(user_client, make_client, token, call):
    path = f"/api/users/me/api-tokens/{token['id']}/addresses"
    other = make_client()
    register(other, "bob")
    login(other, "bob")
    assert other.get(path).status_code == 404
    assert call(token, HOME, path=path).status_code == 403

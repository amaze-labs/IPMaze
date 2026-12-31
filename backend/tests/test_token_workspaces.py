"""Personal API tokens kept to some workspaces (#741)."""

from __future__ import annotations

import re
from uuid import UUID, uuid4

import pytest
from fastapi.routing import APIRoute
from sqlmodel import Session, select

from dependencies import SITE_OWNED_ROUTES, engine, get_context, verify_jwt
from models import AuditEvent, Tenant, TenantMembership, UserApiToken, UserApiTokenWorkspace
from openapi_contract import _calls
from tests.conftest import join, login, register
from tests.test_concurrent_writes import _while_another_writes

TOKENS = "/api/users/me/api-tokens"
SITE = {"name": "site-a", "latitude": 45.0, "longitude": 9.0}
REPORT = {"public_ip": "192.0.2.7", "download_mbps": 100, "upload_mbps": 50, "latency_ms": 5}
OUTSIDE = (403, "token_workspace_not_allowed")


def _said(r) -> tuple[int, str | None]:
    return r.status_code, r.json().get("code") if r.status_code >= 400 else None


def _tenant(client, name: str) -> str:
    r = client.post("/api/tenants", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _make(client, *tenants: str, personal: bool = False, **fields) -> dict:
    r = client.post(TOKENS, json={
        "name": "script", "scope": "read-write",
        "workspaces": {"personal": personal, "tenant_ids": list(tenants)}, **fields,
    })
    assert r.status_code == 201, r.text
    return r.json()


def _in(tenant: str | None) -> dict[str, str]:
    return {"X-Tenant-ID": tenant} if tenant else {}


def _listed(client) -> dict:
    return {t["id"]: t["workspaces"] for t in client.get(TOKENS).json()}


def _events(action: str) -> list[dict]:
    with Session(engine) as s:
        return [e.event_metadata for e in s.exec(select(AuditEvent).where(AuditEvent.action == action)).all()]


@pytest.fixture
def as_token(make_client):
    def _as(made: dict):
        c = make_client()
        c.headers["Authorization"] = f"Bearer {made['token']}"
        return c
    return _as


@pytest.fixture
def acme(user_client) -> str:
    return _tenant(user_client, "Acme Labs")


@pytest.fixture
def other(user_client) -> str:
    return _tenant(user_client, "Beta Works")


@pytest.fixture
def bob(make_client):
    c = make_client()
    register(c, "bob")
    login(c, "bob")
    return c


# --- where it works ---------------------------------------------------------


def test_every_combination_of_list_and_workspace(user_client, as_token, acme, other):
    places = {None, acme, other}
    for kept in ({None}, {acme}, {acme, other}, {None, other}, places):
        c = as_token(_make(user_client, *(kept - {None}), personal=None in kept))
        for place in places:
            expected = (200, None) if place in kept else OUTSIDE
            assert _said(c.get("/api/sites", headers=_in(place))) == expected, (kept, place)
            expected = (201, None) if place in kept else OUTSIDE
            assert _said(c.post("/api/sites", json={**SITE, "name": str(uuid4())}, headers=_in(place))) == expected


def test_a_token_with_no_list_works_everywhere_and_in_what_comes_later(user_client, as_token, acme):
    made = user_client.post(TOKENS, json={"name": "all", "scope": "read"}).json()
    explicit = user_client.post(TOKENS, json={"name": "null", "scope": "read", "workspaces": None}).json()
    later = _tenant(user_client, "Later")
    for token in (made, explicit):
        assert token["workspaces"] is None
        for place in (None, acme, later):
            assert as_token(token).get("/api/sites", headers=_in(place)).status_code == 200


def test_a_kept_token_is_not_in_a_workspace_that_comes_later(user_client, as_token, acme):
    c = as_token(_make(user_client, acme, personal=True))
    later = _tenant(user_client, "Later")
    assert _said(c.get("/api/sites", headers=_in(later))) == OUTSIDE


def test_every_route_with_a_scope_refuses_a_kept_token_outside(user_client, as_token, acme, other):
    """All of them, one added later too: they share `get_context`."""
    c = as_token(_make(user_client, acme))
    wrong, seen = [], 0
    for route in user_client.app.routes:
        if not isinstance(route, APIRoute) or get_context not in _calls(route):
            continue
        for method in route.methods - {"HEAD"}:
            if (method, route.path) in SITE_OWNED_ROUTES:
                continue
            seen += 1
            url = re.sub(r"\{[^}]+\}", str(uuid4()), route.path)
            for place in (None, other):
                said = _said(c.request(method, url, json=None if method == "GET" else {}, headers=_in(place)))
                if said != OUTSIDE:
                    wrong.append((method, route.path, place, said))
    assert wrong == []
    assert seen > 100


def test_a_tenant_outside_the_list_answers_like_one_that_does_not_exist(user_client, as_token, bob, acme):
    c = as_token(_make(user_client, acme))
    for place in (str(uuid4()), _tenant(bob, "Not hers")):
        assert _said(c.get("/api/sites", headers=_in(place))) == OUTSIDE
        assert _said(c.get(f"/api/tenants/{place}")) == OUTSIDE


# --- routes that only ask who the person is ---------------------------------

BROWSER_ONLY = {
    "account_delete_browser_only", "account_sign_in_browser_only", "api_tokens_browser_only",
    "invitation_browser_only", "mfa_browser_only", "passkey_browser_only", "workspace_admin_browser_only",
}
# What answers a kept token something else than a refusal for being a token or
# for being outside its list, when called on a workspace outside it. A new
# route that takes `verify_jwt` alone fails the test below: if it is about a
# workspace, it must ask `refuse_outside` (or `refuse_kept`), not be added here.
DECIDED = {
    ("GET", "/api/tenants"): "only the ones in the list",
    ("GET", "/api/token-limits"): "the same for everybody",
    ("GET", "/api/ui/links"): "the same for everybody",
    ("PUT", "/api/users/{user_id:uuid}"): "the default workspace is checked when it changes",
    # Refused inside, after the body or the instance's settings.
    ("POST", "/api/tenants"): "any kept token",
    ("POST", "/api/invitations/link/accept"): "browser only",
    ("POST", "/api/users/me/password"): "browser only",
    ("POST", "/api/users/me/api-tokens"): "browser only",
    ("POST", "/api/users/me/deletion/proof"): "browser only",
    ("POST", "/api/users/me/mfa/enable"): "browser only",
    ("POST", "/api/users/me/passkeys"): "browser only",
    ("PATCH", "/api/users/me/passkeys/{passkey_id:uuid}"): "browser only",
    ("POST", "/api/users/me/email-confirmation"): "browser only",
    ("DELETE", "/api/users/me/email-confirmation"): "browser only",
}


def test_every_route_without_a_scope_is_decided(user_client, as_token, acme, other):
    c = as_token(_make(user_client, acme))
    undecided, met = [], set()
    for route in user_client.app.routes:
        if not isinstance(route, APIRoute):
            continue
        calls = _calls(route)
        if verify_jwt not in calls or get_context in calls:
            continue
        for method in route.methods - {"HEAD"}:
            url = re.sub(r"\{[^}]+\}", str(uuid4()), route.path.replace("{tenant_id}", other))
            status, code = _said(c.request(method, url, json=None if method == "GET" else {}))
            if (method, route.path) in DECIDED:
                met.add((method, route.path))
            elif status != 403 or code not in BROWSER_ONLY | {OUTSIDE[1]}:
                undecided.append((method, route.path, status, code))
    assert undecided == []
    assert met == set(DECIDED), "a route in the list is gone"


@pytest.mark.parametrize("method,path,body", [
    ("POST", "/api/invitations/link/accept", {"token": "x"}),
    ("POST", "/api/users/me/password", {"old_password": "x", "new_password": "a-long-enough-password"}),
    ("POST", TOKENS, {"name": "x", "scope": "read"}),
    ("POST", "/api/users/me/deletion/proof", {"password": "x"}),
    ("POST", "/api/users/me/mfa/enable", {"code": "123456"}),
])
def test_what_is_browser_only_stays_so(user_client, as_token, acme, method, path, body):
    status, code = _said(as_token(_make(user_client, acme)).request(method, path, json=body))
    assert status == 403 and code in BROWSER_ONLY


def test_the_tenant_itself_is_reached_only_in_the_list(user_client, as_token, acme, other):
    c = as_token(_make(user_client, acme))
    assert [t["id"] for t in c.get("/api/tenants").json()] == [acme]
    for rest in ("", "/members", "/invitations", "/audit", "/audit/actions"):
        assert c.get(f"/api/tenants/{acme}{rest}").status_code == 200, rest
        assert _said(c.get(f"/api/tenants/{other}{rest}")) == OUTSIDE, rest
    assert c.put(f"/api/tenants/{acme}", json={"name": "Acme"}).status_code == 200
    assert _said(c.put(f"/api/tenants/{other}", json={"name": "x"})) == OUTSIDE
    assert as_token(_make(user_client, personal=True)).get("/api/tenants").json() == []


def test_the_audit_log_leaves_out_the_events_of_the_account(user_client, as_token, acme):
    """An admin also sees their own account's events there: a token kept to
    the tenant has no business with them."""
    kept = as_token(_make(user_client, acme))
    every = as_token(user_client.post(TOKENS, json={"name": "all", "scope": "read"}).json())
    url = f"/api/tenants/{acme}/audit"
    assert user_client.put(f"/api/tenants/{acme}", json={"name": "Acme"}).status_code == 200
    assert "user.api_token.create" in every.get(url).text
    assert "user.api_token.create" in every.get(f"{url}/actions").text
    seen = {e["action"] for e in kept.get(url).json()["items"]}
    assert seen and not {a for a in seen if a.startswith("user.")}
    assert set(kept.get(f"{url}/actions").json()) == seen


def test_a_kept_token_neither_opens_a_workspace_nor_sees_invitations(user_client, as_token, bob, acme):
    beta = _tenant(bob, "Beta")
    bob.post(f"/api/tenants/{beta}/invitations", json={"identifier": "alice", "role": "viewer"})
    invitation = user_client.get("/api/invitations").json()[0]["id"]
    c = as_token(_make(user_client, acme, personal=True))
    assert _said(c.post("/api/tenants", json={"name": "New"})) == OUTSIDE
    assert _said(c.get("/api/invitations")) == OUTSIDE
    assert _said(c.post(f"/api/invitations/{invitation}/decline")) == OUTSIDE
    every = as_token(user_client.post(TOKENS, json={"name": "all", "scope": "read-write"}).json())
    assert len(every.get("/api/invitations").json()) == 1
    assert every.post(f"/api/invitations/{invitation}/decline").status_code in (200, 204)
    assert every.post("/api/tenants", json={"name": "New"}).status_code == 201


def test_the_default_workspace_moves_only_inside_the_list(user_client, as_token, acme, other):
    me = user_client.get("/api/users/me").json()["id"]
    url = f"/api/users/{me}"

    def default(client, value):
        return _said(client.put(url, json={"default_tenant_id": value}))

    c = as_token(_make(user_client, acme))
    assert default(user_client, other) == (200, None)
    assert default(c, other) == (200, None)  # as it is: nothing changes
    assert default(c, None) == OUTSIDE
    assert default(c, acme) == (200, None)
    assert default(c, other) == OUTSIDE
    assert user_client.get("/api/users/me").json()["default_tenant_id"] == acme
    assert default(as_token(_make(user_client, personal=True)), None) == (200, None)


# --- routes judged by the site ----------------------------------------------


def _agent_calls(c, site: str, headers: dict) -> list:
    return [
        _said(c.post(f"/api/sites/{site}/agent/report", json=REPORT, headers=headers)),
        _said(c.put(f"/api/sites/{site}/public-ip", json={"public_ip": "192.0.2.7"}, headers=headers)),
        _said(c.get(f"/api/sites/{site}/speedtests", headers=headers)),
    ]


def test_the_routes_of_an_agent_go_by_the_workspace_of_the_site(user_client, as_token, acme, other):
    def site(place):
        return user_client.post("/api/sites", json=SITE, headers=_in(place)).json()["id"]

    mine, inside, outside = site(None), site(acme), site(other)
    c = as_token(_make(user_client, acme))
    assert {s for s, _ in _agent_calls(c, inside, {})} <= {200, 201, 204}
    assert {s for s, _ in _agent_calls(c, inside, _in(acme))} <= {200, 201, 204}
    for place in (mine, outside):
        assert _agent_calls(c, place, {}) == [OUTSIDE] * 3
        assert _agent_calls(c, place, _in(acme)) == [OUTSIDE] * 3
    p = as_token(_make(user_client, personal=True))
    assert {s for s, _ in _agent_calls(p, mine, {})} <= {200, 201, 204}
    assert _agent_calls(p, inside, {}) == [OUTSIDE] * 3


def test_an_agent_does_not_learn_that_somebody_elses_site_exists(user_client, as_token, bob, acme):
    hers = _tenant(bob, "Beta")
    sites = [bob.post("/api/sites", json=SITE, headers=_in(p)).json()["id"] for p in (None, hers)]
    c = as_token(_make(user_client, acme))
    for site in (*sites, str(uuid4())):
        assert {s for s, _ in _agent_calls(c, site, {})} == {404}


# --- it only narrows ---------------------------------------------------------


def test_being_in_the_list_gives_nothing_more(user_client, as_token, bob, acme):
    join(user_client, bob, acme, "bob", "viewer")
    c = as_token(_make(bob, acme))
    assert c.get("/api/sites", headers=_in(acme)).status_code == 200
    assert c.post("/api/sites", json=SITE, headers=_in(acme)).status_code == 403
    read = as_token(_make(user_client, acme, scope="read"))
    assert read.post("/api/sites", json=SITE, headers=_in(acme)).status_code == 403


# --- the list over time ------------------------------------------------------


def test_leaving_empties_the_list_and_coming_back_does_not_fill_it(user_client, as_token, bob, acme):
    join(user_client, bob, acme, "bob", "manager")
    made = _make(bob, acme)
    c = as_token(made)
    me = bob.get("/api/users/me").json()["id"]
    assert c.get("/api/sites", headers=_in(acme)).status_code == 200

    assert user_client.delete(f"/api/tenants/{acme}/members/{me}").status_code == 200
    nowhere = {"personal": False, "tenant_ids": []}
    assert _listed(bob) == {made["id"]: nowhere}
    join(user_client, bob, acme, "bob", "manager")
    assert _listed(bob) == {made["id"]: nowhere}
    for place in (None, acme):
        assert _said(c.get("/api/sites", headers=_in(place))) == OUTSIDE
    assert c.get("/api/tenants").json() == []

    # The person says it again: that is a choice, not a leftover.
    r = bob.patch(f"{TOKENS}/{made['id']}", json={"workspaces": {"tenant_ids": [acme]}})
    assert r.status_code == 200, r.text
    assert c.get("/api/sites", headers=_in(acme)).status_code == 200


def test_a_deleted_tenant_leaves_the_others(user_client, as_token, acme, other):
    made = _make(user_client, acme, other)
    assert user_client.delete(f"/api/tenants/{acme}").status_code == 200
    assert _listed(user_client)[made["id"]] == {"personal": False, "tenant_ids": [other]}
    assert as_token(made).get("/api/sites", headers=_in(other)).status_code == 200


def test_closing_personal_takes_it_off_for_good(user_client, as_token, acme):
    made = _make(user_client, acme, personal=True)
    assert user_client.post("/api/personal/close").status_code == 200
    assert _listed(user_client)[made["id"]] == {"personal": False, "tenant_ids": [acme]}
    assert user_client.post("/api/personal").status_code == 200
    assert _said(as_token(made).get("/api/sites")) == OUTSIDE


def test_personal_turned_into_a_tenant_leaves_the_token_behind(user_client, as_token):
    user_client.post("/api/sites", json=SITE)
    made = _make(user_client, personal=True)
    r = user_client.post("/api/personal/convert-to-tenant", json={"name": "Acme Labs"})
    assert r.status_code in (200, 201), r.text
    tenant = user_client.get("/api/tenants").json()[0]["id"]
    assert _listed(user_client)[made["id"]] == {"personal": False, "tenant_ids": []}
    for place in (None, tenant):
        assert _said(as_token(made).get("/api/sites", headers=_in(place))) == OUTSIDE


def test_a_tenant_turned_into_personal_leaves_the_token_behind(user_client, as_token, acme):
    made = _make(user_client, acme)
    assert user_client.post(f"/api/tenants/{acme}/convert-to-personal").status_code == 200
    assert _listed(user_client)[made["id"]] == {"personal": False, "tenant_ids": []}
    assert _said(as_token(made).get("/api/sites")) == OUTSIDE


def test_the_rows_go_with_the_token(user_client, acme):
    made = _make(user_client, acme)
    assert user_client.delete(f"{TOKENS}/{made['id']}").status_code in (200, 204)
    with Session(engine) as s:
        assert s.exec(select(UserApiTokenWorkspace)).all() == []


# --- choosing it --------------------------------------------------------------


def test_the_choice_is_checked(user_client, bob, acme):
    made = _make(user_client, acme)
    hers = _tenant(bob, "Beta")

    def both(workspaces):
        new = user_client.post(TOKENS, json={"name": "x", "scope": "read", "workspaces": workspaces})
        edit = user_client.patch(f"{TOKENS}/{made['id']}", json={"workspaces": workspaces})
        return [new, edit]

    for empty in ({}, {"personal": False, "tenant_ids": []}):
        for r in both(empty):
            assert r.status_code == 422 and "token_workspaces_empty" in r.text
    for place in (hers, str(uuid4())):
        for r in both({"personal": True, "tenant_ids": [acme, place]}):
            assert _said(r) == (422, "token_workspace_not_member")
    assert user_client.post("/api/personal/close").status_code == 200
    for r in both({"personal": True}):
        assert _said(r) == (409, "personal_workspace_missing")
    assert _listed(user_client) == {made["id"]: {"personal": False, "tenant_ids": [acme]}}


def test_a_workspace_named_twice_counts_once(user_client, acme):
    assert _make(user_client, acme, acme)["workspaces"] == {"personal": False, "tenant_ids": [acme]}


def test_the_list_is_replaced_kept_and_taken_off(user_client, as_token, acme, other):
    made = _make(user_client, acme)
    c, url = as_token(made), f"{TOKENS}/{made['id']}"

    r = user_client.patch(url, json={"name": "renamed"})
    assert r.json()["workspaces"] == {"personal": False, "tenant_ids": [acme]}
    r = user_client.patch(url, json={"workspaces": {"personal": True, "tenant_ids": [other]}})
    assert r.json()["workspaces"] == {"personal": True, "tenant_ids": [other]}
    assert [c.get("/api/sites", headers=_in(p)).status_code for p in (None, acme, other)] == [200, 403, 200]
    user_client.patch(url, json={"workspaces": {"personal": True, "tenant_ids": [other]}})  # no change
    assert user_client.patch(url, json={"workspaces": None}).json()["workspaces"] is None
    assert c.get("/api/sites", headers=_in(acme)).status_code == 200

    beta = {"personal": True, "tenants": [{"id": other, "name": "Beta Works"}]}
    assert [(e["previous_workspaces"], e["workspaces"]) for e in _events("user.api_token.workspaces")] == [
        ({"personal": False, "tenants": [{"id": acme, "name": "Acme Labs"}]}, beta),
        (beta, None),
    ]


def test_the_creation_is_logged_with_its_workspaces(user_client, acme):
    _make(user_client, acme)
    user_client.post(TOKENS, json={"name": "all", "scope": "read"})
    logged = [e.get("workspaces") for e in _events("user.api_token.create")]
    assert sorted(logged, key=str) == sorted(
        [{"personal": False, "tenants": [{"id": acme, "name": "Acme Labs"}]}, None], key=str
    )


@pytest.mark.parametrize("how", ["create", "edit"])
def test_a_membership_ending_meanwhile_is_not_chosen(user_client, acme, other, how):
    """The choice waits for the removal, then finds no membership: a token
    never names one that is gone, nor answers a 500."""
    made = _make(user_client, other)

    def removed(s):
        s.get(Tenant, UUID(acme)).description = "held"
        s.flush()
        s.delete(s.exec(select(TenantMembership).where(TenantMembership.tenant_id == UUID(acme))).one())

    body = {"workspaces": {"tenant_ids": [acme]}}
    r = _while_another_writes(removed, lambda: (
        user_client.post(TOKENS, json={"name": "x", "scope": "read", **body}) if how == "create"
        else user_client.patch(f"{TOKENS}/{made['id']}", json=body)
    ))
    assert _said(r) == (422, "token_workspace_not_member")
    with Session(engine) as s:
        assert len(s.exec(select(UserApiToken)).all()) == 1

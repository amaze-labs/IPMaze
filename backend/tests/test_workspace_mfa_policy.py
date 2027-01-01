"""A workspace can require two-factor authentication (#414): a LOCAL account
without MFA is refused the workspace — its data and its administration —
until it turns MFA on or signs in with a passkey (#663; that session only: a
personal API token carries no passkey). Leaving stays open. Accounts an
identity provider signs in are trusted to it; the workspace's own service
tokens are not accounts."""

from __future__ import annotations

from dataclasses import replace

import pytest

from tests._soft_authenticator import SoftAuthenticator, add_passkey
from tests.conftest import PASSWORD, invite, join, login, register
from tests.test_authorization_matrix import _tenant_operations
from tests.test_import_body_ceiling import BIG, JSON
from tests.test_mfa import _code_for, _enrol
from tests.test_passkey_login import ES256, RP_ID, URL, _sign_in

SITE = {"name": "site-a", "latitude": 45.0, "longitude": 9.0}
SCAN = {"subnet": "10.20.0.0/24", "method": "ping", "answers": []}


def _site_with_a_network(c, t) -> str:
    headers = {"X-Tenant-ID": t}
    site_id = c.post("/api/sites", json=SITE, headers=headers).json()["id"]
    r = c.post("/api/networks", json={"subnet": SCAN["subnet"], "site_id": site_id}, headers=headers)
    assert r.status_code == 201, r.text
    return site_id


def _tenant(c) -> str:
    r = c.post("/api/tenants", json={"name": "acme"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _bob(make_client):
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    return bob


def _policy(c, t, on: bool):
    return c.put(f"/api/tenants/{t}/mfa-policy", json={"require_mfa": on})


def _sites(c, t, **headers):
    return c.get("/api/sites", headers={"X-Tenant-ID": t, **headers})


@pytest.fixture
def workspace(user_client, make_client):
    """alice (admin, MFA on) + bob (manager, no MFA), the policy on."""
    alice = user_client
    t = _tenant(alice)
    bob = _bob(make_client)
    join(alice, bob, t, "bob", "manager")
    _enrol(alice)
    r = _policy(alice, t, True)
    assert r.status_code == 200, r.text
    assert r.json()["require_mfa"] is True
    return alice, bob, t


def test_turning_it_on_needs_mfa_on_your_own_account(user_client):
    t = _tenant(user_client)
    r = _policy(user_client, t, True)
    assert r.status_code == 409
    assert r.json()["code"] == "mfa_policy_needs_own_mfa"
    _enrol(user_client)
    assert _policy(user_client, t, True).status_code == 200
    actions = user_client.get(f"/api/tenants/{t}/audit/actions").json()
    assert "tenant.mfa_policy" in actions


def test_only_an_admin_in_a_browser_sets_it(workspace):
    alice, bob, t = workspace
    assert _policy(bob, t, False).status_code == 403             # not admin (and no MFA)
    token = alice.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}
    ).json()["token"]
    alice.cookies.clear()
    r = alice.put(
        f"/api/tenants/{t}/mfa-policy", json={"require_mfa": False},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 403


def test_a_member_without_mfa_is_kept_out(workspace):
    alice, bob, t = workspace
    assert _sites(alice, t).status_code == 200
    r = _sites(bob, t)
    assert r.status_code == 403
    assert r.json()["code"] == "workspace_mfa_required"
    assert bob.post("/api/sites", json=SITE, headers={"X-Tenant-ID": t}).status_code == 403
    for path in ("", "/members", "/invitations"):
        assert bob.get(f"/api/tenants/{t}{path}").status_code == 403, path
    # Listed, so the switcher can say why — and the rest of the account works.
    (row,) = bob.get("/api/tenants").json()
    assert row["mfa_blocked"] is True and row["require_mfa"] is True
    assert bob.post("/api/personal").status_code == 200
    assert bob.get("/api/sites").status_code == 200              # personal scope
    (row,) = alice.get("/api/tenants").json()
    assert row["mfa_blocked"] is False


def test_a_personal_api_token_is_no_way_around_it(workspace):
    alice, bob, t = workspace
    token = bob.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read"}
    ).json()["token"]
    r = _sites(bob, t, Authorization=f"Bearer {token}")
    assert r.status_code == 403
    assert r.json()["code"] == "workspace_mfa_required"


def test_turning_mfa_on_lets_the_member_in_and_off_shuts_them_out(workspace):
    alice, bob, t = workspace
    secret, _ = _enrol(bob)
    assert _sites(bob, t).status_code == 200
    assert bob.get("/api/tenants").json()[0]["mfa_blocked"] is False
    r = bob.post(
        "/api/users/me/mfa/disable",
        json={"password": PASSWORD, "code": _code_for(secret, 1)},
    )
    assert r.status_code == 200, r.text
    assert _sites(bob, t).status_code == 403


def test_turning_the_policy_off_lets_everyone_back(workspace):
    alice, bob, t = workspace
    assert _policy(alice, t, False).json()["require_mfa"] is False
    assert _sites(bob, t).status_code == 200


def test_leaving_stays_open(workspace, app):
    alice, bob, t = workspace
    me = bob.get("/api/users/me").json()["id"]
    r = bob.delete(f"/api/tenants/{t}/members/{me}")
    assert r.status_code == 200, r.text
    assert bob.get("/api/tenants").json() == []


def test_an_invitation_can_be_accepted_but_the_door_stays_shut(user_client, make_client):
    alice = user_client
    t = _tenant(alice)
    _enrol(alice)
    assert _policy(alice, t, True).status_code == 200
    carol = make_client()
    register(carol, "carol")
    login(carol, "carol")
    join(alice, carol, t, "carol", "viewer")
    assert _sites(carol, t).status_code == 403


def test_service_tokens_are_not_accounts(workspace):
    alice, bob, t = workspace
    token = alice.post(
        f"/api/tenants/{t}/tokens", json={"name": "prom", "role": "viewer"}
    ).json()["token"]
    alice.cookies.clear()
    r = alice.get("/api/sites", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text


def test_accounts_an_identity_provider_signs_in_are_trusted_to_it(monkeypatch):
    import dependencies

    class Account:
        password_hash = "x"
        mfa_enabled = False

    assert dependencies.lacks_required_mfa(Account()) is True
    sso = Account()
    sso.password_hash = None                                     # provisioned by OIDC
    assert dependencies.lacks_required_mfa(sso) is False
    enrolled = Account()
    enrolled.mfa_enabled = True
    assert dependencies.lacks_required_mfa(enrolled) is False
    monkeypatch.setattr(
        dependencies, "auth_config", replace(dependencies.auth_config, mode="oidc")
    )
    assert dependencies.lacks_required_mfa(Account()) is False
    assert dependencies.lacks_required_mfa(None) is False


def test_only_the_exact_value_passkey_meets_the_policy():
    import dependencies

    class Account:
        password_hash = "x"
        mfa_enabled = False

    assert dependencies.lacks_required_mfa(Account(), signed_in_with="passkey") is False
    for how in (None, "", "Passkey", "password", True, ["passkey"]):
        assert dependencies.lacks_required_mfa(Account(), signed_in_with=how) is True, how


# ---- #451: the site agent routes find a workspace site without X-Tenant-ID,
# by membership — the policy holds there too.
def _agent_calls(c, site_id, **headers):
    return {
        "speedtests": c.get(f"/api/sites/{site_id}/speedtests", headers=headers),
        "report": c.post(
            f"/api/sites/{site_id}/agent/report",
            json={"download_mbps": 900.0, "upload_mbps": 90.0},
            headers=headers,
        ),
        "scan": c.post(
            f"/api/sites/{site_id}/agent/scan",
            json=SCAN,
            headers=headers,
        ),
        "public-ip": c.put(
            f"/api/sites/{site_id}/public-ip", json={"public_ip": "198.51.100.7"}, headers=headers
        ),
    }


def test_the_site_agent_routes_keep_a_member_without_mfa_out(workspace):
    alice, bob, t = workspace
    site = alice.post("/api/sites", json=SITE, headers={"X-Tenant-ID": t}).json()

    for name, r in _agent_calls(bob, site["id"]).items():
        assert r.status_code == 403, (name, r.text)
        assert r.json()["code"] == "workspace_mfa_required", name
    token = bob.post(
        "/api/users/me/api-tokens", json={"name": "agent", "scope": "read-write"}
    ).json()["token"]
    bob.cookies.clear()
    for name, r in _agent_calls(bob, site["id"], Authorization=f"Bearer {token}").items():
        assert r.status_code == 403, (name, r.text)
    after = alice.get(f"/api/sites/{site['id']}", headers={"X-Tenant-ID": t}).json()
    assert after["current_public_ip"] is None


def test_the_site_agent_routes_let_the_admin_with_mfa_and_service_tokens_in(workspace):
    alice, bob, t = workspace
    site_id = _site_with_a_network(alice, t)
    expected = {"speedtests": 200, "report": 200, "scan": 204, "public-ip": 204}

    got = {k: r.status_code for k, r in _agent_calls(alice, site_id).items()}
    assert got == expected
    token = alice.post(
        f"/api/tenants/{t}/tokens", json={"name": "agent", "role": "manager"}
    ).json()["token"]
    alice.cookies.clear()
    got = {
        k: r.status_code
        for k, r in _agent_calls(alice, site_id, Authorization=f"Bearer {token}").items()
    }
    assert got == expected


# ---- #663: a session opened with a passkey meets the policy, on its own.
# One call per place that runs the gate. A path with a `{…}` names what it is
# about; the others work in the workspace `X-Tenant-ID` names.
AGENT = "/api/sites/{site_id}"
WORKSPACE = "/api/tenants/{tenant_id}"
PROTECTED = [
    ("GET", "/api/sites", None),
    ("POST", "/api/sites", SITE | {"name": "site-b"}),
    ("GET", f"{AGENT}/speedtests", None),
    ("POST", f"{AGENT}/agent/report", {"download_mbps": 900.0, "upload_mbps": 90.0}),
    ("POST", f"{AGENT}/agent/scan", SCAN),
    ("PUT", f"{AGENT}/public-ip", {"public_ip": "198.51.100.7"}),
    ("GET", WORKSPACE, None),
    ("PUT", WORKSPACE, {"name": "acme-2"}),
    ("DELETE", WORKSPACE, None),
    ("PUT", f"{WORKSPACE}/mfa-policy", {"require_mfa": False}),
    ("GET", f"{WORKSPACE}/members", None),
    ("PATCH", f"{WORKSPACE}/members/{{member_user_id}}", {"role": "manager"}),
    ("DELETE", f"{WORKSPACE}/members/{{member_user_id}}", None),
    ("PUT", f"{WORKSPACE}/owners/{{member_user_id}}", None),
    ("DELETE", f"{WORKSPACE}/owners/{{member_user_id}}", None),
    ("GET", f"{WORKSPACE}/invitations", None),
    ("POST", f"{WORKSPACE}/invitations", {"identifier": "erin", "role": "viewer"}),
    ("DELETE", f"{WORKSPACE}/invitations/{{invitation_id}}", None),
    ("GET", f"{WORKSPACE}/tokens", None),
    ("POST", f"{WORKSPACE}/tokens", {"name": "ci", "role": "viewer"}),
    ("PATCH", f"{WORKSPACE}/tokens/{{token_id}}", {"name": "ci-2"}),
    ("GET", f"{WORKSPACE}/tokens/{{token_id}}/addresses", None),
    ("DELETE", f"{WORKSPACE}/tokens/{{token_id}}", None),
    ("GET", f"{WORKSPACE}/audit", None),
    ("GET", f"{WORKSPACE}/audit/actions", None),
    ("POST", f"{WORKSPACE}/convert-to-personal", None),
]
every_place = pytest.mark.parametrize("call", PROTECTED, ids=lambda c: f"{c[0]} {c[1]}")


@pytest.fixture
def passkey_admin(user_client, make_client, monkeypatch):
    """bob, an owner with a passkey and no TOTP, in a workspace whose policy
    alice turned on: his authenticator, and the ids the calls name."""
    monkeypatch.setenv("PUBLIC_BASE_URL", URL)
    alice, bob, carol = user_client, _bob(make_client), make_client()
    register(carol, "carol")
    login(carol, "carol")
    t = _tenant(alice)
    join(alice, bob, t, "bob", "owner")
    join(alice, carol, t, "carol", "viewer")
    ids = {
        "tenant_id": t,
        "member_user_id": carol.get("/api/users/me").json()["id"],
        "invitation_id": invite(alice, t, "dave", "viewer")["id"],
        "token_id": alice.post(
            f"/api/tenants/{t}/tokens", json={"name": "prom", "role": "viewer"}
        ).json()["id"],
        "site_id": _site_with_a_network(alice, t),
    }
    _enrol(alice)
    assert _policy(alice, t, True).status_code == 200
    authenticator = SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
    add_passkey("bob", authenticator)
    return authenticator, ids


def _with_passkey(make_client, authenticator):
    c = make_client()
    assert _sign_in(c, authenticator).status_code == 200
    return c


def _with_password(make_client):
    c = make_client()
    login(c, "bob")
    return c


def _do(c, call, ids, **headers):
    method, path, body = call
    if "{" not in path:
        headers["X-Tenant-ID"] = ids["tenant_id"]
    return c.request(method, path.format(**ids), json=body, headers=headers)


def test_every_route_of_a_workspace_is_in_the_list(app):
    listed = {(method, path) for method, path, _ in PROTECTED if path.startswith(WORKSPACE)}
    assert listed == set(_tenant_operations(app))


@every_place
def test_a_passkey_session_gets_in_everywhere(passkey_admin, make_client, call):
    authenticator, ids = passkey_admin
    r = _do(_with_passkey(make_client, authenticator), call, ids)
    assert r.is_success, r.text


@every_place
def test_a_password_session_of_the_same_account_does_not(passkey_admin, make_client, call):
    _, ids = passkey_admin
    r = _do(_with_password(make_client), call, ids)
    assert (r.status_code, r.json()["code"]) == (403, "workspace_mfa_required")


def test_the_site_agent_routes_let_it_in_with_the_workspace_header_too(passkey_admin, make_client):
    authenticator, ids = passkey_admin
    bob = _with_passkey(make_client, authenticator)
    for name, r in _agent_calls(bob, ids["site_id"], **{"X-Tenant-ID": ids["tenant_id"]}).items():
        assert r.is_success, (name, r.text)


def test_a_personal_token_of_a_passkey_only_account_stays_out(passkey_admin, make_client):
    """Even sent next to the cookie of the passkey session that made it."""
    authenticator, ids = passkey_admin
    bob = _with_passkey(make_client, authenticator)
    token = bob.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}
    ).json()["token"]
    for call in PROTECTED:
        refusals = {"workspace_mfa_required"}
        if call[1].startswith(WORKSPACE):  # some of these are closed to any token
            refusals.add("workspace_admin_browser_only")
        r = _do(bob, call, ids, Authorization=f"Bearer {token}")
        assert r.status_code == 403 and r.json()["code"] in refusals, (call, r.text)
    rows = bob.get("/api/tenants", headers={"Authorization": f"Bearer {token}"}).json()
    assert [row["mfa_blocked"] for row in rows] == [True]


def test_mfa_blocked_in_the_list_follows_the_session(passkey_admin, make_client):
    authenticator, _ = passkey_admin
    for c, blocked in (
        (_with_passkey(make_client, authenticator), False), (_with_password(make_client), True),
    ):
        (row,) = c.get("/api/tenants").json()
        assert (row["require_mfa"], row["mfa_blocked"]) == (True, blocked)


def test_an_admin_with_a_passkey_session_can_turn_the_policy_on(passkey_admin, make_client):
    authenticator, ids = passkey_admin
    bob, t = _with_passkey(make_client, authenticator), ids["tenant_id"]
    assert _policy(bob, t, False).status_code == 200
    r = _policy(_with_password(make_client), t, True)
    assert (r.status_code, r.json()["code"]) == (409, "mfa_policy_needs_own_mfa")
    r = _policy(bob, t, True)
    assert (r.status_code, r.json()["require_mfa"]) == (200, True)
    assert _sites(bob, t).status_code == 200


def test_the_import_ceiling_follows_the_session(passkey_admin, make_client):
    """`main._importer` resolves the caller before the route does (#444)."""
    authenticator, ids = passkey_admin
    headers = {**JSON, "X-Tenant-ID": ids["tenant_id"]}
    r = _with_passkey(make_client, authenticator).post("/api/import", content=BIG, headers=headers)
    assert r.status_code == 422, r.text
    r = _with_password(make_client).post("/api/import", content=BIG, headers=headers)
    assert r.status_code == 413, r.text

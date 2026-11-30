"""A workspace can require two-factor authentication (#414): a LOCAL account
without MFA is refused the workspace — its data and its administration —
until it turns MFA on, whatever it signs in with (a personal API token is
the same account). Leaving stays open. Accounts an identity provider signs
in are trusted to it; the workspace's own service tokens are not accounts."""

from __future__ import annotations

from dataclasses import replace

import pytest

from tests.conftest import PASSWORD, join, login, register
from tests.test_mfa import _code_for, _enrol

SITE = {"name": "site-a", "latitude": 45.0, "longitude": 9.0}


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
    site = alice.post("/api/sites", json=SITE, headers={"X-Tenant-ID": t}).json()
    expected = {"speedtests": 200, "report": 200, "public-ip": 204}

    got = {k: r.status_code for k, r in _agent_calls(alice, site["id"]).items()}
    assert got == expected
    token = alice.post(
        f"/api/tenants/{t}/tokens", json={"name": "agent", "role": "manager"}
    ).json()["token"]
    alice.cookies.clear()
    got = {
        k: r.status_code
        for k, r in _agent_calls(alice, site["id"], Authorization=f"Bearer {token}").items()
    }
    assert got == expected

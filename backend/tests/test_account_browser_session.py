"""An API token is for scripts (#305): it reads and writes data, but it never
changes what the account IS or how it gets in — the email and username, the
token itself, the account's existence. Those need the session cookie, like
the two-factor settings already did."""

import pytest

from tests.conftest import register


@pytest.fixture
def token_client(user_client, make_client):
    tok = user_client.post(
        "/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}
    ).json()["token"]
    c = make_client()
    c.headers["Authorization"] = f"Bearer {tok}"
    return c


def _me(user_client):
    return user_client.get("/api/users/me").json()


def test_a_token_still_reads_and_writes_data(token_client):
    assert token_client.get("/api/sites").status_code == 200
    r = token_client.post("/api/sites", json={"name": "lab", "latitude": 45.0, "longitude": 9.0})
    assert r.status_code == 201, r.text


@pytest.mark.parametrize("field,value", [("email", "x@example.com"), ("username", "mallory")])
def test_a_token_cannot_change_the_email_or_username(user_client, token_client, field, value):
    me = _me(user_client)
    r = token_client.put(f"/api/users/{me['id']}", json={field: value})
    assert r.status_code == 403, r.text
    assert "browser session" in r.json()["detail"]
    assert _me(user_client)[field] == me[field]


def test_a_token_can_still_edit_the_rest_of_the_profile(user_client, token_client):
    me = _me(user_client)
    # Sending the email it already has is not a change.
    r = token_client.put(
        f"/api/users/{me['id']}",
        json={"full_name": "Alice Example", "email": me["email"], "username": me["username"]},
    )
    assert r.status_code == 200, r.text
    assert _me(user_client)["full_name"] == "Alice Example"


def test_a_token_cannot_mint_or_revoke_tokens(user_client, token_client):
    (tok,) = user_client.get("/api/users/me/api-tokens").json()
    r = token_client.post("/api/users/me/api-tokens", json={"name": "x", "scope": "read-write"})
    assert r.status_code == 403
    assert token_client.delete(f"/api/users/me/api-tokens/{tok['id']}").status_code == 403
    assert [t["id"] for t in user_client.get("/api/users/me/api-tokens").json()] == [tok["id"]]
    # The browser session still can.
    assert user_client.delete(f"/api/users/me/api-tokens/{tok['id']}").status_code == 200


def test_a_token_cannot_delete_the_account(user_client, token_client):
    r = token_client.delete("/api/users/me")
    assert r.status_code == 403, r.text
    assert user_client.get("/api/users/me").status_code == 200


def test_a_token_cannot_change_the_password_or_sign_out_everywhere(user_client, token_client):
    """How the account signs in stays with the browser (#399)."""
    from conftest import PASSWORD

    r = token_client.post(
        "/api/users/me/password",
        json={"old_password": PASSWORD, "new_password": PASSWORD + " again"},
    )
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "account_sign_in_browser_only"
    r = token_client.post("/api/users/me/logout-all")
    assert r.status_code == 403, r.text
    # The browser session is untouched, and can still do both.
    assert user_client.get("/api/users/me").status_code == 200
    r = user_client.post(
        "/api/users/me/password",
        json={"old_password": PASSWORD, "new_password": PASSWORD + " again"},
    )
    assert r.status_code == 200, r.text


def test_a_proxys_basic_credentials_are_not_a_token(user_client):
    """The browser re-sends `Basic …` by itself behind a proxy with basic
    auth; the session is still the cookie's (#559)."""
    user_client.headers["Authorization"] = "Basic dXNlcjpwYXNz"
    r = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read"})
    assert r.status_code == 201, r.text
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    register(user_client, "bob")
    r = user_client.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "viewer"})
    assert r.status_code == 201, r.text
    # The forgery boundary still holds on that channel.
    r = user_client.post("/api/users/me/api-tokens", json={"name": "x", "scope": "read"},
                         headers={"Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403


@pytest.mark.parametrize("scheme", ["Bearer", "bearer", "BEARER"])
def test_a_token_is_one_however_the_scheme_is_written(user_client, make_client, scheme):
    tok = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}).json()["token"]
    c = make_client()
    c.cookies = user_client.cookies                     # even next to a session
    c.headers["Authorization"] = f"{scheme} {tok}"
    r = c.post("/api/users/me/api-tokens", json={"name": "x", "scope": "read"})
    assert r.status_code == 403, r.text

"""CSRF boundary for the cookie session (#412): an unsafe /api request
without an Authorization header passes only when the browser says a page of
THIS origin started it (Sec-Fetch-Site: same-origin), or — for a browser
without Fetch Metadata — when its Origin is trusted. Token callers and
non-browser clients (no Origin, no Fetch Metadata) are untouched."""

from __future__ import annotations

from dependencies import ACCESS_TOKEN_COOKIE
import pytest

import csrf

OWN = "http://testserver"           # TestClient's origin
EVIL = "https://evil.example"
SIBLING = "https://evil.ipmaze.example.com"


def _logout_all(c, **headers):
    return c.post("/api/users/me/logout-all", headers=headers)


def _still_signed_in(c) -> bool:
    return c.get("/api/users/me").status_code == 200


# ---------------------------------------------------------------------
# Through the app
# ---------------------------------------------------------------------

@pytest.mark.parametrize(
    "headers",
    [
        {"Sec-Fetch-Site": "cross-site", "Origin": EVIL},
        {"Sec-Fetch-Site": "same-site", "Origin": SIBLING},        # sibling subdomain
        {"Sec-Fetch-Site": "same-site", "Origin": "http://testserver:8080"},  # other port
        {"Sec-Fetch-Site": "none"},
        {"Sec-Fetch-Site": "cross-site"},                         # no Origin at all
        {"Origin": EVIL},                                          # no Fetch Metadata
        {"Origin": "null"},
        {"Origin": "http://testserver.:80"},                       # trailing dot
        {"Origin": "https://testserver"},                          # other scheme
    ],
)
def test_a_forged_request_changes_nothing(user_client, headers):
    r = _logout_all(user_client, **headers)
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "csrf_rejected"
    assert r.headers["cache-control"] == "no-store"
    assert _still_signed_in(user_client)


@pytest.mark.parametrize(
    "headers",
    [
        {"Sec-Fetch-Site": "same-origin", "Origin": OWN},
        {"Sec-Fetch-Site": "same-origin"},
        {"Origin": OWN},                                           # old browser, own origin
        {"Origin": "HTTP://TestServer:80"},                        # same origin, other spelling
        {},                                                        # curl, a script
    ],
)
def test_the_spa_and_non_browser_clients_pass(user_client, headers):
    assert _logout_all(user_client, **headers).status_code == 200


def test_form_encodings_are_refused_alike(user_client):
    for kwargs in (
        {"data": {"a": "b"}},
        {"content": b"a=b", "headers": {"Content-Type": "text/plain"}},
        {"files": {"f": ("x.txt", b"x")}},
    ):
        headers = {"Sec-Fetch-Site": "cross-site", "Origin": EVIL, **kwargs.pop("headers", {})}
        r = user_client.post("/api/wifi-vault/reset", headers=headers, **kwargs)
        assert r.status_code == 403, r.text


def test_every_unsafe_method_is_checked(user_client):
    hdr = {"Sec-Fetch-Site": "cross-site", "Origin": EVIL}
    site = user_client.post(
        "/api/sites", json={"name": "site-a", "latitude": 45.0, "longitude": 9.0}
    ).json()
    for method in ("PUT", "PATCH", "DELETE"):
        r = user_client.request(method, f"/api/sites/{site['id']}", headers=hdr, json={})
        assert r.status_code == 403, (method, r.text)
    assert user_client.get(f"/api/sites/{site['id']}").status_code == 200


def test_reads_are_not_checked(user_client):
    r = user_client.get("/api/users/me", headers={"Sec-Fetch-Site": "cross-site", "Origin": EVIL})
    assert r.status_code == 200


def test_login_is_checked_too(client):
    """Login CSRF: a page can't sign the victim into the attacker's account."""
    from tests.conftest import PASSWORD, register

    register(client, "mallory")
    client.cookies.clear()
    r = client.post(
        "/api/login",
        json={"username": "mallory", "password": PASSWORD},
        headers={"Sec-Fetch-Site": "cross-site", "Origin": EVIL},
    )
    assert r.status_code == 403
    assert ACCESS_TOKEN_COOKIE not in client.cookies


def test_api_tokens_are_not_checked(user_client, make_client):
    r = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"})
    token = r.json()["token"]
    c = make_client()
    r = c.post(
        "/api/sites",
        json={"name": "site-b", "latitude": 45.0, "longitude": 9.0},
        headers={"Authorization": f"Bearer {token}", "Sec-Fetch-Site": "cross-site", "Origin": EVIL},
    )
    assert r.status_code == 201, r.text


@pytest.mark.parametrize(
    "authorization",
    [
        "Basic YWxpY2U6c2VjcmV0",          # re-sent by the browser behind a basic-auth proxy
        "Bearer",                          # no token: the session is the cookie
        "Bearer not-an-api-token",
        "Token ipmz_whatever",
    ],
)
def test_an_authorization_header_that_is_not_a_token_is_still_checked(user_client, authorization):
    r = _logout_all(
        user_client, Authorization=authorization, **{"Sec-Fetch-Site": "cross-site", "Origin": EVIL}
    )
    assert r.status_code == 403, r.text
    assert _still_signed_in(user_client)


@pytest.mark.parametrize(
    "value, expected",
    [
        ("Bearer ipmz_abc", True),
        ("bearer ipmzt_abc", True),
        ("  Bearer   ipmz_abc ", True),
        ("Bearer ipmzx_abc", False),
        ("Basic ipmz_abc", False),
        ("Bearer eyJhbGciOi", False),
        ("", False),
        (None, False),
    ],
)
def test_is_token_call(value, expected):
    assert csrf.is_token_call(value) is expected


def test_public_base_url_and_the_dev_allowlist_are_trusted(user_client, monkeypatch):
    import main

    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com/")
    # Behind a proxy that rewrites Host, an old browser's Origin is the public one.
    assert _logout_all(user_client, Origin="https://ipmaze.example.com").status_code == 200
    from tests.conftest import login
    login(user_client, "alice")
    # The Vite dev server calling the API on another port is same-site.
    monkeypatch.setattr(main, "allowed_origins", ["http://localhost:5173"])
    r = _logout_all(user_client, **{"Sec-Fetch-Site": "same-site", "Origin": "http://localhost:5173"})
    assert r.status_code == 200
    login(user_client, "alice")
    r = _logout_all(user_client, **{"Sec-Fetch-Site": "same-site", "Origin": "http://localhost:3000"})
    assert r.status_code == 403


# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------

@pytest.mark.parametrize(
    "raw, expected",
    [
        ("https://IPMaze.Example.com", "https://ipmaze.example.com"),
        ("https://ipmaze.example.com:443", "https://ipmaze.example.com"),
        ("http://ipmaze.example.com:8000/", "http://ipmaze.example.com:8000"),
        ("http://[::1]:8000", "http://[::1]:8000"),
        ("null", None),
        ("", None),
        ("ftp://ipmaze.example.com", None),
        ("https://ipmaze.example.com/path", None),
        ("https://user@ipmaze.example.com", None),
        ("https://ipmaze.example.com:99999", None),
    ],
)
def test_normalize_origin(raw, expected):
    assert csrf.normalize_origin(raw) == expected


def test_paths_outside_the_api_are_not_checked():
    assert not csrf.rejected(
        method="POST", path="/docs", headers={"sec-fetch-site": "cross-site"},
        own_origin=OWN, trusted=frozenset(),
    )

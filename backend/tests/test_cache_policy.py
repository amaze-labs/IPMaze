"""Every /api/* response is `Cache-Control: no-store` (#411): success,
redirect, client error, server error, signed in or not. An authenticated
answer carries inventory, members, tokens, audit rows; no browser, shared
machine or proxy may keep a copy. What is not /api keeps its own policy."""

from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient

NO_STORE = "no-store"


def _no_store(r) -> None:
    assert r.headers.get("cache-control") == NO_STORE, (r.status_code, r.headers)


def test_anonymous_success(client):
    r = client.get("/api/version")
    assert r.status_code == 200
    _no_store(r)


def test_authenticated_reads(user_client):
    assert user_client.post("/api/labels", json={"name": "ssh"}).status_code == 201
    for path in ("/api/users/me", "/api/sites", "/api/export", "/api/inventory/ssh-config?label=ssh"):
        r = user_client.get(path)
        assert r.status_code == 200, (path, r.text)
        _no_store(r)


@pytest.mark.parametrize(
    "method, path, body, status",
    [
        ("get", "/api/users/me", None, 401),                       # no session
        ("post", "/api/login", {"username": "x", "password": "y"}, 401),
        ("post", "/api/login/mfa", {"code": "123456"}, 401),       # no challenge
        ("post", "/api/login/passkey/options", {}, 403),           # no public address
        ("post", "/api/login/passkey", {"credential": {}}, 403),
        ("post", "/api/invitations/link/lookup", {"token": "x"}, 400),
        ("post", "/api/auth/password-reset/confirm", {"token": "x", "new_password": "y"}, 404),
        ("post", "/api/register", {"username": ""}, 422),          # validation
    ],
)
def test_anonymous_errors(client, method, path, body, status):
    r = getattr(client, method)(path, json=body) if body is not None else client.get(path)
    assert r.status_code == status, r.text
    _no_store(r)


def test_login_and_logout(client):
    from tests.conftest import PASSWORD, register

    register(client, "alice")
    r = client.post("/api/login", json={"username": "alice", "password": PASSWORD})
    assert r.status_code == 200
    _no_store(r)
    r = client.post("/api/logout")
    assert r.status_code == 200
    _no_store(r)


def test_not_found_in_scope(user_client):
    r = user_client.get(f"/api/sites/{uuid.uuid4()}")
    assert r.status_code == 404
    _no_store(r)


def test_redirect(user_client):
    r = user_client.get("/api/sites/", follow_redirects=False)
    assert 300 <= r.status_code < 400, r.status_code
    _no_store(r)


def test_unhandled_server_error(app, user_client, monkeypatch):
    """The last-resort 500 is built outside the HTTP middlewares, so it
    sets the policy itself."""
    from routers import sites

    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(sites, "scope_list", boom)
    c = TestClient(app, raise_server_exceptions=False)
    c.cookies = user_client.cookies
    r = c.get("/api/sites")
    assert r.status_code == 500
    assert r.json()["code"] == "internal_error"
    _no_store(r)


def test_non_api_paths_keep_their_own_policy(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.headers.get("cache-control") is None

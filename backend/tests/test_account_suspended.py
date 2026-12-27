"""An account whose deletion has begun (#681): signing in still works, to see
the date and to cancel; nothing else does until then."""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi.routing import APIRoute
from sqlmodel import Session, select

from dependencies import ACCESS_TOKEN_COOKIE, engine, get_context, verify_jwt, verify_jwt_suspended_too
from models import UserApiToken
from openapi_contract import _calls
from tests._soft_authenticator import SoftAuthenticator, add_passkey
from tests.conftest import PASSWORD, give_email, login, register
from tests.test_account_deletion import DELETION, _workspace
from tests.test_account_schedule import LATER, SOON, _schedule
from tests.test_identity_proof import _said, _same_session
from tests.test_mfa import _code_for, _enrol, _password_step
from tests.test_passkey_login import ES256, RP_ID, URL, _public_url, _sign_in  # noqa: F401

ME = "/api/users/me"
SUSPENDED = (403, "account_suspended")
OPEN = {("GET", ME), ("GET", DELETION), ("DELETE", DELETION)}


def _suspend(username: str = "alice") -> None:
    _schedule(username, delete_after=SOON, suspended_from=datetime.now(timezone.utc) - timedelta(minutes=1))


def _token(client, scope: str = "read-write") -> dict[str, str]:
    r = client.post(f"{ME}/api-tokens", json={"name": f"script-{scope}", "scope": scope})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _signed_in_routes(app, *dependencies) -> set[tuple[str, str]]:
    return {
        (method, route.path)
        for route in app.routes if isinstance(route, APIRoute)
        for method in route.methods - {"HEAD"}
        if _calls(route) & set(dependencies)
    }


def test_only_four_routes_answer_a_suspended_account(user_client):
    """Every route of the app that asks who is calling, one added later too."""
    app = user_client.app
    _suspend()
    refused = _signed_in_routes(app, verify_jwt, get_context)
    assert len(refused) > 150
    wrong = []
    for method, path in sorted(refused):
        url = re.sub(r"\{[^}]+\}", str(uuid4()), path)
        body = None if method == "GET" else {}
        said = _said(user_client.request(method, url, json=body))
        if said != SUSPENDED:
            wrong.append((method, path, said))
    assert wrong == []

    assert _signed_in_routes(app, verify_jwt_suspended_too) - refused == OPEN
    for method, path in sorted(OPEN, reverse=True):  # the cancel comes last
        if method == "GET":
            assert user_client.get(path).status_code == 200
    # The fourth, which takes no dependency: `logout` signs out whoever it can.
    assert user_client.post("/api/logout").status_code == 200


def test_it_can_cancel(user_client):
    _suspend()
    assert user_client.delete(DELETION).status_code == 200
    me = user_client.get(ME).json()
    assert (me["suspended"], me["suspended_from"], me["delete_after"]) == (False, None, None)
    _workspace(user_client, "team")


@pytest.mark.parametrize("how", ["password", "totp", "passkey"])
def test_signing_in_still_works(user_client, make_client, how):
    c = make_client()
    if how == "totp":
        secret, _ = _enrol(user_client)
    elif how == "passkey":
        authenticator = SoftAuthenticator(ES256, rp_id=RP_ID, origin=URL)
        add_passkey("alice", authenticator)
    _suspend()

    if how == "password":
        login(c, "alice")
    elif how == "totp":
        _password_step(c)
        assert c.post("/api/login/mfa", json={"code": _code_for(secret, 1)}).status_code == 200
    else:
        assert _sign_in(c, authenticator).status_code == 200
    me = c.get(ME)
    assert me.status_code == 200
    assert me.json()["suspended"] is True
    assert datetime.fromisoformat(me.json()["delete_after"]) == SOON
    assert _said(c.get("/api/sites")) == SUSPENDED


@pytest.mark.parametrize("scope", ["read", "read-write"])
def test_its_tokens_are_refused_and_come_back(user_client, make_client, scope):
    script, headers = make_client(), _token(user_client, scope)
    _suspend()
    for path in (ME, "/api/sites", "/api/tenants", DELETION):
        assert _said(script.get(path, headers=headers)) == SUSPENDED
    # A refused call is no use of the token.
    with Session(engine) as s:
        assert s.exec(select(UserApiToken)).one().last_used_at is None
    assert user_client.delete(DELETION).status_code == 200
    assert script.get(ME, headers=headers).status_code == 200
    assert script.get("/api/sites", headers=headers).status_code == 200


def test_signing_out_ends_the_session(user_client, make_client):
    copy = _same_session(make_client, user_client)
    _suspend()
    assert user_client.post("/api/logout").status_code == 200
    assert ACCESS_TOKEN_COOKIE not in user_client.cookies
    assert _said(copy.get(ME)) == (401, "session_revoked")


def test_nothing_changes_before_the_day(user_client, make_client):
    headers = _token(user_client)
    _schedule("alice", suspended_from=SOON, delete_after=LATER)
    me = user_client.get(ME).json()
    assert me["suspended"] is False
    assert (datetime.fromisoformat(me["suspended_from"]), datetime.fromisoformat(me["delete_after"])) == (SOON, LATER)
    for client, extra in ((user_client, {}), (make_client(), headers)):
        r = client.post("/api/sites", json={"name": f"site-{len(extra)}"}, headers=extra)
        assert r.status_code == 201, r.text
        assert client.get("/api/sites", headers=extra).status_code == 200


def test_username_and_email_stay_taken(user_client, make_client):
    give_email("alice", "alice@example.com")
    _suspend()
    c = make_client()
    r = c.post("/api/register", json={"username": "alice", "password": "a long enough one 123"})
    assert _said(r) == (400, "username_exists")
    register(c, "bob")
    login(c, "bob")
    me = c.get(ME).json()["id"]
    assert _said(c.put(f"/api/users/{me}", json={"username": "alice"})) == (409, "username_taken")
    r = c.put(f"/api/users/{me}", json={"email": "alice@example.com", "current_password": PASSWORD})
    assert _said(r) == (409, "email_taken")

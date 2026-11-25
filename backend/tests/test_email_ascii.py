"""An address IPMaze stores or mails to is ASCII (#434): many SMTP servers
don't take an internationalised (SMTPUTF8) one, so the recovery or
invitation mail would be lost silently. An international domain works in
its `xn--` form, stored as typed."""

from __future__ import annotations

import pytest
from sqlmodel import Session

from api_errors import ApiError
from dependencies import engine
from invitations import resolve
from tests.conftest import PASSWORD, login

UNICODE = ["δοκιμή@example.com", "user@bücher.example"]


def _register(client, username, email):
    return client.post("/api/register", json={"username": username, "password": PASSWORD, "email": email})


@pytest.mark.parametrize("email", UNICODE)
def test_registering_with_a_unicode_address_is_refused(client, email):
    r = _register(client, "alice", email)
    assert r.status_code == 422, r.text
    assert r.json()["detail"][0]["type"] == "email_not_ascii"


def test_an_international_domain_is_kept_in_its_ascii_form(client):
    r = _register(client, "alice", "  Alice@XN--BCHER-KVA.example ")
    assert r.status_code == 200, r.text
    login(client, "alice")
    assert client.get("/api/users/me").json()["email"] == "alice@xn--bcher-kva.example"


@pytest.mark.parametrize("email", UNICODE)
def test_moving_the_email_to_a_unicode_address_is_refused(user_client, email):
    me = user_client.get("/api/users/me").json()
    r = user_client.put(f"/api/users/{me['id']}", json={"email": email, "current_password": PASSWORD})
    assert r.status_code == 422, r.text
    assert r.json()["detail"][0]["type"] == "email_not_ascii"
    assert user_client.get("/api/users/me").json()["email"] == me["email"]


def test_an_invitation_to_a_unicode_address_is_refused():
    """The same answer with mail on or off: it is about the typed text."""
    for smtp in (True, False):
        with Session(engine) as s, pytest.raises(ApiError) as exc:
            resolve(s, "user@bücher.example", smtp)
        assert exc.value.code == "email_not_ascii"


def test_an_invitation_keeps_an_international_domain_ascii(client):
    with Session(engine) as s:
        r = resolve(s, "new@xn--bcher-kva.example", True)
    assert r.email == "new@xn--bcher-kva.example"
    assert r.signup_allowed

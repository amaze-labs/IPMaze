"""An email address counts once the link sent to it is opened (#614). Until
then it waits in `pending_email`: it blocks nobody, receives nothing else, and
the page never says that somebody already has it."""

from __future__ import annotations

import dataclasses
import datetime as dt

import pytest
from sqlmodel import Session, select

import email_confirm as ec
import rate_limit
from dependencies import engine
from models import AuditEvent, User
from rate_limit import RateLimiter
from tests.conftest import PASSWORD, give_email, invite, login, register
from tests.test_concurrent_writes import _while_another_writes
from tests.test_password_reset import CONFIRM as RESET_CONFIRM
from tests.test_password_reset import REQUEST as RESET_REQUEST
from tests.test_password_reset import _token as reset_token
from tests.test_password_reset import _user, smtp  # noqa: F401

LOOKUP = "/api/auth/email-confirmation/lookup"
CONFIRM = "/api/auth/email-confirmation/confirm"
MINE = "/api/users/me/email-confirmation"
TEAM = "team@example.com"
NEW_PASSWORD = "a brand new passphrase for me"

pytestmark = pytest.mark.usefixtures("smtp")


def _signup(client, username, email=TEAM):
    r = client.post("/api/register", json={"username": username, "password": PASSWORD, "email": email})
    assert r.status_code == 200, r.text
    return r


def _signed_in(make_client, username, email=None):
    c = make_client()
    register(c, username)
    if email:
        give_email(username, email)
    login(c, username)
    return c


def _ask(client, email, password=PASSWORD):
    uid = client.get("/api/users/me").json()["id"]
    return client.put(f"/api/users/{uid}", json={"email": email, "current_password": password})


def _link(message) -> str:
    body = message.get_content()
    assert "https://ipmaze.example.com/confirm-email?token=" in body, body
    return body.split("/confirm-email?token=")[1].split()[0]


def _confirm(client, token):
    return client.post(CONFIRM, json={"token": token})


def _me(client):
    me = client.get("/api/users/me").json()
    return me["email"], me["pending_email"], me["email_verified"]


def _audited(action):
    with Session(engine) as s:
        return s.exec(select(AuditEvent).where(AuditEvent.action == action)).all()


def test_a_sign_up_address_waits_for_its_link(client, smtp):  # noqa: F811
    assert client.get("/api/auth/config").json()["email_confirmation_enabled"] is True
    _signup(client, "alice", "  Team@Example.com ")
    assert [m["To"] for m in smtp] == [TEAM]
    login(client, "alice")
    assert _me(client) == (None, TEAM, False)
    token = _link(smtp[0])
    assert token not in str(_user("alice").model_dump())           # hashed at rest
    # Recovery doesn't go to an address nobody has proved.
    client.post(RESET_REQUEST, json={"identifier": TEAM})
    client.post(RESET_REQUEST, json={"identifier": "alice"})
    assert len(smtp) == 1

    # Looking spends nothing: a mail scanner may.
    for _ in range(2):
        r = client.post(LOOKUP, json={"token": token})
        assert r.json() == {"username": "alice", "email": TEAM, "moves": False}
    assert _me(client) == (None, TEAM, False)
    assert _confirm(client, token).status_code == 200
    assert _me(client) == (TEAM, None, True)
    r = _confirm(client, token)                                    # single use
    assert r.status_code == 400 and r.json()["code"] == "email_link_invalid"
    client.post(RESET_REQUEST, json={"identifier": TEAM})
    assert len(smtp) == 2 and reset_token(smtp[1])


def test_the_link_works_without_a_session(client, make_client, smtp):  # noqa: F811
    _signup(client, "alice")
    assert _confirm(make_client(), _link(smtp[0])).status_code == 200
    assert _user("alice").email == TEAM


@pytest.mark.parametrize("token", ["", "nope", "x" * 5000])
def test_a_bad_link_is_refused(client, token):
    for path in (LOOKUP, CONFIRM):
        r = client.post(path, json={"token": token})
        assert r.status_code == 400 and r.json()["code"] == "email_link_invalid", r.text


def test_an_expired_link_is_refused(client, smtp):  # noqa: F811
    _signup(client, "alice")
    with Session(engine) as s:
        user = s.exec(select(User)).one()
        user.email_token_expires_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=1)
        s.add(user)
        s.commit()
    assert _confirm(client, _link(smtp[0])).status_code == 400
    assert _user("alice").email is None


def test_the_latest_link_wins(user_client, smtp):  # noqa: F811
    assert _ask(user_client, TEAM).status_code == 200
    assert user_client.post(MINE).status_code == 200
    first, second = (_link(m) for m in smtp)
    assert _confirm(user_client, first).status_code == 400
    assert _confirm(user_client, second).status_code == 200


def test_a_change_keeps_the_old_address_until_confirmed(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice", "old@example.com")
    r = _ask(alice, TEAM)
    assert r.status_code == 200, r.text
    assert (r.json()["email"], r.json()["pending_email"]) == ("old@example.com", TEAM)
    # Another address takes the place of the first, and voids its link.
    _ask(alice, "third@example.com")
    assert _confirm(alice, _link(smtp[0])).status_code == 400
    assert _me(alice) == ("old@example.com", "third@example.com", True)
    assert _confirm(alice, _link(smtp[1])).status_code == 200
    assert _me(alice) == ("third@example.com", None, True)
    assert len(_audited("user.email.change_requested")) == 2 and len(_audited("user.email.change")) == 1


def test_the_page_never_says_an_address_is_taken(make_client, smtp):  # noqa: F811
    """Same answers for a free and for a taken one; the mailbox is told."""
    alice = _signed_in(make_client, "alice", TEAM)
    free = _signup(make_client(), "bob", "free@example.com")
    taken = _signup(make_client(), "carol", "Team@example.com")
    assert (free.status_code, free.text) == (taken.status_code, taken.text)
    dave = _signed_in(make_client, "dave")
    r = _ask(dave, TEAM)
    assert r.status_code == 200 and r.json()["pending_email"] == TEAM
    assert dave.post(MINE).status_code == 200
    told = [m for m in smtp if m["To"] == TEAM]
    assert len(told) == 3
    for message in told:
        body = message.get_content()
        assert "token=" not in body and '"alice"' in body
        assert "carol" not in body and "dave" not in body
    assert _me(alice) == (TEAM, None, True)


def test_an_unconfirmed_address_goes_to_who_confirms_it(make_client, smtp):  # noqa: F811
    old = _signed_in(make_client, "old")
    give_email("old", TEAM, confirmed=False)
    old.post(RESET_REQUEST, json={"identifier": "old"})
    reset = reset_token(smtp[-1])
    bob = _signed_in(make_client, "bob")
    _ask(bob, TEAM)
    token = _link(smtp[-1])
    assert bob.post(LOOKUP, json={"token": token}).json()["moves"] is True
    assert _me(old) == (TEAM, None, False)                         # not before
    assert _confirm(bob, token).status_code == 200
    assert _me(old) == (None, None, False) and _me(bob) == (TEAM, None, True)
    # The reset link the old account had was sent to that mailbox.
    r = old.post(RESET_CONFIRM, json={"token": reset, "new_password": NEW_PASSWORD})
    assert r.status_code == 400
    moved = next(e for e in _audited("user.email.change") if e.target_label == "old")
    assert (moved.actor_user_id, moved.actor_label) == (None, "link holder")


def test_of_two_waiting_for_one_address_the_first_to_confirm_has_it(make_client, smtp):  # noqa: F811
    for name in ("alice", "bob"):
        _signup(make_client(), name)
    c = make_client()
    first, second = (_link(m) for m in smtp)
    assert _confirm(c, second).status_code == 200
    for path in (LOOKUP, CONFIRM):
        r = c.post(path, json={"token": first})
        assert r.status_code == 409 and r.json()["code"] == "email_taken", r.text
    assert (_user("alice").email, _user("bob").email) == (None, TEAM)


def test_two_confirms_of_one_link_write_once(client, smtp):  # noqa: F811
    _signup(client, "alice")
    token, now = _link(smtp[0]), dt.datetime.now(dt.timezone.utc)
    with Session(engine) as one:
        user = ec.lookup(one, token, now)
        assert _confirm(client, token).status_code == 200
        assert ec.consume(one, user, token, now) is False


def test_an_address_confirmed_meanwhile_is_not_released(client):
    register(client, "old")
    give_email("old", TEAM, confirmed=False)
    with Session(engine) as s:
        seen = s.exec(select(User)).one()
        seen.email                                                 # loaded unconfirmed
        s.expunge(seen)
    give_email("old", TEAM)
    with Session(engine) as s:
        assert ec.release(s, seen) is False


def test_confirming_the_address_one_already_has(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice")
    give_email("alice", TEAM, confirmed=False)
    assert alice.post(MINE).status_code == 200
    assert _me(alice) == (TEAM, TEAM, False)                       # still usable
    assert _confirm(alice, _link(smtp[0])).status_code == 200
    assert _me(alice) == (TEAM, None, True)
    assert len(_audited("user.email.confirm")) == 1
    r = alice.post(MINE)
    assert r.status_code == 409 and r.json()["code"] == "email_nothing_to_confirm"


def test_a_shared_address_goes_to_who_reads_it(make_client, smtp):  # noqa: F811
    """#612: the younger of two accounts, neither of them confirmed."""
    from sqlalchemy import text

    old, young = _signed_in(make_client, "old"), _signed_in(make_client, "young")
    give_email("old", TEAM, confirmed=False)
    with engine.begin() as conn:
        conn.execute(text("UPDATE user SET email = :e, email_key = NULL WHERE username = 'young'"), {"e": TEAM})
    assert young.get("/api/users/me").json()["email_shared"] is True
    r = _ask(young, TEAM)
    assert r.status_code == 200 and r.json()["pending_email"] == TEAM, r.text
    assert _confirm(young, _link(smtp[-1])).status_code == 200
    assert young.get("/api/users/me").json()["email_shared"] is False
    assert _me(old) == (None, None, False) and _me(young) == (TEAM, None, True)


def test_cancelling_voids_the_link(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice", "old@example.com")
    _ask(alice, TEAM)
    assert alice.delete(MINE).status_code == 200
    assert _me(alice) == ("old@example.com", None, True)
    assert _confirm(alice, _link(smtp[0])).status_code == 400


def test_removing_the_email_voids_the_link(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice", "old@example.com")
    _ask(alice, TEAM)
    assert _ask(alice, None).status_code == 200
    assert _me(alice) == (None, None, False)
    assert _confirm(alice, _link(smtp[0])).status_code == 400


def test_a_new_password_voids_the_link(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice", "old@example.com")
    _ask(alice, TEAM)
    r = alice.post("/api/users/me/password", json={"old_password": PASSWORD, "new_password": NEW_PASSWORD})
    assert r.status_code == 200, r.text
    assert _confirm(alice, _link(smtp[0])).status_code == 400
    assert _user("alice").email == "old@example.com"


@pytest.mark.parametrize("confirmed", [True, False])
def test_a_reset_voids_the_link_and_confirms_the_address(make_client, smtp, confirmed):  # noqa: F811
    alice = _signed_in(make_client, "alice")
    give_email("alice", "old@example.com", confirmed=confirmed)
    before = _user("alice").email_verified_at
    _ask(alice, TEAM)
    alice.post(RESET_REQUEST, json={"identifier": "alice"})
    assert smtp[-1]["To"] == "old@example.com"
    r = alice.post(RESET_CONFIRM, json={"token": reset_token(smtp[-1]), "new_password": NEW_PASSWORD})
    assert r.status_code == 200, r.text
    assert _confirm(alice, _link(smtp[0])).status_code == 400
    user = _user("alice")
    assert user.email == "old@example.com" and user.pending_email is None
    assert user.email_verified_at is not None and (not confirmed or user.email_verified_at == before)


def test_an_address_waiting_does_not_stop_an_invitation(user_client, make_client, smtp):  # noqa: F811
    _signup(make_client(), "bob")
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    invite(user_client, tenant, TEAM, "viewer")
    token = smtp[-1].get_content().split("/invite?token=")[1].split()[0]
    nina = make_client()
    r = nina.post("/api/invitations/link/register",
                  json={"token": token, "username": "nina", "password": PASSWORD})
    assert r.status_code == 200, r.text
    assert _me(nina) == (TEAM, None, True)
    assert _confirm(nina, _link(smtp[0])).json()["code"] == "email_taken"


def test_only_a_browser_session_handles_its_link(user_client, make_client):
    token = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}).json()["token"]
    anon = make_client()
    for call in (anon.post, anon.delete):
        assert call(MINE).status_code == 401
        assert call(MINE, headers={"Authorization": f"Bearer {token}"}).status_code == 403


def test_a_wrong_password_sends_nothing(user_client, smtp):  # noqa: F811
    assert _ask(user_client, TEAM, password="not the password").status_code == 403
    assert smtp == [] and _me(user_client) == (None, None, False)


@pytest.fixture
def budgets(monkeypatch):
    import routers.users as users_router

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    # Counted in memory for the whole run: not on the other tests' budget.
    monkeypatch.setattr(users_router, "register_limiter", RateLimiter(10_000, 60))
    for name in ("signup", "confirm"):
        monkeypatch.setitem(rate_limit._MAIL_LIMITS, name, {
            "recipient": RateLimiter(3, 3600), "address": RateLimiter(10, 3600),
            "sender": RateLimiter(10, 3600), "client": RateLimiter(20, 3600),
            "instance": RateLimiter(100, 3600),
        })
    return rate_limit._MAIL_LIMITS


def test_mail_is_capped(user_client, smtp, budgets):  # noqa: F811
    _ask(user_client, TEAM)
    codes = [user_client.post(MINE).status_code for _ in range(4)]
    assert codes == [200, 200, 429, 429] and len(smtp) == 3
    assert _confirm(user_client, _link(smtp[-1])).status_code == 200   # the last one sent still works


def test_over_the_budget_nothing_changes(client, smtp, budgets):  # noqa: F811
    """Nobody is left waiting for a mail that was never sent."""
    register(client, "alice")
    login(client, "alice")
    assert _ask(client, "first@example.com").status_code == 200
    budgets["confirm"]["client"] = budgets["signup"]["client"] = RateLimiter(1, 3600)
    assert _ask(client, "second@example.com").status_code == 200
    r = _ask(client, "third@example.com")
    assert r.status_code == 429 and r.json()["code"] == "email_link_limit", r.text
    assert _me(client) == (None, "second@example.com", False)
    # Resends and changes over their budget don't stop a sign-up.
    _signup(client, "bob", "bob@example.com")
    r = client.post("/api/register", json={"username": "carol", "password": PASSWORD, "email": "carol@example.com"})
    assert r.status_code == 429 and r.json()["code"] == "email_link_limit", r.text
    with Session(engine) as s:
        assert s.exec(select(User).where(User.username == "carol")).first() is None
    assert len(smtp) == 3


@pytest.mark.parametrize("name, named", [("alice", True), ("call us at evil.example", False), ("evil.example/x", False)])
def test_the_mail_repeats_only_a_plain_name(client, smtp, name, named):  # noqa: F811
    _signup(client, name)
    assert (name in smtp[0].get_content()) is named
    assert "IPMaze account" in smtp[0].get_content()


def _write(username, **values):
    def write(session):
        user = session.exec(select(User).where(User.username == username)).one()
        for key, value in values.items():
            setattr(user, key, value)
        session.add(user)
    return write


def test_a_resend_never_links_an_address_it_was_not_mailed_to(make_client, smtp):  # noqa: F811
    """The address changes while the link of the previous one is sent again."""
    alice = _signed_in(make_client, "alice")
    _ask(alice, "old@example.com")
    r = _while_another_writes(
        _write("alice", pending_email=TEAM, email_token_hash=ec.hash_token("the new link")),
        lambda: alice.post(MINE),
    )
    assert r.status_code == 503 and len(smtp) == 1, r.text
    assert _user("alice").email_token_hash == ec.hash_token("the new link")
    assert _confirm(alice, _link(smtp[0])).status_code == 400


def test_a_new_password_drops_an_address_entered_meanwhile(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice")
    r = _while_another_writes(
        _write("alice", pending_email=TEAM, email_token_hash=ec.hash_token("x"), password_reset_token_hash=ec.hash_token("y")),
        lambda: alice.post("/api/users/me/password", json={"old_password": PASSWORD, "new_password": NEW_PASSWORD}),
    )
    assert r.status_code == 200, r.text
    user = _user("alice")
    assert (user.pending_email, user.email_token_hash, user.password_reset_token_hash) == (None, None, None)


def test_the_old_password_enters_no_address_once_it_changed(make_client, smtp):  # noqa: F811
    alice = _signed_in(make_client, "alice")
    r = _while_another_writes(_write("alice", session_version=9), lambda: _ask(alice, TEAM))
    assert r.status_code == 503 and smtp == [], r.text
    assert _user("alice").pending_email is None


def test_no_reset_link_goes_to_the_mailbox_just_left(make_client, smtp):  # noqa: F811
    _signed_in(make_client, "alice", TEAM)
    r = _while_another_writes(
        _write("alice", email="new@example.com"),
        lambda: make_client().post(RESET_REQUEST, json={"identifier": "alice"}),
    )
    assert r.status_code == 200 and smtp == []
    assert _user("alice").password_reset_token_hash is None


@pytest.mark.parametrize("off", ["smtp", "oidc"])
def test_off_without_mail_or_with_a_provider(client, monkeypatch, off):
    if off == "smtp":
        monkeypatch.delenv("SMTP_HOST")
    else:
        settings = type("S", (), {"button_label": "SSO"})()
        monkeypatch.setattr(ec, "auth_config", dataclasses.replace(ec.auth_config, mode="oidc", oidc=settings))
    for path in (LOOKUP, CONFIRM):
        assert client.post(path, json={"token": "x"}).status_code == 404
    register(client, "alice")
    login(client, "alice")
    assert client.post(MINE).status_code == 404
    assert client.get("/api/auth/config").json()["email_confirmation_enabled"] is False


def test_mail_switched_off_later_takes_the_address_as_typed(user_client, smtp, monkeypatch):  # noqa: F811
    """Back to #612's rule: nobody is left waiting for a link."""
    _ask(user_client, TEAM)
    monkeypatch.delenv("SMTP_HOST")
    assert _ask(user_client, TEAM).status_code == 200
    assert _me(user_client) == (TEAM, None, False)


@pytest.fixture
def at(monkeypatch):
    """Send the next requests from this client address."""
    import routers.email_confirm as confirm_router
    import routers.users as users_router

    def _at(ip):
        for router in (users_router, confirm_router):
            monkeypatch.setattr(router, "rate_key", lambda _request: ip)
    return _at


def test_a_change_of_address_has_its_own_share_of_the_budget(make_client, smtp, budgets, at):  # noqa: F811
    """What one client asks for an address doesn't stop another's link."""
    bob, alice = _signed_in(make_client, "bob"), _signed_in(make_client, "alice")
    at("198.51.100.1")
    assert _ask(bob, TEAM).status_code == 200
    assert [bob.post(MINE).status_code for _ in range(3)] == [200, 200, 429]
    # Another account from the same client has no share of its own.
    carol = _signed_in(make_client, "carol")
    assert _ask(carol, TEAM.upper()).status_code == 429
    at("203.0.113.9")
    assert _ask(alice, TEAM).status_code == 200
    assert _confirm(alice, _link(smtp[-1])).status_code == 200
    assert _me(alice) == (TEAM, None, True)


def test_a_sign_up_has_its_own_share_of_the_budget(client, smtp, budgets, at):  # noqa: F811
    def signup(name):
        body = {"username": name, "password": PASSWORD, "email": TEAM}
        return client.post("/api/register", json=body).status_code

    at("198.51.100.1")
    assert [signup(f"a{n}") for n in range(4)] == [200, 200, 200, 429]
    at("203.0.113.9")
    assert signup("alice") == 200
    assert _confirm(client, _link(smtp[-1])).status_code == 200
    assert _user("alice").email == TEAM


def test_one_mailbox_is_never_flooded(client, smtp, budgets, at):  # noqa: F811
    """Every client together: 10 an hour."""
    codes = []
    for n in range(12):
        at(f"198.51.100.{n}")
        body = {"username": f"a{n}", "password": PASSWORD, "email": TEAM}
        codes.append(client.post("/api/register", json=body).status_code)
    assert codes == [200] * 10 + [429] * 2 and len(smtp) == 10

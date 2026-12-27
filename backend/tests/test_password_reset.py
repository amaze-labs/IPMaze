"""Forgot-password flow: an emailed link with a hashed, single-use,
30-minute token. Off (404) unless SMTP is configured. The request endpoint
must not tell an attacker whether an account exists — same status, same
body, same work, whatever they type."""

from __future__ import annotations

import datetime as dt
import hashlib
import re

import pytest
from sqlmodel import Session, select

from tests.conftest import give_email

PASSWORD = "correct horse battery staple"
NEW_PASSWORD = "a brand new passphrase for me"
REQUEST = "/api/auth/password-reset/request"
CONFIRM = "/api/auth/password-reset/confirm"


@pytest.fixture
def smtp(monkeypatch):
    """SMTP "configured", deliveries captured instead of sent."""
    import mailer

    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("SMTP_FROM", "IPMaze <noreply@ipmaze.test>")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com/")
    sent: list = []
    monkeypatch.setattr(mailer, "deliver", lambda message: sent.append(message))
    return sent


def _register(client, username, email=None):
    r = client.post("/api/register", json={"username": username, "password": PASSWORD})
    assert r.status_code == 200, r.text
    if email:
        give_email(username, email)


def _login(client, username, password=PASSWORD):
    return client.post("/api/login", json={"username": username, "password": password})


def _token(message) -> str:
    m = re.search(r"/reset-password\?token=([A-Za-z0-9_\-]+)", message.get_content())
    assert m, message.get_content()
    return m.group(1)


def _user(username):
    from dependencies import engine
    from models import User

    with Session(engine) as s:
        return s.exec(select(User).where(User.username == username)).one()


def test_auth_config_advertises_reset_only_with_smtp(client, monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    assert client.get("/api/auth/config").json()["password_reset_enabled"] is False
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    assert client.get("/api/auth/config").json()["password_reset_enabled"] is True


@pytest.mark.parametrize("base", [None, "", "ipmaze.example.com", "ftp://ipmaze.example.com",
                                  "https://", "https://ipmaze.example.com/?next=x",
                                  "https://ipmaze.example.com:99999", "https://ipmaze.example.com:abc",
                                  "https://ipmaze.example.com:0", "https://user:pass@ipmaze.example.com"])
def test_reset_is_off_without_a_valid_public_base_url(client, monkeypatch, base):
    """#336: SMTP alone is not enough — without a trusted address for the
    link, the feature is off rather than trusting the request's Host."""
    import mailer

    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    if base is None:
        monkeypatch.delenv("PUBLIC_BASE_URL", raising=False)
    else:
        monkeypatch.setenv("PUBLIC_BASE_URL", base)
    sent: list = []
    monkeypatch.setattr(mailer, "deliver", lambda message: sent.append(message))
    _register(client, "alice", "alice@example.com")
    assert client.get("/api/auth/config").json()["password_reset_enabled"] is False
    assert client.post(REQUEST, json={"identifier": "alice"}).status_code == 404
    assert client.post(CONFIRM, json={"token": "x", "new_password": NEW_PASSWORD}).status_code == 404
    assert sent == []
    assert mailer.misconfiguration() is not None


@pytest.mark.parametrize("smtp_host", ["", "smtp.test"])
@pytest.mark.parametrize("base,problem", [
    ("ipam.example.com", "is not an absolute http(s):// URL"),
    ("https://ipam.example.com/?next=x", "has a query or a fragment"),
    ("https://admin:hunter2@ipam.example.com", "contains a username or a password"),
    ("https://ipam.example.com:99999", "has an invalid port (it must be a number from 1 to 65535)"),
    ("https://ipam.example.com:65536", "has an invalid port (it must be a number from 1 to 65535)"),
    ("https://ipam.example.com:abc", "has an invalid port (it must be a number from 1 to 65535)"),
    ("https://ipam.example.com:0", "has an invalid port (it must be a number from 1 to 65535)"),
])
def test_misconfiguration_says_what_is_wrong(monkeypatch, smtp_host, base, problem):
    """Without SMTP too: passkeys go off with the address."""
    import mailer

    monkeypatch.setenv("SMTP_HOST", smtp_host)
    monkeypatch.setenv("PUBLIC_BASE_URL", base)
    why = mailer.misconfiguration()
    assert f"PUBLIC_BASE_URL {problem}. " in why
    assert "passkeys" in why
    assert base not in why and "hunter2" not in why


@pytest.mark.parametrize("base", ["https://ipam.example.com:8443", "https://ipam.example.com:65535"])
def test_a_port_of_ones_own_is_fine(monkeypatch, base):
    import mailer

    monkeypatch.setenv("PUBLIC_BASE_URL", base)
    assert mailer.public_base_url() == base
    assert mailer.misconfiguration() is None


def test_misconfiguration_is_silent_when_email_is_off_or_complete(monkeypatch):
    import mailer

    monkeypatch.delenv("SMTP_HOST", raising=False)
    monkeypatch.delenv("PUBLIC_BASE_URL", raising=False)
    assert mailer.misconfiguration() is None
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    assert mailer.misconfiguration() is None


def test_the_link_ignores_a_forged_host_header(client, smtp):
    """#336: password-reset poisoning. Whatever Host the request claims, the
    emailed link points at PUBLIC_BASE_URL."""
    _register(client, "alice", "alice@example.com")
    r = client.post(REQUEST, json={"identifier": "alice"},
                    headers={"Host": "attacker.example", "X-Forwarded-Host": "attacker.example"})
    assert r.status_code == 200, r.text
    assert len(smtp) == 1
    body = smtp[0].get_content()
    assert "attacker.example" not in body
    assert f"https://ipmaze.example.com/reset-password?token={_token(smtp[0])}" in body


def test_endpoints_are_404_without_smtp(client, monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    assert client.post(REQUEST, json={"identifier": "alice"}).status_code == 404
    assert client.post(CONFIRM, json={"token": "x", "new_password": NEW_PASSWORD}).status_code == 404


def test_request_never_reveals_whether_an_account_exists(client, smtp):
    _register(client, "alice", "alice@example.com")
    _register(client, "bob")                      # local user without an email
    answers = set()
    for ident in ("alice@example.com", "ALICE@example.com ", "alice", "bob", "nobody",
                  "nobody@example.com", "", "not an email @", "x" * 300):
        r = client.post(REQUEST, json={"identifier": ident})
        assert r.status_code == 200, (ident, r.text)
        answers.add(r.text)
    assert len(answers) == 1                      # byte-identical, whatever was typed
    # Only alice can be reached — by email (any case) or by username.
    assert len(smtp) == 3 and {m["To"] for m in smtp} == {"alice@example.com"}
    assert all("reset-password?token=" in m.get_content() for m in smtp)
    token = _token(smtp[-1])
    alice = _user("alice")
    assert alice.password_reset_token_hash == hashlib.sha256(token.encode()).hexdigest()   # hashed at rest
    assert alice.password_reset_expires_at is not None
    assert _user("bob").password_reset_token_hash is None


def test_confirm_sets_the_password_once_and_revokes_sessions(client, smtp):
    _register(client, "alice", "alice@example.com")
    assert _login(client, "alice").status_code == 200
    assert client.get("/api/users/me").status_code == 200
    client.post(REQUEST, json={"identifier": "alice"})
    token = _token(smtp[-1])

    r = client.post(CONFIRM, json={"token": token, "new_password": NEW_PASSWORD})
    assert r.status_code == 200, r.text
    assert client.get("/api/users/me").status_code == 401           # every session revoked
    assert _login(client, "alice", PASSWORD).status_code == 401
    assert _login(client, "alice", NEW_PASSWORD).status_code == 200
    # Single use.
    assert client.post(CONFIRM, json={"token": token, "new_password": NEW_PASSWORD + "!"}).status_code == 400
    assert _user("alice").password_reset_token_hash is None


def test_confirm_rejects_bad_expired_and_weak(client, smtp):
    _register(client, "alice", "alice@example.com")
    r = client.post(CONFIRM, json={"token": "nope", "new_password": NEW_PASSWORD})
    assert r.status_code == 400 and "invalid or has expired" in r.text
    client.post(REQUEST, json={"identifier": "alice"})
    token = _token(smtp[-1])

    # Policy applies; a refused password does not burn the token.
    r = client.post(CONFIRM, json={"token": token, "new_password": "short"})
    assert r.status_code == 400 and "errors" in r.json()["detail"]
    assert _user("alice").password_reset_token_hash is not None

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        u = s.exec(select(User).where(User.username == "alice")).one()
        u.password_reset_expires_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=1)
        s.add(u)
        s.commit()
    assert client.post(CONFIRM, json={"token": token, "new_password": NEW_PASSWORD}).status_code == 400
    assert _login(client, "alice", PASSWORD).status_code == 200     # nothing changed


def test_a_new_request_replaces_the_previous_token(client, smtp):
    _register(client, "alice", "alice@example.com")
    client.post(REQUEST, json={"identifier": "alice"})
    first = _token(smtp[-1])
    client.post(REQUEST, json={"identifier": "alice"})
    second = _token(smtp[-1])
    assert first != second
    assert client.post(CONFIRM, json={"token": first, "new_password": NEW_PASSWORD}).status_code == 400
    assert client.post(CONFIRM, json={"token": second, "new_password": NEW_PASSWORD}).status_code == 200


def test_request_is_rate_limited_per_ip(client, smtp, monkeypatch):
    import rate_limit

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    _register(client, "alice", "alice@example.com")
    codes = [client.post(REQUEST, json={"identifier": "alice"}).status_code for _ in range(4)]
    assert codes[:3] == [200, 200, 200] and codes[3] == 429


def test_confirm_raced_by_another_confirm_is_400(client, smtp, monkeypatch):
    """Consumed once (#409): a concurrent confirm with the same token commits
    between this request's lookup and its write. Deterministic, no threads:
    the lookup is wrapped so the competing reset lands through a side
    session right after it. Only the first one may change the password."""
    import password_reset as pr
    from dependencies import engine, get_password_hash
    from models import User

    other = "the password the other request set"
    _register(client, "alice", "alice@example.com")
    client.post(REQUEST, json={"identifier": "alice"})
    token = _token(smtp[-1])
    original = pr.lookup

    def wrapper(*args, **kwargs):
        user = original(*args, **kwargs)
        if user is not None:
            with Session(engine) as s:
                u = s.get(User, user.id)
                u.password_hash = get_password_hash(other)
                u.session_version += 1
                s.add(u)
                pr.clear(s, u)
                s.commit()
        return user

    monkeypatch.setattr(pr, "lookup", wrapper)
    r = client.post(CONFIRM, json={"token": token, "new_password": NEW_PASSWORD})
    assert r.status_code == 400, r.text
    assert r.json()["code"] == "password_reset_link_invalid"
    monkeypatch.setattr(pr, "lookup", original)
    assert _login(client, "alice", NEW_PASSWORD).status_code == 401
    assert _login(client, "alice", other).status_code == 200
    assert _user("alice").password_reset_token_hash is None


def _pending_link(client, smtp) -> str:
    _register(client, "dave", "dave@example.com")
    assert client.post(REQUEST, json={"identifier": "dave"}).status_code == 200
    assert _login(client, "dave").status_code == 200
    return _token(smtp[-1])


def test_a_password_change_voids_a_pending_link(client, smtp):
    """#543: whoever holds the old link must not undo the change."""
    token = _pending_link(client, smtp)
    r = client.post("/api/users/me/password", json={"old_password": PASSWORD, "new_password": NEW_PASSWORD})
    assert r.status_code == 200, r.text
    r = client.post(CONFIRM, json={"token": token, "new_password": "yet another long passphrase"})
    assert r.status_code == 400, r.text
    assert _login(client, "dave", NEW_PASSWORD).status_code == 200


def test_an_email_change_voids_a_pending_link(client, smtp):
    """#543: the link sits in the mailbox the account just moved away from."""
    token = _pending_link(client, smtp)
    me = client.get("/api/users/me").json()
    r = client.put(f"/api/users/{me['id']}", json={"email": "dave@example.org", "current_password": PASSWORD})
    assert r.status_code == 200, r.text
    # The account moves when the new address is confirmed (#614).
    link = smtp[-1].get_content().split("/confirm-email?token=")[1].split()[0]
    r = client.post("/api/auth/email-confirmation/confirm", json={"token": link})
    assert r.status_code == 200, r.text
    r = client.post(CONFIRM, json={"token": token, "new_password": NEW_PASSWORD})
    assert r.status_code == 400, r.text


def test_another_profile_edit_keeps_the_pending_link(client, smtp):
    token = _pending_link(client, smtp)
    me = client.get("/api/users/me").json()
    r = client.put(f"/api/users/{me['id']}", json={"email": "dave@example.com", "username": "dave2"})
    assert r.status_code == 200, r.text
    assert client.post(CONFIRM, json={"token": token, "new_password": NEW_PASSWORD}).status_code == 200


@pytest.mark.parametrize("password", ["", "x" * 129])
def test_confirm_refuses_what_the_login_refuses(client, smtp, password, monkeypatch):
    """A 200-character password was set, then no login could take it (#558)."""
    import dependencies

    monkeypatch.setattr(dependencies, "password_policy", dependencies.PasswordPolicy(enabled=False))
    token = _pending_link(client, smtp)
    r = client.post(CONFIRM, json={"token": token, "new_password": password})
    assert r.status_code == 422, r.text
    r = client.post(CONFIRM, json={"token": token, "new_password": "y" * 128})
    assert r.status_code == 200, r.text
    assert _login(client, "dave", "y" * 128).status_code == 200

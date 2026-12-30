"""Workspace invitations, admin side (#304): create / list / cancel, and the
direct add being gone."""

from __future__ import annotations


from tests.conftest import give_email, invite, join, login, register

SHAPE = {"id", "identifier", "role", "invited_by", "created_at", "expires_at", "access_ends_at", "sites"}


def _tenant(user_client) -> str:
    return user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]


def _bob(make_client, email="bob@example.com"):
    c = make_client()
    register(c, "bob")
    give_email("bob", email)
    return c


def test_create_answers_the_same_for_anyone(user_client, make_client, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    import mailer

    monkeypatch.setattr(mailer, "send", lambda *a: None)
    t = _tenant(user_client)
    _bob(make_client)
    for ident in ("bob", "nobody", "bob@example.com", "new@example.com"):
        r = user_client.post(
            f"/api/tenants/{t}/invitations", json={"identifier": ident, "role": "viewer"}
        )
        assert r.status_code == 201 and set(r.json()) == SHAPE
        assert r.json()["invited_by"] == "alice"
    members = user_client.get(f"/api/tenants/{t}/members").json()
    assert [m["username"] for m in members] == ["alice"]


def test_an_email_invitation_without_mail_is_refused_for_any_address(user_client, make_client):
    """#410: without mail there is no link, and an email is never bound to an
    account — so it's a 422 whether or not an account carries the address."""
    t = _tenant(user_client)
    _bob(make_client)
    for ident in ("bob@example.com", "new@example.com"):
        r = user_client.post(
            f"/api/tenants/{t}/invitations", json={"identifier": ident, "role": "viewer"}
        )
        assert r.status_code == 422, r.text
        assert r.json()["code"] == "invitation_email_needs_mail"
    # A username still works without mail: it shows in that account's app.
    r = user_client.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "viewer"})
    assert r.status_code == 201


def test_bad_role_is_422(user_client):
    t = _tenant(user_client)
    r = user_client.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "root"})
    assert r.status_code == 422


def test_non_member_cannot_invite(user_client, make_client):
    t = _tenant(user_client)
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "viewer"})
    assert r.status_code == 403
    assert other.get(f"/api/tenants/{t}/invitations").status_code == 403


def test_manager_cannot_invite(user_client, make_client):
    t = _tenant(user_client)
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    join(user_client, other, t, "carol", "manager")
    r = other.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "viewer"})
    assert r.status_code == 403


def test_existing_member_is_409(user_client):
    t = _tenant(user_client)
    r = user_client.post(f"/api/tenants/{t}/invitations", json={"identifier": "alice", "role": "viewer"})
    assert r.status_code == 409
    assert r.json()["detail"] == "Already a member of this workspace"


def test_reinviting_replaces_the_pending_one(user_client, make_client):
    t = _tenant(user_client)
    _bob(make_client)
    first = invite(user_client, t, "bob", "viewer")
    second = invite(user_client, t, "bob", "manager")
    rows = user_client.get(f"/api/tenants/{t}/invitations").json()
    assert [r["id"] for r in rows] == [second["id"]] and first["id"] != second["id"]
    assert rows[0]["role"] == "manager"


def test_list_is_newest_first(user_client):
    t = _tenant(user_client)
    invite(user_client, t, "one", "viewer")
    invite(user_client, t, "two", "viewer")
    rows = user_client.get(f"/api/tenants/{t}/invitations").json()
    assert [r["identifier"] for r in rows] == ["two", "one"]


def test_cancel(user_client):
    t = _tenant(user_client)
    other_t = user_client.post("/api/tenants", json={"name": "other"}).json()["id"]
    inv = invite(user_client, t, "bob", "viewer")
    # another tenant's id in this tenant's path: 404, row untouched
    assert user_client.delete(f"/api/tenants/{other_t}/invitations/{inv['id']}").status_code == 404
    assert len(user_client.get(f"/api/tenants/{t}/invitations").json()) == 1
    r = user_client.delete(f"/api/tenants/{t}/invitations/{inv['id']}")
    assert r.status_code == 200 and r.json() == {"message": "Invitation cancelled"}
    assert user_client.get(f"/api/tenants/{t}/invitations").json() == []


def test_direct_add_is_gone(user_client):
    t = _tenant(user_client)
    r = user_client.post(f"/api/tenants/{t}/members", json={"identifier": "bob", "role": "viewer"})
    assert r.status_code == 405


def test_email_is_sent_only_with_smtp(user_client, monkeypatch):
    import mailer

    t = _tenant(user_client)
    sent: list = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, text: sent.append((to, subject, text)))
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    invite(user_client, t, "bob@example.com", "viewer")
    assert len(sent) == 1
    to, subject, body = sent[0]
    assert to == "bob@example.com" and "acme" in subject
    assert "https://ipmaze.example.com/invite?token=" in body   # PUBLIC_BASE_URL, never the request (#336)
    sent.clear()
    monkeypatch.delenv("SMTP_HOST", raising=False)
    r = user_client.post(
        f"/api/tenants/{t}/invitations", json={"identifier": "carol@example.com", "role": "viewer"}
    )
    assert r.status_code == 422 and sent == []


def test_a_line_break_in_the_workspace_name_stays_out_of_the_email():
    from invitations import email_text

    for text in email_text(
        inviter="alice", tenant_name="ac\r\nme", role="viewer", link="https://x", has_account=True
    ):
        assert '"ac me"' in text


def test_create_is_rate_limited(user_client, monkeypatch):
    import rate_limit
    from routers import tenants

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(tenants, "invitation_create_limiter", rate_limit.RateLimiter(capacity=2, window_seconds=60.0))
    t = _tenant(user_client)
    body = {"identifier": "x", "role": "viewer"}
    assert user_client.post(f"/api/tenants/{t}/invitations", json=body).status_code == 201
    assert user_client.post(f"/api/tenants/{t}/invitations", json=body).status_code == 201
    assert user_client.post(f"/api/tenants/{t}/invitations", json=body).status_code == 429


def test_a_legacy_invalid_stored_email_does_not_break_invite(user_client, make_client, monkeypatch):
    """An address stored before validation existed must not turn the invite
    of that account into a 500 (a status-code oracle) — it just isn't emailed."""
    import mailer
    from sqlmodel import Session, select

    from dependencies import engine
    from models import User

    sent: list = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, text: sent.append(to))
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    t = _tenant(user_client)
    _bob(make_client)
    with Session(engine) as s:
        bob = s.exec(select(User).where(User.username == "bob")).one()
        bob.email = "not an address"
        s.add(bob)
        s.commit()
    r = user_client.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "viewer"})
    assert r.status_code == 201, r.text
    assert set(r.json()) == SHAPE
    assert sent == []

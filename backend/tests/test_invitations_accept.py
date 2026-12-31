"""Workspace invitations, invitee side (#304): in the app and by link."""

from __future__ import annotations

import datetime as dt
import re
from uuid import UUID

import pytest
from sqlmodel import Session, select

from tests.conftest import PASSWORD, delete_account, give_email, invite, login, register


def _tenant(user_client) -> str:
    return user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]


def _user(make_client, username, email=None):
    c = make_client()
    register(c, username)
    if email:
        give_email(username, email)
    login(c, username)
    return c


def _members(client, tenant):
    return {m["username"]: m["role"] for m in client.get(f"/api/tenants/{tenant}/members").json()}


def _capture(monkeypatch):
    import mailer

    sent: list = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, text: sent.append((to, subject, text)))
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    return sent


def _token(sent) -> str:
    return re.search(r"/invite\?token=([\w-]+)", sent[-1][2]).group(1)


def test_in_app_accept_joins_with_the_role(user_client, make_client):
    t = _tenant(user_client)
    bob = _user(make_client, "bob")
    invite(user_client, t, "bob", "manager")
    rows = bob.get("/api/invitations").json()
    assert len(rows) == 1
    assert rows[0]["tenant_name"] == "acme" and rows[0]["invited_by"] == "alice"
    r = bob.post(f"/api/invitations/{rows[0]['id']}/accept")
    assert r.status_code == 200 and r.json()["tenant_id"] == t
    assert _members(user_client, t)["bob"] == "manager"
    assert bob.get("/api/invitations").json() == []


def test_decline_leaves_no_membership(user_client, make_client):
    t = _tenant(user_client)
    bob = _user(make_client, "bob")
    invite(user_client, t, "bob", "viewer")
    rid = bob.get("/api/invitations").json()[0]["id"]
    r = bob.post(f"/api/invitations/{rid}/decline")
    assert r.status_code == 200 and r.json()["tenant_id"] == t
    assert "bob" not in _members(user_client, t)
    assert bob.get("/api/invitations").json() == []
    assert bob.post(f"/api/invitations/{rid}/accept").status_code == 404


def test_someone_else_cannot_accept_my_invitation(user_client, make_client):
    t = _tenant(user_client)
    bob = _user(make_client, "bob")
    carol = _user(make_client, "carol")
    inv = invite(user_client, t, "bob", "viewer")
    assert carol.post(f"/api/invitations/{inv['id']}/accept").status_code == 404
    assert carol.post(f"/api/invitations/{inv['id']}/decline").status_code == 404
    assert len(bob.get("/api/invitations").json()) == 1


def test_later_registrant_with_the_email_does_not_see_it(user_client, make_client, monkeypatch):
    _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    carol = _user(make_client, "carol", "new@example.com")
    assert carol.get("/api/invitations").json() == []


def test_link_lookup_and_accept(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    bob = _user(make_client, "bob", "bob@example.com")
    invite(user_client, t, "bob@example.com", "viewer")
    token = _token(sent)
    anon = make_client()
    r = anon.post("/api/invitations/link/lookup", json={"token": token})
    assert r.status_code == 200, r.text
    body = r.json()
    # An email invitation is its link only (#410): unbound, and it may
    # create the account — the page offers signing in too.
    assert body["tenant_name"] == "acme" and body["can_register"] is True and body["bound"] is False
    r = bob.post("/api/invitations/link/accept", json={"token": token})
    assert r.status_code == 200 and r.json()["tenant_id"] == t
    assert _members(user_client, t)["bob"] == "viewer"
    r = bob.post("/api/invitations/link/accept", json={"token": token})
    assert r.status_code == 400
    assert r.json()["detail"] == "This invitation is invalid or has expired."


def test_bound_link_refuses_another_account(user_client, make_client, monkeypatch):
    """A USERNAME invitation is bound: its mailed link is that account's."""
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    bob = _user(make_client, "bob", "bob@example.com")
    carol = _user(make_client, "carol")
    invite(user_client, t, "bob", "viewer")
    r = carol.post("/api/invitations/link/accept", json={"token": _token(sent)})
    assert r.status_code == 403
    assert r.json()["detail"] == "This invitation is for another account"
    assert len(bob.get("/api/invitations").json()) == 1


def test_unbound_link_joins_whoever_is_signed_in(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    bob = _user(make_client, "bob", "shared@example.com")
    carol = _user(make_client, "carol", "carol@example.com")
    invite(user_client, t, "shared@example.com", "viewer")
    assert bob.get("/api/invitations").json() == []
    assert carol.get("/api/invitations").json() == []
    token = _token(sent)
    anon = make_client()
    assert anon.post("/api/invitations/link/lookup", json={"token": token}).json()["bound"] is False
    assert carol.post("/api/invitations/link/accept", json={"token": token}).status_code == 200
    assert _members(user_client, t)["carol"] == "viewer"


def test_link_decline_needs_no_session(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    token = _token(sent)
    anon = make_client()
    assert anon.post("/api/invitations/link/decline", json={"token": token}).status_code == 200
    assert anon.post("/api/invitations/link/lookup", json={"token": token}).status_code == 400
    assert anon.post("/api/invitations/link/decline", json={"token": token}).status_code == 400


def test_link_accept_needs_a_session(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    anon = make_client()
    r = anon.post("/api/invitations/link/accept", json={"token": _token(sent)})
    assert r.status_code == 401


def test_already_a_member_just_consumes_it(user_client, make_client, monkeypatch):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    bob = _user(make_client, "bob", "bob@example.com")
    invite(user_client, t, "bob@example.com", "viewer")
    token = _token(sent)
    # bob joins through a second invitation first
    invite(user_client, t, "bob", "manager")
    rid = bob.get("/api/invitations").json()[0]["id"]
    assert bob.post(f"/api/invitations/{rid}/accept").status_code == 200
    r = bob.post("/api/invitations/link/accept", json={"token": token})
    assert r.status_code == 200
    assert r.json()["message"] == "You're already a member of this workspace"
    assert _members(user_client, t)["bob"] == "manager"


def test_expired_invitation_is_gone(user_client, make_client, monkeypatch):
    from dependencies import engine
    from models import TenantInvitation

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    bob = _user(make_client, "bob", "bob@example.com")
    inv = invite(user_client, t, "bob@example.com", "viewer")
    token = _token(sent)
    with Session(engine) as s:
        row = s.exec(select(TenantInvitation)).one()
        row.expires_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=1)
        s.add(row)
        s.commit()
    assert bob.get("/api/invitations").json() == []
    anon = make_client()
    assert anon.post("/api/invitations/link/lookup", json={"token": token}).status_code == 400
    assert bob.post(f"/api/invitations/{inv['id']}/accept").status_code == 404


def test_deleting_the_tenant_or_the_invitee_drops_it(user_client, make_client):
    from dependencies import engine
    from models import TenantInvitation

    t = _tenant(user_client)
    bob = _user(make_client, "bob")
    invite(user_client, t, "bob", "viewer")
    assert user_client.delete(f"/api/tenants/{t}").status_code == 200
    assert bob.get("/api/invitations").json() == []

    t2 = _tenant(user_client)
    invite(user_client, t2, "bob", "viewer")
    r = delete_account(bob)
    assert r.status_code == 200, r.text
    with Session(engine) as s:
        assert s.exec(select(TenantInvitation)).all() == []


def test_inviter_gone_reads_as_null(user_client, make_client):
    t = _tenant(user_client)
    dave = _user(make_client, "dave")
    join_ = invite(user_client, t, "dave", "admin")
    rid = dave.get("/api/invitations").json()[0]["id"]
    assert dave.post(f"/api/invitations/{rid}/accept").status_code == 200
    owner = user_client.put(f"/api/tenants/{t}/owners/{dave.get('/api/users/me').json()['id']}")
    assert owner.status_code == 200, owner.text
    bob = _user(make_client, "bob")
    invite(user_client, t, "bob", "viewer")
    r = delete_account(user_client)
    assert r.status_code == 200, r.text
    rows = bob.get("/api/invitations").json()
    assert len(rows) == 1 and rows[0]["invited_by"] is None


def test_link_routes_are_rate_limited(make_client, monkeypatch):
    import rate_limit
    from routers import invitations as router

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(router, "invitation_token_limiter", rate_limit.RateLimiter(capacity=2, window_seconds=60.0))
    anon = make_client()
    codes = [anon.post("/api/invitations/link/lookup", json={"token": "x"}).status_code for _ in range(3)]
    assert codes == [400, 400, 429]


# ---------------------------------------------------------------------
# Claimed once (#304): a concurrent request consumes the invitation between
# this request's lookup and its claim. Deterministic, no threads: the lookup
# is wrapped so the row is deleted through a side session before returning.
# ---------------------------------------------------------------------
def _vanish_after_lookup(monkeypatch, module, name):
    from dependencies import engine
    from models import TenantInvitation

    original = getattr(module, name)

    def wrapper(*args, **kwargs):
        inv = original(*args, **kwargs)
        if inv is not None:
            with Session(engine) as side:
                row = side.get(TenantInvitation, inv.id)
                side.delete(row)
                side.commit()
        return inv

    monkeypatch.setattr(module, name, wrapper)


def _memberships(tenant):
    from dependencies import engine
    from models import TenantMembership, User

    with Session(engine) as s:
        return set(
            s.exec(
                select(User.username)
                .join(TenantMembership, TenantMembership.user_id == User.id)
                .where(TenantMembership.tenant_id == tenant)
            ).all()
        )


def test_link_accept_raced_by_another_claim_is_400(user_client, make_client, monkeypatch):
    import uuid

    import invitations

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    carol = _user(make_client, "carol")
    invite(user_client, t, "new@example.com", "viewer")
    _vanish_after_lookup(monkeypatch, invitations, "live_by_token")
    r = carol.post("/api/invitations/link/accept", json={"token": _token(sent)})
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == "This invitation is invalid or has expired."
    assert _memberships(uuid.UUID(t)) == {"alice"}


def test_link_decline_raced_by_another_claim_is_400(user_client, make_client, monkeypatch):
    import invitations

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    _vanish_after_lookup(monkeypatch, invitations, "live_by_token")
    r = make_client().post("/api/invitations/link/decline", json={"token": _token(sent)})
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == "This invitation is invalid or has expired."


def test_in_app_accept_raced_by_another_claim_is_404(user_client, make_client, monkeypatch):
    import uuid

    from routers import invitations as router

    t = _tenant(user_client)
    bob = _user(make_client, "bob")
    invite(user_client, t, "bob", "manager")
    rid = bob.get("/api/invitations").json()[0]["id"]
    _vanish_after_lookup(monkeypatch, router, "_mine_live")
    r = bob.post(f"/api/invitations/{rid}/accept")
    assert r.status_code == 404, r.text
    assert r.json()["detail"] == "Invitation not found"
    assert _memberships(uuid.UUID(t)) == {"alice"}


def test_in_app_decline_raced_by_another_claim_is_404(user_client, make_client, monkeypatch):
    from routers import invitations as router

    t = _tenant(user_client)
    bob = _user(make_client, "bob")
    invite(user_client, t, "bob", "viewer")
    rid = bob.get("/api/invitations").json()[0]["id"]
    _vanish_after_lookup(monkeypatch, router, "_mine_live")
    r = bob.post(f"/api/invitations/{rid}/decline")
    assert r.status_code == 404, r.text
    assert r.json()["detail"] == "Invitation not found"


def test_anonymous_link_decline_is_audited_as_the_link_holder(
    user_client, make_client, monkeypatch
):
    from dependencies import engine
    from models import AuditEvent

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "new@example.com", "viewer")
    r = make_client().post("/api/invitations/link/decline", json={"token": _token(sent)})
    assert r.status_code == 200
    with Session(engine) as s:
        ev = s.exec(
            select(AuditEvent).where(AuditEvent.action == "invitation.decline")
        ).one()
    assert ev.actor_label == "link holder"
    assert ev.target_label == "new@example.com"


# ---------------------------------------------------------------------
# #410: an unverified profile email never receives an invitation
# ---------------------------------------------------------------------

@pytest.mark.parametrize("role", ["viewer", "manager", "admin"])
def test_an_account_changed_to_the_address_never_gets_the_invitation(
    user_client, make_client, monkeypatch, role
):
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    invite(user_client, t, "victim@example.com", role)
    token = _token(sent)
    mallory = _user(make_client, "mallory", "mallory@example.com")
    me = mallory.get("/api/users/me").json()
    r = mallory.put(
        f"/api/users/{me['id']}",
        json={"email": "VICTIM@example.com", "current_password": PASSWORD},
    )
    assert r.status_code == 200, r.text
    assert mallory.get("/api/invitations").json() == []
    # Nor one that has it from before addresses were confirmed (#614).
    give_email("mallory", "victim@example.com", confirmed=False)
    assert mallory.get("/api/invitations").json() == []
    # Only the emailed link joins — the address's owner, signing in with it.
    victim = _user(make_client, "victim")
    r = victim.post("/api/invitations/link/accept", json={"token": token})
    assert r.status_code == 200, r.text
    members = _members(user_client, t)
    assert members["victim"] == role and "mallory" not in members


def test_a_row_bound_by_email_before_the_fix_is_link_only(user_client, make_client, monkeypatch):
    """A pending email invitation bound under the old rule (to whoever had
    the address) is hidden from that account and joins only through its
    link, by anyone holding it."""
    from dependencies import engine
    from models import TenantInvitation

    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    mallory = _user(make_client, "mallory", "victim@example.com")
    invite(user_client, t, "victim@example.com", "admin")
    mallory_id = mallory.get("/api/users/me").json()["id"]
    with Session(engine) as s:
        inv = s.exec(select(TenantInvitation)).one()
        inv.invitee_user_id = UUID(mallory_id)   # what the old resolve stored
        s.add(inv)
        s.commit()
        inv_id = str(inv.id)
    assert mallory.get("/api/invitations").json() == []
    assert mallory.post(f"/api/invitations/{inv_id}/accept").status_code == 404
    anon = make_client()
    lookup = anon.post("/api/invitations/link/lookup", json={"token": _token(sent)}).json()
    assert lookup["bound"] is False
    victim = _user(make_client, "victim")
    assert victim.post("/api/invitations/link/accept", json={"token": _token(sent)}).status_code == 200
    assert "mallory" not in _members(user_client, t)


@pytest.mark.parametrize("scope", ["read", "read-write"])
def test_an_api_token_cannot_accept(user_client, make_client, monkeypatch, scope):
    """A token reaches data, never who can get into a workspace (#561)."""
    sent = _capture(monkeypatch)
    t = _tenant(user_client)
    bob = _user(make_client, "bob", "bob@example.com")
    tok = bob.post("/api/users/me/api-tokens", json={"name": "ci", "scope": scope}).json()["token"]
    script = make_client()
    script.headers["Authorization"] = f"Bearer {tok}"

    invite(user_client, t, "bob", "admin")
    inv = script.get("/api/invitations").json()[0]["id"]      # reading stays open
    assert script.post(f"/api/invitations/{inv}/accept").status_code == 403
    if scope == "read-write":
        r = script.post(f"/api/invitations/{inv}/accept")
        assert r.json()["code"] == "invitation_browser_only"
    invite(user_client, t, "bob@example.com", "admin")
    link = {"token": _token(sent)}
    assert script.post("/api/invitations/link/accept", json=link).status_code == 403
    assert "bob" not in _members(user_client, t)

    assert bob.post("/api/invitations/link/accept", json=link).status_code == 200
    assert _members(user_client, t)["bob"] == "admin"

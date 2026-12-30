"""An access to a tenant that ends on a date (#742): from that moment the
person is not a member, whether or not the hourly job has been there."""

from __future__ import annotations

import ast
import logging
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

import pytest
from fastapi.routing import APIRoute
from sqlmodel import Session, select

import models
import tenant_access
from dependencies import engine
from models import AuditEvent, TenantInvitation, TenantMembership, User
from tenant_access import remove_ended_members
from tests.conftest import invite, join, login, register
from tests.test_account_deletion import _member, _preview, _rows, _workspace
from tests.test_account_schedule import _id
from tests.test_identity_proof import _said
from tests.test_invitations_accept import _capture, _token

END = datetime(2050, 1, 1, 12, tzinfo=timezone.utc)
LATER = END + timedelta(days=30)
NOT_A_MEMBER = (403, "not_a_member")
NOT_FOUND = (404, "member_not_found")
ENDED = (409, "invitation_access_ended")
TOKENS = "/api/users/me/api-tokens"


@pytest.fixture
def team(user_client, make_client):
    """alice, the owner of Acme Labs; vic, a viewer."""
    t = _workspace(user_client, "Acme Labs")
    return t, user_client, _member(make_client, user_client, t, "vic", "viewer")


def _url(t: str, who) -> str:
    return f"/api/tenants/{t}/members/{who if isinstance(who, str) else _id(who)}"


def _patch(admin, t: str, who, **fields):
    return admin.patch(_url(t, who), json=fields)


def _at(monkeypatch, moment: datetime) -> None:
    monkeypatch.setattr(models, "_now_utc", lambda: moment)


def _set(username: str, ends_at: datetime | None, role: str | None = None) -> None:
    """In the database, where a date gone by is found."""
    with Session(engine) as s:
        for row in s.exec(
            select(TenantMembership).join(User, User.id == TenantMembership.user_id).where(User.username == username)
        ):
            row.access_ends_at = ends_at
            row.role = role or row.role
            s.add(row)
        s.commit()


def _past() -> datetime:
    return datetime.now(timezone.utc) - timedelta(seconds=1)


def _end(username: str = "vic") -> None:
    _set(username, _past())


def _member_of(client, t: str, username: str) -> dict | None:
    return next((m for m in client.get(f"/api/tenants/{t}/members").json() if m["username"] == username), None)


def _when(value: str | None) -> datetime | None:
    return value and datetime.fromisoformat(value)


def _events(*actions: str) -> list[tuple]:
    return [
        (e.action, e.actor_label, e.target_label, e.event_metadata)
        for e in sorted(_rows(AuditEvent), key=lambda e: e.created_at) if e.action in actions
    ]


def _moved(old: datetime | None, new: datetime | None) -> dict:
    return {"access_ends_at": new and new.isoformat(), "previous_access_ends_at": old and old.isoformat()}


def _new(make_client, username: str):
    c = make_client()
    register(c, username)
    login(c, username)
    return c


# ---------------------------------------------------------------------
# The moment
# ---------------------------------------------------------------------

def test_it_works_until_the_moment_and_not_from_it(team, monkeypatch):
    t, alice, vic = team
    assert _patch(alice, t, vic, access_ends_at=END.isoformat()).status_code == 200
    url = _url(t, vic)
    _at(monkeypatch, END - timedelta(microseconds=1))
    assert vic.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200
    assert vic.get(f"/api/tenants/{t}").status_code == 200
    for late in (END, END + timedelta(days=400)):
        _at(monkeypatch, late)
        assert _said(vic.get("/api/sites", headers={"X-Tenant-ID": t})) == NOT_A_MEMBER
        assert _said(vic.get(f"/api/tenants/{t}")) == NOT_A_MEMBER
        assert vic.get("/api/tenants").json() == []
        assert _said(alice.patch(url, json={"access_ends_at": None})) == NOT_FOUND


def test_whoever_is_there_has_no_end_date(team, monkeypatch):
    t, alice, vic = team
    assert _member_of(alice, t, "vic")["access_ends_at"] is None
    assert vic.get("/api/tenants").json()[0]["access_ends_at"] is None
    _at(monkeypatch, datetime(9000, 1, 1, tzinfo=timezone.utc))
    assert vic.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200


def test_the_date_is_set_moved_and_cleared(team):
    t, alice, vic = team
    for old, new in ((None, END), (END, LATER), (LATER, None)):
        r = _patch(alice, t, vic, access_ends_at=new and new.isoformat())
        assert r.status_code == 200, r.text
        assert (r.json()["role"], _when(r.json()["access_ends_at"])) == ("viewer", new)
        assert _when(_member_of(vic, t, "vic")["access_ends_at"]) == new
        assert _when(vic.get("/api/tenants").json()[0]["access_ends_at"]) == new
    assert _events("member.access_change", "member.role_change") == [
        ("member.access_change", "alice", "vic", _moved(*pair)) for pair in ((None, END), (END, LATER), (LATER, None))
    ]


def test_saying_nothing_or_the_same_changes_nothing(team):
    t, alice, vic = team
    _patch(alice, t, vic, access_ends_at=END.isoformat())
    for fields in ({}, {"access_ends_at": "2050-01-01T14:00:00+02:00"}):
        r = _patch(alice, t, vic, **fields)
        assert (r.status_code, _when(r.json()["access_ends_at"])) == (200, END)
    assert len(_events("member.access_change")) == 1
    assert _events("member.role_change") == []


@pytest.mark.parametrize("value", ["2020-01-01T00:00:00Z", "0001-01-01T00:00:00+14:00"])
def test_a_date_gone_by_is_refused(team, value):
    t, alice, vic = team
    r = _patch(alice, t, vic, access_ends_at=value)
    assert r.status_code == 422 and "access_end_past" in r.text
    r = alice.post(f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "viewer", "access_ends_at": value})
    assert r.status_code == 422 and "access_end_past" in r.text
    assert _member_of(alice, t, "vic")["access_ends_at"] is None
    assert _rows(TenantInvitation) == []


def test_a_date_with_no_time_zone_and_a_null_role_are_refused(team):
    t, alice, vic = team
    assert _patch(alice, t, vic, access_ends_at="2050-01-01T12:00:00").status_code == 422
    assert _patch(alice, t, vic, role=None).status_code == 422


def test_only_an_admin_sets_it(team, make_client):
    t, alice, vic = team
    mia = _member(make_client, alice, t, "mia", "manager")
    for who in (vic, mia):
        assert _said(_patch(who, t, vic, access_ends_at=END.isoformat())) == (403, "admin_required")


# ---------------------------------------------------------------------
# Never on an admin
# ---------------------------------------------------------------------

def test_an_admin_never_has_one(team, make_client):
    t, alice, vic = team
    ada = _member(make_client, alice, t, "ada", "admin")
    refused = (422, "access_end_not_for_admin")
    for who in (ada, alice):
        assert _said(_patch(alice, t, who, access_ends_at=END.isoformat())) == refused
    assert _said(_patch(alice, t, vic, role="admin", access_ends_at=END.isoformat())) == refused
    r = alice.post(
        f"/api/tenants/{t}/invitations", json={"identifier": "bob", "role": "admin", "access_ends_at": END.isoformat()}
    )
    assert _said(r) == refused
    # No date at all is what an admin has.
    assert _patch(alice, t, ada, access_ends_at=None).status_code == 200
    assert _member_of(alice, t, "vic")["role"] == "viewer"


@pytest.mark.parametrize("how", ["role", "owner"])
def test_a_promotion_takes_it_off_and_says_so(team, how, monkeypatch):
    t, alice, vic = team
    _patch(alice, t, vic, access_ends_at=END.isoformat())
    if how == "role":
        r = _patch(alice, t, vic, role="admin")
    else:
        r = alice.put(f"/api/tenants/{t}/owners/{_id(vic)}")
    assert (r.status_code, r.json()["role"], r.json()["access_ends_at"]) == (200, "admin", None)
    assert _events("member.access_change")[-1][3] == _moved(END, None)
    _at(monkeypatch, LATER)
    assert vic.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200
    _patch(alice, t, vic, role="viewer")
    assert vic.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200


def test_a_change_between_viewer_and_manager_keeps_it(team):
    t, alice, vic = team
    _patch(alice, t, vic, access_ends_at=END.isoformat())
    r = _patch(alice, t, vic, role="manager")
    assert (r.json()["role"], _when(r.json()["access_ends_at"])) == ("manager", END)


def test_a_date_left_on_an_admin_says_nothing_and_goes_with_the_role(team, make_client):
    """The version before promotes somebody and leaves the date."""
    t, alice, _ = team
    ada = _member(make_client, alice, t, "ada", "admin")
    _set("ada", _past())
    assert ada.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200
    assert _member_of(alice, t, "ada")["access_ends_at"] is None
    assert ada.get("/api/tenants").json()[0]["access_ends_at"] is None
    assert remove_ended_members() == 0
    r = _patch(alice, t, ada, role="viewer")
    assert (r.status_code, r.json()["access_ends_at"]) == (200, None)
    assert ada.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200
    assert _events("member.access_change") == []


def test_a_date_left_on_an_owner_goes_when_they_stop(team, make_client):
    t, alice, _ = team
    ada = _member(make_client, alice, t, "ada", "owner")
    _set("ada", _past())
    assert alice.delete(f"/api/tenants/{t}/owners/{_id(ada)}").json()["access_ends_at"] is None
    with Session(engine) as s:
        assert set(s.exec(select(TenantMembership.access_ends_at)).all()) == {None}


def test_an_admin_becomes_a_viewer_until_a_date_in_one_save(team, make_client):
    t, alice, _ = team
    ada = _member(make_client, alice, t, "ada", "admin")
    r = _patch(alice, t, ada, role="viewer", access_ends_at=END.isoformat())
    assert (r.json()["role"], _when(r.json()["access_ends_at"])) == ("viewer", END)


# ---------------------------------------------------------------------
# From the moment to the job: missing everywhere
# ---------------------------------------------------------------------

def test_who_is_not_a_member_any_more_is_shown_and_counted_nowhere(team, make_client):
    t, alice, vic = team
    _member(make_client, alice, t, "mia", "manager")
    assert _preview(alice)["workspaces"][0]["other_members"] == 2
    _end()
    assert _member_of(alice, t, "vic") is None
    assert len(alice.get(f"/api/tenants/{t}/members").json()) == 2
    assert _preview(alice)["workspaces"][0]["other_members"] == 1
    assert _preview(vic)["workspaces"] == []
    assert vic.get("/api/tenants").json() == []
    assert _said(vic.delete(_url(t, vic))) == NOT_A_MEMBER
    assert _said(alice.delete(_url(t, vic))) == NOT_FOUND
    assert _said(alice.put(f"/api/tenants/{t}/owners/{_id(vic)}")) == NOT_FOUND


def test_no_mail_about_the_tenant_goes_to_them(team, monkeypatch):
    from tests.conftest import give_email
    from tests.test_account_schedule import SOON, _schedule

    t, alice, vic = team
    sent = _capture(monkeypatch)
    give_email("vic", "vic@example.com")
    _schedule("alice", suspended_from=SOON, delete_after=SOON + timedelta(days=1))

    def told() -> int:
        from fastapi import BackgroundTasks

        from account_deletion import tell_members

        background = BackgroundTasks()
        with Session(engine) as s:
            tell_members(background, s, UUID(_id(alice)), [UUID(t)])
        return len(background.tasks)

    assert told() == 1
    _end()
    assert told() == 0
    assert sent == []


@pytest.mark.parametrize("personal", [True, False])
@pytest.mark.parametrize("job", [False, True])
def test_the_app_opens_on_another_workspace(team, make_client, personal, job):
    t, alice, _ = team
    bob = _new(make_client, "bob")
    if personal:
        assert bob.post("/api/personal").status_code == 200
    join(alice, bob, t, "bob", "viewer")
    other = _workspace(alice, "other")
    join(alice, bob, other, "bob", "viewer")
    me = f"/api/users/{_id(bob)}"
    assert bob.put(me, json={"default_tenant_id": t}).status_code == 200
    with Session(engine) as s:
        row = s.exec(select(TenantMembership).where(
            TenantMembership.tenant_id == UUID(t), TenantMembership.user_id == UUID(_id(bob)))).one()
        row.access_ends_at = _past()
        s.add(row)
        s.commit()
    if job:
        assert remove_ended_members() == 1
    expected = None if personal else other
    assert bob.get("/api/users/me").json()["default_tenant_id"] == expected
    assert [r["id"] for r in bob.get("/api/tenants").json()] == [other]
    # The profile is saved again as it was read.
    assert bob.put(me, json={"default_tenant_id": expected, "full_name": "Bob"}).status_code == 200
    assert _said(bob.put(me, json={"default_tenant_id": t})) == (422, "default_tenant_not_member")


def test_who_is_left_with_no_workspace_can_still_save_their_profile(team, make_client):
    t, alice, _ = team
    bob = _new(make_client, "bob")
    join(alice, bob, t, "bob", "viewer")
    assert bob.get("/api/users/me").json()["default_tenant_id"] == t
    _end("bob")
    me = bob.get("/api/users/me").json()
    assert (me["default_tenant_id"], me["personal_workspace"]) == (None, False)
    r = bob.put(f"/api/users/{me['id']}", json={"default_tenant_id": None, "full_name": "Bob"})
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------------
# Every kind of route, every kind of token
# ---------------------------------------------------------------------

# They end or change the session the walk goes on with.
_ENDS_THE_SESSION = {"/api/logout", "/api/users/me/logout-all"}


def test_every_route_answers_as_to_somebody_who_never_was_a_member(team, make_client):
    t, alice, vic = team
    site = alice.post("/api/sites", json={"name": "Milan"}, headers={"X-Tenant-ID": t}).json()["id"]
    stranger = _new(make_client, "stranger")
    for c in (vic, stranger):
        assert c.post("/api/personal").status_code == 200
    _end()
    ids = {"tenant_id": t, "site_id": site}
    walked, different = 0, []
    for route in alice.app.routes:
        if not isinstance(route, APIRoute) or not route.path.startswith("/api/") or route.path in _ENDS_THE_SESSION:
            continue
        url = re.sub(r"\{(\w+)[^}]*\}", lambda m: ids.get(m[1], str(UUID(int=1))), route.path)
        for method in sorted(route.methods - {"HEAD"}):
            for headers in ({"X-Tenant-ID": t}, {}):
                answers = [
                    (r.status_code, r.json().get("code") if r.status_code >= 400 else None)
                    for r in (
                        c.request(method, url, headers=headers, json=None if method == "GET" else {})
                        for c in (vic, stranger)
                    )
                ]
                walked += 1
                if answers[0] != answers[1]:
                    different.append((method, route.path, bool(headers), *answers))
    assert different == []
    assert walked > 300
    assert _said(vic.get("/api/sites", headers={"X-Tenant-ID": t})) == NOT_A_MEMBER
    assert vic.get(f"/api/sites/{site}/speedtests").status_code == 404


@pytest.fixture
def token(make_client, team):
    """A personal token of vic's, kept to the tenant or not, and the agent's routes."""
    t, alice, vic = team

    def _make(kept: bool):
        r = vic.post(TOKENS, json={
            "name": "script", "scope": "read-write",
            **({"workspaces": {"personal": False, "tenant_ids": [t]}} if kept else {}),
        })
        assert r.status_code == 201, r.text
        c = make_client()
        c.headers["Authorization"] = f"Bearer {r.json()['token']}"
        return c

    return _make


@pytest.mark.parametrize("kept", [False, True])
def test_their_tokens_stop_and_the_tenants_go_on(team, token, make_client, kept):
    t, alice, vic = team
    site = alice.post("/api/sites", json={"name": "Milan"}, headers={"X-Tenant-ID": t}).json()["id"]
    _set("vic", None, role="manager")
    c = token(kept)
    service = make_client()
    made = alice.post(f"/api/tenants/{t}/tokens", json={"name": "agent", "role": "manager"}).json()["token"]
    service.headers["Authorization"] = f"Bearer {made}"
    agent = f"/api/sites/{site}/public-ip"
    body = {"public_ip": "203.0.113.7"}
    assert c.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200
    assert c.put(agent, json=body).status_code == 204
    _end()
    for after_the_job in (False, True):
        if after_the_job:
            assert remove_ended_members() == 1
        refused = (403, "token_workspace_not_allowed") if kept else NOT_A_MEMBER
        assert _said(c.get("/api/sites", headers={"X-Tenant-ID": t})) == refused
        assert c.put(agent, json=body).status_code == 404
        assert c.get(f"/api/sites/{site}/speedtests").status_code == 404
        assert c.get("/api/tenants").json() == []
        assert service.get("/api/sites").status_code == 200
        assert service.put(agent, json=body).status_code == 204


def test_a_token_kept_to_it_does_not_come_back_with_them(team, token):
    """A new invitation is a new access, as after leaving (#741)."""
    t, alice, vic = team
    c = token(True)
    _end()
    join(alice, vic, t, "vic", "viewer")
    assert vic.get("/api/sites", headers={"X-Tenant-ID": t}).status_code == 200
    assert _said(c.get("/api/sites", headers={"X-Tenant-ID": t})) == (403, "token_workspace_not_allowed")
    assert vic.get(TOKENS).json()[0]["workspaces"] == {"personal": False, "tenant_ids": []}


def test_no_token_is_kept_to_an_access_that_ended(team, token):
    t, alice, vic = team
    _end()
    r = vic.post(TOKENS, json={"name": "x", "scope": "read", "workspaces": {"personal": False, "tenant_ids": [t]}})
    assert "token_workspace_not_member" in r.text


# ---------------------------------------------------------------------
# Invitations
# ---------------------------------------------------------------------

def _invite(admin, t: str, who: str, role: str = "viewer", ends_at: datetime | None = END):
    r = admin.post(f"/api/tenants/{t}/invitations", json={
        "identifier": who, "role": role, "access_ends_at": ends_at and ends_at.isoformat(),
    })
    assert r.status_code == 201, r.text
    return r.json()


def _age_invitation() -> None:
    with Session(engine) as s:
        for row in s.exec(select(TenantInvitation)):
            row.access_ends_at = _past()
            s.add(row)
        s.commit()


def test_the_invitation_carries_the_date(team, make_client):
    t, alice, _ = team
    bob = _new(make_client, "bob")
    assert _when(_invite(alice, t, "bob", "manager")["access_ends_at"]) == END
    assert _when(alice.get(f"/api/tenants/{t}/invitations").json()[0]["access_ends_at"]) == END
    mine = bob.get("/api/invitations").json()[0]
    assert _when(mine["access_ends_at"]) == END
    assert _when(mine["expires_at"]) < END  # the invitation's own, another thing
    assert bob.post(f"/api/invitations/{mine['id']}/accept").status_code == 200
    assert _when(_member_of(alice, t, "bob")["access_ends_at"]) == END
    dates = {a: m for a, _, _, m in _events("invitation.create", "invitation.accept") if m.get("access_ends_at")}
    assert dates == dict.fromkeys(
        ("invitation.create", "invitation.accept"), {"role": "manager", "access_ends_at": END.isoformat()})


def test_an_invitation_without_a_date_gives_an_access_without_one(team, make_client):
    t, alice, _ = team
    bob = _new(make_client, "bob")
    assert invite(alice, t, "bob", "viewer")["access_ends_at"] is None
    assert bob.post(f"/api/invitations/{bob.get('/api/invitations').json()[0]['id']}/accept").status_code == 200
    assert _member_of(alice, t, "bob")["access_ends_at"] is None


def test_inviting_again_says_the_date_again(team):
    t, alice, _ = team
    _invite(alice, t, "bob")
    _invite(alice, t, "bob", ends_at=LATER)
    assert [_when(i["access_ends_at"]) for i in alice.get(f"/api/tenants/{t}/invitations").json()] == [LATER]


def test_the_date_is_in_the_link_and_in_the_mail(team, monkeypatch):
    t, alice, vic = team
    sent = _capture(monkeypatch)
    _invite(alice, t, "new@example.com")
    _invite(alice, t, "other@example.com", ends_at=None)
    (_, _, dated), (_, _, plain) = sent
    assert "Your access to the workspace ends on 1 January 2050 at 12:00 UTC." in dated
    assert "It expires in 7 days." in dated
    assert "access to the workspace ends" not in plain
    looked = vic.post("/api/invitations/link/lookup", json={"token": _token(sent[:1])}).json()
    assert _when(looked["access_ends_at"]) == END
    assert vic.post("/api/invitations/link/lookup", json={"token": _token(sent)}).json()["access_ends_at"] is None


@pytest.mark.parametrize("how", ["app", "link", "register"])
def test_an_invitation_whose_date_went_by_is_not_accepted(team, make_client, monkeypatch, how):
    t, alice, _ = team
    sent = _capture(monkeypatch)
    c = make_client()
    if how == "app":
        c = _new(make_client, "bob")
        _invite(alice, t, "bob")
        url, body = f"/api/invitations/{c.get('/api/invitations').json()[0]['id']}/accept", None
    else:
        _invite(alice, t, "bob@example.com")
        body = {"token": _token(sent)}
        if how == "link":
            c = _new(make_client, "bob")
        else:
            body |= {"username": "bob", "password": "correct horse battery staple"}
        url = f"/api/invitations/link/{'accept' if how == 'link' else 'register'}"
    _age_invitation()
    r = c.post(url, json=body)
    assert _said(r) == ENDED
    assert "new" in r.json()["detail"]
    assert _member_of(alice, t, "bob") is None
    assert len(_rows(User)) == (2 if how == "register" else 3)
    # Still there for the admin, who is told why it waits, and for the person.
    row = alice.get(f"/api/tenants/{t}/invitations").json()[0]
    assert _when(row["access_ends_at"]) < datetime.now(timezone.utc)
    # Sent again as it is: refused; with another date it is a new one.
    again = {"identifier": row["identifier"], "role": row["role"]}
    url_t = f"/api/tenants/{t}/invitations"
    r = alice.post(url_t, json={**again, "access_ends_at": row["access_ends_at"]})
    assert r.status_code == 422 and "access_end_past" in r.text
    assert len(_rows(TenantInvitation)) == 1
    assert alice.post(url_t, json={**again, "access_ends_at": END.isoformat()}).status_code == 201


def test_whoever_ended_is_invited_again(team):
    t, alice, vic = team
    before = {m.id for m in _rows(TenantMembership)}
    _end()
    join(alice, vic, t, "vic", "manager")
    row = _member_of(alice, t, "vic")
    assert (row["role"], row["access_ends_at"]) == ("manager", None)
    assert len(before - {m.id for m in _rows(TenantMembership)}) == 1  # another access, not the same one
    assert [(a, t_) for a, _, t_, _ in _events("member.access_end")] == [("member.access_end", "vic")]
    assert remove_ended_members() == 0


def test_a_member_who_accepts_keeps_the_access_they_have(team, make_client):
    t, alice, _ = team
    bob = _new(make_client, "bob")
    _invite(alice, t, "bob")
    second = bob.get("/api/invitations").json()[0]["id"]
    with Session(engine) as s:
        s.add(TenantMembership(tenant_id=UUID(t), user_id=UUID(_id(bob)), role="viewer"))
        s.commit()
    assert "already" in bob.post(f"/api/invitations/{second}/accept").json()["message"]
    assert _member_of(alice, t, "bob")["access_ends_at"] is None


# ---------------------------------------------------------------------
# The job
# ---------------------------------------------------------------------

def test_the_job_removes_who_ended_and_nobody_else(team, make_client, caplog):
    t, alice, vic = team
    _member(make_client, alice, t, "mia", "manager")
    _set("mia", END)
    ended = _past()
    _set("vic", ended)
    with caplog.at_level(logging.INFO, logger=tenant_access.log.name):
        assert remove_ended_members() == 1
        assert remove_ended_members() == 0
    assert sorted(m["username"] for m in alice.get(f"/api/tenants/{t}/members").json()) == ["alice", "mia"]
    assert len(_rows(TenantMembership)) == 2
    assert _events("member.access_end") == [
        ("member.access_end", "IPMaze", "vic", {"role": "viewer", "access_ends_at": ended.isoformat()})
    ]
    seen = alice.get(f"/api/tenants/{t}/audit").json()["items"]
    assert "member.access_end" in {e["action"] for e in seen}
    assert "vic" not in caplog.text and "Acme" not in caplog.text


def test_one_failing_does_not_stop_the_others(team, make_client, monkeypatch, caplog):
    t, alice, _ = team
    _member(make_client, alice, t, "mia", "manager")
    _end("vic")
    _end("mia")
    real, calls = tenant_access.lock_row, []

    def fails_once(*a, **k):
        calls.append(a)
        if len(calls) == 1:
            raise RuntimeError("the database is away")
        real(*a, **k)

    monkeypatch.setattr(tenant_access, "lock_row", fails_once)
    with caplog.at_level(logging.ERROR):
        assert remove_ended_members() == 1
    assert "Could not remove" in caplog.text
    assert remove_ended_members() == 1


def _with_the_tenant_held(t: str, write, run):
    """`run` while `write` has the tenant and hasn't committed yet."""
    from db_lock import lock_row
    from models import Tenant

    out = {}
    with Session(engine) as s:
        lock_row(s, Tenant, UUID(t), key_share=True)
        write(s)
        s.flush()
        thread = threading.Thread(target=lambda: out.update(r=run()))
        thread.start()
        time.sleep(0.7)
        assert thread.is_alive(), "it did not wait for the change in progress"
        s.commit()
    thread.join(20)
    return out["r"]


def _vic(s: Session) -> TenantMembership:
    return s.exec(
        select(TenantMembership).join(User, User.id == TenantMembership.user_id).where(User.username == "vic")
    ).one()


def test_the_job_sees_a_date_moved_while_it_waited(team):
    t, alice, vic = team
    _end()

    def move(s):
        _vic(s).access_ends_at = END

    assert _with_the_tenant_held(t, move, remove_ended_members) == 0
    assert _when(_member_of(alice, t, "vic")["access_ends_at"]) == END


def test_two_jobs_at_once_write_it_once(team):
    t, _, _ = team
    _end()

    def other_job(s):
        tenant_access.end_access(s, _vic(s), s.get(User, _vic(s).user_id))

    assert _with_the_tenant_held(t, other_job, remove_ended_members) == 0
    assert len(_events("member.access_end")) == 1


def test_a_change_that_waited_for_the_job_finds_nobody(team):
    t, alice, vic = team
    url = _url(t, vic)

    def end_and_remove(s):
        row = _vic(s)
        tenant_access.end_access(s, row, s.get(User, row.user_id))

    r = _with_the_tenant_held(t, end_and_remove, lambda: alice.patch(url, json={"access_ends_at": END.isoformat()}))
    assert _said(r) == NOT_FOUND


# ---------------------------------------------------------------------
# Whoever reads the memberships next
# ---------------------------------------------------------------------

# Queries on `TenantMembership` that rightly leave `current()` out.
_WITHOUT_THE_RULE = {
    ("account_deletion.py", "owned_by"): "admins only",
    ("account_deletion.py", "name_owners"): "admins only",
    ("account_deletion.py", "name_missing_owners"): "admins only",
    ("account_schedule.py", "closing_workspaces"): "owners only",
    ("account_schedule.py", "other_owners"): "owners only",
    ("routers/workspace.py", "convert_tenant_to_personal"): "every row goes with the tenant",
}
_QUERY = re.compile(r"TenantMembership\.(?!model_)|\b(select|get|exists|join|update|delete)\([^()]*\bTenantMembership\b")


def test_every_query_on_the_memberships_asks_whether_they_ended():
    backend = Path(models.__file__).parent
    without = set()
    for path in [*backend.glob("*.py"), *(backend / "routers").glob("*.py")]:
        if path.name == "models.py":  # the rules themselves
            continue
        for function in ast.walk(ast.parse(path.read_text())):
            if not isinstance(function, ast.FunctionDef | ast.AsyncFunctionDef):
                continue
            for statement in ast.walk(function):
                if not isinstance(statement, ast.stmt):
                    continue
                for part in ast.iter_child_nodes(statement):
                    text = ast.unparse(part) if isinstance(part, ast.expr) else ""
                    if _QUERY.search(text) and "current()" not in text:
                        without.add((path.relative_to(backend).as_posix(), function.name))
    assert without == set(_WITHOUT_THE_RULE), "ask `current()` (models.py), or say here why not"

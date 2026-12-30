"""The owners of a tenant (#738): an admin with one more mark, the only one who
names others and deletes the tenant. One always stays."""

from __future__ import annotations

import logging
from datetime import timedelta
from uuid import UUID

import pytest
from sqlmodel import Session, select

import account_deletion
import account_schedule
from account_deletion import delete_due_accounts, name_missing_owners
from dependencies import engine
from models import AuditEvent, Tenant, TenantMembership, User
from tests.conftest import PASSWORD, delete_account, invite, join, login, register
from tests.test_account_deletion import _member, _preview, _rows, _workspace
from tests.test_account_schedule import NOW, SOON, _id, _schedule
from tests.test_identity_proof import _said
from tests.test_invitations_accept import _capture, _token

OWNER_REQUIRED = (403, "owner_required")
NOT_A_MEMBER = (403, "not_a_member")
NOT_FOUND = (404, "member_not_found")
LAST_OWNER = (409, "last_owner")
NOBODY = "00000000-0000-0000-0000-000000000000"


@pytest.fixture
def team(user_client, make_client):
    """alice, the owner; ada, an admin; vic, a viewer."""
    t = _workspace(user_client, "team")
    ada = _member(make_client, user_client, t, "ada", "admin")
    vic = _member(make_client, user_client, t, "vic", "viewer")
    return t, user_client, ada, vic


def _owner(t: str, who) -> str:
    return f"/api/tenants/{t}/owners/{who if isinstance(who, str) else _id(who)}"


def _membership(t: str, who) -> str:
    return f"/api/tenants/{t}/members/{who if isinstance(who, str) else _id(who)}"


def _members(client, t: str) -> dict[str, tuple[str, bool]]:
    return {m["username"]: (m["role"], m["is_owner"]) for m in client.get(f"/api/tenants/{t}/members").json()}


def _events(*actions: str) -> list[tuple]:
    return [
        (e.action, e.actor_label, e.target_label, e.event_metadata)
        for e in sorted(_rows(AuditEvent), key=lambda e: e.created_at) if e.action in actions
    ]


def _mark(username: str, is_owner: bool, role: str | None = None) -> None:
    """What the version before leaves behind."""
    with Session(engine) as s:
        for row in s.exec(
            select(TenantMembership).join(User, User.id == TenantMembership.user_id).where(User.username == username)
        ):
            row.is_owner = is_owner
            row.role = role or row.role
            s.add(row)
        s.commit()


# ---------------------------------------------------------------------
# Who is one
# ---------------------------------------------------------------------

def test_who_makes_a_tenant_owns_it(user_client):
    t = _workspace(user_client, "team")
    assert _members(user_client, t) == {"alice": ("admin", True)}
    assert [r["is_owner"] for r in user_client.get("/api/tenants").json()] == [True]


def test_who_turns_personal_into_a_tenant_owns_it(user_client):
    r = user_client.post("/api/personal/convert-to-tenant", json={"name": "team"})
    assert _members(user_client, r.json()["id"]) == {"alice": ("admin", True)}


def test_an_invitation_never_makes_one(team):
    t, alice, ada, vic = team
    assert _members(vic, t) == {"alice": ("admin", True), "ada": ("admin", False), "vic": ("viewer", False)}
    assert [(r["role"], r["is_owner"]) for r in ada.get("/api/tenants").json()] == [("admin", False)]


# ---------------------------------------------------------------------
# Naming and removing
# ---------------------------------------------------------------------

@pytest.mark.parametrize("name", ["ada", "vic"])
def test_an_owner_names_another(team, name):
    t, alice, ada, vic = team
    other, role = {"ada": (ada, "admin"), "vic": (vic, "viewer")}[name]
    r = alice.put(_owner(t, other))
    assert (r.status_code, r.json()["username"], r.json()["role"], r.json()["is_owner"]) == (200, name, "admin", True)
    # Again: nothing changes, and nothing is written in the log.
    assert alice.put(_owner(t, other)).json() == r.json()
    assert _events("member.owner_add") == [("member.owner_add", "alice", name, {"old_role": role})]
    # From now on they can do the same, on the one who named them too.
    assert other.delete(_owner(t, alice)).json()["is_owner"] is False
    assert _members(alice, t)["alice"] == ("admin", False)
    assert _events("member.owner_remove") == [("member.owner_remove", name, "alice", None)]


def test_who_is_not_an_owner_is_left_as_they_are(team):
    t, alice, ada, vic = team
    for client, role in ((ada, "admin"), (vic, "viewer")):
        r = alice.delete(_owner(t, client))
        assert (r.status_code, r.json()["role"], r.json()["is_owner"]) == (200, role, False)
    assert _events("member.owner_remove") == []


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_only_an_owner_may_and_is_told_who_is_there(team, make_client, method):
    t, alice, ada, vic = team
    carol = make_client()
    register(carol, "carol")
    login(carol, "carol")
    for target in (_id(vic), _id(carol), NOBODY):
        for who in (ada, vic):
            assert _said(who.request(method, _owner(t, target))) == OWNER_REQUIRED
        assert _said(carol.request(method, _owner(t, target))) == NOT_A_MEMBER
        assert _said(carol.request(method, _owner(NOBODY, target))) == NOT_A_MEMBER
    for target in (_id(carol), NOBODY):
        assert _said(alice.request(method, _owner(t, target))) == NOT_FOUND


def test_who_is_going_is_not_named_and_nobody_is_told_why(team):
    t, alice, ada, _ = team
    _schedule("ada", suspended_from=SOON)
    r = alice.put(_owner(t, ada))
    assert _said(r) == (409, "owner_unavailable")
    assert "delet" not in r.text and "account" not in r.text
    assert _members(alice, t)["ada"] == ("admin", False)


def test_an_owner_who_is_going_can_still_name_one(team):
    t, alice, ada, _ = team
    _schedule("alice", suspended_from=SOON, delete_after=SOON + timedelta(days=1))
    assert ada.get("/api/tenants").json()[0]["delete_after"]
    assert alice.put(_owner(t, ada)).status_code == 200
    assert ada.get("/api/tenants").json()[0]["delete_after"] is None


# ---------------------------------------------------------------------
# One always stays
# ---------------------------------------------------------------------

def test_the_last_owner_stays_whoever_else_is_an_admin(team):
    t, alice, ada, _ = team
    calls = [
        lambda: alice.delete(_owner(t, alice)),
        lambda: alice.delete(_membership(t, alice)),
        *(lambda role=role: alice.patch(_membership(t, alice), json={"role": role}) for role in ("manager", "viewer")),
    ]
    for call in calls:
        assert _said(call()) == LAST_OWNER
    # One who is going doesn't count as one who stays.
    assert alice.put(_owner(t, ada)).status_code == 200
    _schedule("ada", suspended_from=SOON)
    for call in calls:
        assert _said(call()) == LAST_OWNER
    assert _members(alice, t)["alice"] == ("admin", True)


@pytest.mark.parametrize("how", ["leaves", "steps down", "becomes a viewer"])
def test_with_another_owner_the_first_may_go(team, how):
    t, alice, ada, _ = team
    assert alice.put(_owner(t, ada)).status_code == 200
    r = {
        "leaves": lambda: alice.delete(_membership(t, alice)),
        "steps down": lambda: alice.delete(_owner(t, alice)),
        "becomes a viewer": lambda: alice.patch(_membership(t, alice), json={"role": "viewer"}),
    }[how]()
    assert r.status_code == 200, r.text
    assert [name for name, (_, owner) in _members(ada, t).items() if owner] == ["ada"]


# ---------------------------------------------------------------------
# What stays an admin's, and what doesn't
# ---------------------------------------------------------------------

def test_an_admin_never_touches_an_owner(team):
    t, alice, ada, vic = team
    for role in ("admin", "manager", "viewer"):
        assert _said(ada.patch(_membership(t, alice), json={"role": role})) == OWNER_REQUIRED
    assert _said(ada.delete(_membership(t, alice))) == OWNER_REQUIRED
    assert _members(ada, t)["alice"] == ("admin", True)
    # Everybody else as before.
    assert ada.patch(_membership(t, vic), json={"role": "admin"}).json()["is_owner"] is False
    assert ada.delete(_membership(t, vic)).status_code == 200


def test_an_admin_does_not_delete_the_tenant_nor_convert_it(team):
    t, alice, ada, _ = team
    assert _said(ada.delete(f"/api/tenants/{t}")) == OWNER_REQUIRED
    assert _said(ada.post(f"/api/tenants/{t}/convert-to-personal")) == OWNER_REQUIRED
    assert ada.put(f"/api/tenants/{t}", json={"name": "team-2"}).status_code == 200
    # Any owner alone, whoever made it.
    assert alice.put(_owner(t, ada)).status_code == 200
    assert ada.delete(f"/api/tenants/{t}").status_code == 200
    assert _rows(Tenant) == []


def test_another_role_takes_the_mark_away_and_admin_does_not(team):
    t, alice, ada, _ = team
    assert alice.put(_owner(t, ada)).status_code == 200
    assert alice.patch(_membership(t, ada), json={"role": "admin"}).json()["is_owner"] is True
    r = alice.patch(_membership(t, ada), json={"role": "manager"}).json()
    assert (r["role"], r["is_owner"]) == ("manager", False)
    assert _events("member.role_change")[-1][3] == {
        "old_role": "admin", "new_role": "manager", "owner_removed": True,
    }
    # Admin again, and no more than that.
    assert alice.patch(_membership(t, ada), json={"role": "admin"}).json()["is_owner"] is False
    assert _events("member.role_change")[-1][3] == {"old_role": "manager", "new_role": "admin"}


# ---------------------------------------------------------------------
# What the version before leaves behind
# ---------------------------------------------------------------------

def test_a_mark_left_on_another_role_says_nothing(team):
    """It demoted an owner, and left the mark."""
    t, alice, _, vic = team
    _mark("vic", True)
    assert _members(alice, t)["vic"] == ("viewer", False)
    assert [r["is_owner"] for r in vic.get("/api/tenants").json()] == [False]
    assert _said(vic.delete(f"/api/tenants/{t}")) == OWNER_REQUIRED
    assert _said(alice.delete(_membership(t, alice))) == LAST_OWNER


@pytest.mark.parametrize("roles", [["admin"], ["manager", "admin"], ["viewer", "admin"]])
def test_a_mark_left_behind_never_makes_an_owner(team, roles):
    t, alice, _, vic = team
    _mark("vic", True)
    for role in roles:
        r = alice.patch(_membership(t, vic), json={"role": role})
        assert (r.json()["role"], r.json()["is_owner"]) == (role, False)


def test_an_owner_can_be_named_over_a_mark_left_behind(team):
    t, alice, _, vic = team
    _mark("vic", True)
    assert alice.put(_owner(t, vic)).json()["is_owner"] is True
    assert _events("member.owner_add") == [("member.owner_add", "alice", "vic", {"old_role": "viewer"})]


def test_a_tenant_without_an_owner_gets_its_admins(team, make_client, caplog):
    t, alice, ada, vic = team
    other = _workspace(ada, "other")
    _member(make_client, ada, other, "eve", "admin")
    empty = _workspace(alice, "empty")
    _mark("alice", False)
    with Session(engine) as s:  # no admin at all: left alone
        s.exec(select(TenantMembership).where(TenantMembership.tenant_id == UUID(empty))).one().role = "viewer"
        s.commit()
    with caplog.at_level(logging.INFO, logger=account_deletion.log.name):
        assert name_missing_owners() == 1
        assert name_missing_owners() == 0
    assert _members(vic, t) == {"alice": ("admin", True), "ada": ("admin", True), "vic": ("viewer", False)}
    assert _members(ada, other) == {"ada": ("admin", True), "eve": ("admin", False)}
    assert _members(alice, empty) == {"alice": ("viewer", False)}
    assert t in caplog.text
    assert not {"team", "alice", "ada"} & set(caplog.text.replace("=", " ").split())


def test_a_mark_left_behind_does_not_count_as_an_owner_there(team):
    t, _, _, vic = team
    _mark("alice", False)
    _mark("vic", True)
    assert name_missing_owners() == 1
    assert _members(vic, t) == {"alice": ("admin", True), "ada": ("admin", True), "vic": ("viewer", False)}


def test_one_tenant_failing_does_not_stop_the_others(user_client, monkeypatch, caplog):
    first, second = _workspace(user_client, "one"), _workspace(user_client, "two")
    _mark("alice", False)
    real, calls = account_deletion.lock_row, []

    def fails_once(*a, **k):
        calls.append(a)
        if len(calls) == 1:
            raise RuntimeError("the database is away")
        real(*a, **k)

    monkeypatch.setattr(account_deletion, "lock_row", fails_once)
    with caplog.at_level(logging.ERROR):
        assert name_missing_owners() == 1
    assert "Could not name the owners of tenant_id=" in caplog.text
    assert name_missing_owners() == 1
    assert _members(user_client, first) == _members(user_client, second) == {"alice": ("admin", True)}


# ---------------------------------------------------------------------
# A tenant nobody is marked in, until the job names its admins: they count as
# its owners meanwhile, or it could be left with nobody to name.
# ---------------------------------------------------------------------

def _marked() -> set[str]:
    with Session(engine) as s:
        return set(s.exec(
            select(User.username).join(TenantMembership, TenantMembership.user_id == User.id)
            .where(TenantMembership.is_owner)
        ))


@pytest.fixture
def unmarked(user_client, make_client):
    """alice, its only admin, without the mark; vic, a viewer."""
    t = _workspace(user_client, "team")
    vic = _member(make_client, user_client, t, "vic", "viewer")
    _mark("alice", False)
    return t, user_client, vic


def test_the_only_admin_stays_where_nobody_is_marked(unmarked):
    t, alice, vic = unmarked
    assert _said(alice.delete(_membership(t, alice))) == LAST_OWNER
    for role in ("manager", "viewer"):
        assert _said(alice.patch(_membership(t, alice), json={"role": role})) == LAST_OWNER
    assert _said(alice.delete(_owner(t, alice))) == LAST_OWNER
    assert _members(vic, t) == {"alice": ("admin", False), "vic": ("viewer", False)}


def test_a_tenant_nobody_is_marked_in_goes_with_its_only_admin(unmarked):
    t, alice, vic = unmarked
    [seen] = _preview(alice)["workspaces"]
    assert (seen["id"], seen["outcome"]) == (t, "deleted")
    assert _preview(vic)["workspaces"][0]["outcome"] == "kept"
    assert _marked() == set()  # reading writes nothing
    assert _said(delete_account(alice)) == (409, "account_deletion_changed")
    assert delete_account(alice, [t]).status_code == 200
    assert _rows(Tenant) == []


def test_a_tenant_nobody_is_marked_in_closes_when_its_only_admin_is_going(unmarked, monkeypatch):
    t, alice, vic = unmarked
    monkeypatch.setattr(account_schedule, "GRACE_DAYS", 30)
    assert delete_account(alice, [t]).status_code == 202
    # Not an hour later: the others are told when it is scheduled.
    assert vic.get("/api/tenants").json()[0]["delete_after"]


def test_at_the_end_of_the_wait_a_tenant_nobody_is_marked_in_goes_too(unmarked):
    _schedule("alice", suspended_from=NOW - timedelta(days=30), delete_after=NOW - timedelta(seconds=1))
    assert delete_due_accounts() == 1
    assert _rows(Tenant) == []


@pytest.mark.parametrize("how", ["leaves", "becomes a viewer", "deletes the account"])
def test_of_two_unmarked_admins_one_may_go_and_the_last_stays(team, how):
    t, alice, ada, _ = team
    _mark("alice", False)
    for client in (alice, ada):
        assert _preview(client)["workspaces"][0]["outcome"] == "kept"
    r = {
        "leaves": lambda: alice.delete(_membership(t, alice)),
        "becomes a viewer": lambda: alice.patch(_membership(t, alice), json={"role": "viewer"}),
        "deletes the account": lambda: delete_account(alice),
    }[how]()
    assert r.status_code == 200, r.text
    assert _marked() == {"ada"}
    assert _said(ada.delete(_membership(t, ada))) == LAST_OWNER


def test_an_unmarked_admin_hands_over(unmarked):
    """What both dialogs offer instead of deleting the tenant."""
    t, alice, vic = unmarked
    assert _said(vic.put(_owner(t, vic))) == OWNER_REQUIRED
    assert alice.put(_owner(t, vic)).json()["is_owner"] is True
    assert _marked() == {"alice", "vic"}
    assert alice.delete(_membership(t, alice)).status_code == 200


@pytest.mark.parametrize("how", ["delete", "convert"])
def test_an_unmarked_admin_deletes_or_converts_the_tenant(unmarked, how):
    t, alice, vic = unmarked
    call = {
        "delete": lambda c: c.delete(f"/api/tenants/{t}"),
        "convert": lambda c: c.post(f"/api/tenants/{t}/convert-to-personal"),
    }[how]
    assert _said(call(vic)) == OWNER_REQUIRED
    assert call(alice).status_code == 200
    assert _rows(Tenant) == []


@pytest.mark.parametrize("way", ["app", "link", "link, a new account"])
def test_an_admin_invited_where_nobody_is_marked_is_no_owner(unmarked, make_client, monkeypatch, way):
    t, alice, _ = unmarked
    eve = make_client()
    if way != "link, a new account":
        register(eve, "eve")
        login(eve, "eve")
    if way == "app":
        join(alice, eve, t, "eve", "admin")
    else:
        sent = _capture(monkeypatch)
        invite(alice, t, "eve@example.com", "admin")
        body, path = {"token": _token(sent)}, "accept"
        if way == "link, a new account":
            body, path = body | {"username": "eve", "password": PASSWORD}, "register"
        r = eve.post(f"/api/invitations/link/{path}", json=body)
        assert r.status_code == 200, r.text
    assert _marked() == {"alice"}
    assert _members(alice, t)["eve"] == ("admin", False)
    assert _said(eve.delete(f"/api/tenants/{t}")) == OWNER_REQUIRED
    assert _said(eve.post(f"/api/tenants/{t}/convert-to-personal")) == OWNER_REQUIRED


def test_an_admin_gains_nothing_where_there_is_an_owner(team):
    """Not even while the owner is going, or after a change in the tenant."""
    t, alice, ada, vic = team
    for going in (False, True):
        if going:
            _schedule("alice", suspended_from=SOON)
        assert ada.patch(_membership(t, vic), json={"role": "manager"}).status_code == 200
        for r in (
            ada.put(_owner(t, ada)), ada.delete(_owner(t, alice)), ada.delete(_membership(t, alice)),
            ada.delete(f"/api/tenants/{t}"), ada.post(f"/api/tenants/{t}/convert-to-personal"),
        ):
            assert _said(r) == OWNER_REQUIRED
        assert _preview(ada)["workspaces"][0]["outcome"] == "kept"
        assert _marked() == {"alice"}
    assert ada.delete(_membership(t, ada)).status_code == 200


# ---------------------------------------------------------------------
# Deleting an account
# ---------------------------------------------------------------------

def test_a_tenant_goes_with_its_last_owner_and_not_with_an_admin(team):
    t, alice, ada, vic = team
    [seen] = _preview(alice)["workspaces"]
    assert (seen["outcome"], seen["other_members"], seen["other_admins"]) == ("deleted", 2, 1)
    [seen] = _preview(ada)["workspaces"]
    assert (seen["outcome"], seen["other_members"], seen["other_admins"]) == ("kept", 2, 1)
    assert delete_account(ada).status_code == 200
    assert _members(alice, t) == {"alice": ("admin", True), "vic": ("viewer", False)}
    assert delete_account(alice, [t]).status_code == 200
    assert vic.get("/api/tenants").json() == []


def test_handed_over_it_stays(team):
    t, alice, ada, _ = team
    assert alice.put(_owner(t, ada)).status_code == 200
    assert _preview(alice)["workspaces"][0]["outcome"] == "kept"
    assert delete_account(alice).status_code == 200
    assert _members(ada, t) == {"ada": ("admin", True), "vic": ("viewer", False)}


def test_at_the_end_of_the_wait_it_goes_even_if_an_admin_stays(team):
    t, alice, ada, _ = team
    _schedule("alice", suspended_from=NOW - timedelta(days=30), delete_after=NOW - timedelta(seconds=1))
    assert ada.get("/api/tenants").json()[0]["read_only"] is True
    assert delete_due_accounts() == 1
    assert {u.username for u in _rows(User)} == {"ada", "vic"}
    assert _rows(Tenant) == []

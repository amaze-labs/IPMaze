"""The wait before an account is deleted (#681): the setting, the two dates on
the user, and what they say about the workspaces it administers."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

import account_schedule
from account_deletion import workspaces_of
from account_schedule import Closing, closing_workspaces, is_suspended, parse_grace_days
from dependencies import engine
from models import User
from tests.conftest import join, login, register
from tests.test_account_deletion import _member, _workspace
from tests.test_identity_proof import _change, _said

NOW = datetime.now(timezone.utc).replace(microsecond=0)
SOON, LATER = NOW + timedelta(days=30), NOW + timedelta(days=40)
LAST_ADMIN = (409, "last_admin")


def _schedule(username: str, delete_after: datetime = SOON, suspended_from: datetime = NOW) -> None:
    _change(username, suspended_from=suspended_from, delete_after=delete_after)


def _unschedule(username: str) -> None:
    _change(username, suspended_from=None, delete_after=None)


def _closing(*tenant_ids: str) -> dict[UUID, Closing]:
    with Session(engine) as s:
        return closing_workspaces(s, [UUID(t) for t in tenant_ids])


def _id(client) -> str:
    return client.get("/api/users/me").json()["id"]


@pytest.fixture
def team(user_client, make_client):
    """alice and bob, the two admins of one workspace."""
    tenant_id = _workspace(user_client, "team")
    bob = _member(make_client, user_client, tenant_id, "bob", "admin")
    return user_client, bob, tenant_id


# ---------------------------------------------------------------------
# The setting
# ---------------------------------------------------------------------

@pytest.mark.parametrize(
    ("value", "days"), [(None, 0), ("", 0), (" ", 0), ("0", 0), ("30", 30), (" 30 ", 30), ("365", 365)]
)
def test_the_wait_is_a_number_of_days(value, days):
    assert parse_grace_days(value) == days


@pytest.mark.parametrize("value", ["366", "-1", "1.5", "30d", "٣", "9999"])
def test_any_other_wait_stops_the_start(value):
    with pytest.raises(RuntimeError, match="ACCOUNT_DELETION_GRACE_DAYS"):
        parse_grace_days(value)


def test_without_the_setting_there_is_no_wait():
    assert account_schedule.GRACE_DAYS == 0


# ---------------------------------------------------------------------
# The dates
# ---------------------------------------------------------------------

def test_an_account_is_suspended_from_its_day_on():
    assert not is_suspended(User(username="alice"))
    assert not is_suspended(User(username="alice", suspended_from=SOON, delete_after=LATER))
    assert is_suspended(User(username="alice", suspended_from=NOW, delete_after=LATER))


@pytest.mark.parametrize("alone", ["suspended_from", "delete_after"])
def test_the_two_dates_go_together(user_client, alone):
    with pytest.raises(IntegrityError):
        _change("alice", **{alone: SOON})


# ---------------------------------------------------------------------
# The workspaces
# ---------------------------------------------------------------------

def test_a_workspace_closes_when_every_admin_goes(team, make_client):
    alice, _, tenant_id = team
    other = _workspace(alice, "other")
    _member(make_client, alice, tenant_id, "carol", "manager")

    _schedule("alice", delete_after=SOON, suspended_from=NOW + timedelta(days=5))
    assert _closing(tenant_id) == {}
    _schedule("bob", delete_after=LATER, suspended_from=NOW)
    # The later of each, whoever it comes from.
    closing = Closing(read_only_from=NOW + timedelta(days=5), delete_after=LATER)
    assert _closing(tenant_id) == {UUID(tenant_id): closing}
    assert not closing.read_only
    assert Closing(read_only_from=NOW, delete_after=LATER).read_only
    # The one alice administers alone closes with her, in the same query.
    assert set(_closing(tenant_id, other)) == {UUID(tenant_id), UUID(other)}
    assert _closing() == {}


def test_a_cancel_or_a_new_admin_reopens_it(user_client, make_client):
    tenant_id = _workspace(user_client, "team")
    _schedule("alice")
    assert len(_closing(tenant_id)) == 1
    _unschedule("alice")
    assert _closing(tenant_id) == {}

    _schedule("alice", suspended_from=SOON)
    _member(make_client, user_client, tenant_id, "bob", "admin")
    assert _closing(tenant_id) == {}


def test_what_goes_with_an_account_counts_who_else_is_going(team):
    alice, _, tenant_id = team

    def fate(client):
        with Session(engine) as s:
            [found] = workspaces_of(s, UUID(_id(client)))
            return found.deleted, found.others_until

    assert fate(alice) == (False, None)
    _schedule("bob", delete_after=LATER, suspended_from=SOON)
    # Bob is the last to go, but nobody stays: it goes, not before his day.
    assert fate(alice) == (True, LATER)


def test_a_scheduled_admin_cannot_be_the_one_left(team):
    alice, _, tenant_id = team
    me = f"/api/tenants/{tenant_id}/members/{_id(alice)}"
    _schedule("bob", suspended_from=SOON)
    assert _said(alice.delete(me)) == LAST_ADMIN
    assert _said(alice.patch(me, json={"role": "manager"})) == LAST_ADMIN
    _unschedule("bob")
    assert alice.patch(me, json={"role": "manager"}).status_code == 200


@pytest.mark.parametrize("how", ["removed", "demoted"])
def test_a_scheduled_admin_can_be_removed_by_the_other(team, how):
    alice, bob, tenant_id = team
    member = f"/api/tenants/{tenant_id}/members/{_id(bob)}"
    _schedule("bob", suspended_from=SOON)
    r = alice.delete(member) if how == "removed" else alice.patch(member, json={"role": "viewer"})
    assert r.status_code == 200, r.text


def test_a_plain_member_leaves_whoever_is_going(user_client, make_client):
    tenant_id = _workspace(user_client, "team")
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    join(user_client, bob, tenant_id, "bob", "viewer")
    _schedule("alice", suspended_from=SOON)
    assert bob.delete(f"/api/tenants/{tenant_id}/members/{_id(bob)}").status_code == 200

"""Scheduling the deletion of an account, and cancelling it (#681): with a wait
set by the installation, or a day chosen by the user, nothing goes at once."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

import account_schedule
from models import AccountDeletionProof, AuditEvent, Tenant, User
from tests.conftest import delete_account, give_email, prove_deletion
from tests.test_account_deletion import (  # noqa: F401
    DELETION,
    _member,
    _preview,
    _rows,
    _workspace,
    mail,
)
from tests.test_account_deletion_proof import PROOF
from tests.test_account_schedule import _closing, _schedule
from tests.test_identity_proof import _said
from tests.test_passkey_login import _user
from tests.test_password_reset import smtp as _smtp  # noqa: F401

ME = "/api/users/me"
SCHEDULED = (409, "account_deletion_scheduled")
PROOF_REQUIRED = (403, "account_deletion_proof_required")
GONE = {"detail": "Account deleted"}


def _in(days: float) -> datetime:
    return datetime.now(timezone.utc) + timedelta(days=days)


def _day(text: str) -> datetime:
    return datetime.fromisoformat(text)


def _close(day: datetime, other: datetime) -> bool:
    return abs(day - other) < timedelta(minutes=1)


def _delete(client, workspace_ids=(), **body):
    return client.request(
        "DELETE", ME, json={"workspace_ids": [str(i) for i in workspace_ids], **body}
    )


def _schedule_me(client, workspace_ids=(), **body) -> dict:
    prove_deletion(client)
    r = _delete(client, workspace_ids, **body)
    assert r.status_code == 202, r.text
    return r.json()


def _nothing_scheduled(username: str = "alice") -> bool:
    user = _user(username)
    return user.suspended_from is None and user.delete_after is None


@pytest.fixture
def wait(monkeypatch):
    monkeypatch.setattr(account_schedule, "GRACE_DAYS", 30)


# A day far enough that the account keeps working meanwhile.
@pytest.fixture
def until() -> str:
    return _in(10).isoformat()


# ---------------------------------------------------------------------
# Scheduling
# ---------------------------------------------------------------------

def test_with_a_wait_the_account_is_scheduled(user_client, make_client, wait):
    team = _workspace(user_client, "team")
    _member(make_client, user_client, team, "bob", "viewer")
    prove_deletion(user_client)
    r = _delete(user_client, [team])

    assert r.status_code == 202, r.text
    assert set(r.json()) == {"suspended_from", "delete_after"}
    start, end = _day(r.json()["suspended_from"]), _day(r.json()["delete_after"])
    assert _close(start, _in(0)) and end - start == timedelta(days=30)
    alice = _user("alice")
    assert (alice.suspended_from, alice.delete_after) == (start, end)
    assert "set-cookie" not in r.headers
    assert len(_rows(Tenant)) == 1 and len(_rows(User)) == 2
    assert _rows(AccountDeletionProof) == []
    assert len(_closing(team)) == 1


@pytest.mark.parametrize("days", [0, 30])
def test_active_until_starts_the_wait_later(user_client, monkeypatch, until, days):
    monkeypatch.setattr(account_schedule, "GRACE_DAYS", days)
    dates = _schedule_me(user_client, active_until=until)
    assert _day(dates["suspended_from"]) == _day(until)
    assert _day(dates["delete_after"]) == _day(until) + timedelta(days=days)


def test_active_until_is_a_moment_wherever_it_is_said(user_client):
    """The same moment in another time zone is the same day here."""
    moment = _in(10).replace(microsecond=0)
    told = moment.astimezone(timezone(timedelta(hours=9))).isoformat()
    _schedule_me(user_client, active_until=told)
    assert _user("alice").suspended_from == moment


@pytest.mark.parametrize(
    ("until", "code"),
    [
        (lambda: _in(-1).isoformat(), "active_until_invalid"),
        (lambda: _in(401).isoformat(), "active_until_invalid"),
        (lambda: _in(10).replace(tzinfo=None).isoformat(), None),
    ],
    ids=["yesterday", "in 401 days", "no time zone"],
)
def test_a_wrong_active_until_is_refused(user_client, until, code):
    prove_deletion(user_client)
    assert _said(user_client.get(DELETION, params={"active_until": until()})) == (422, code)
    assert _said(_delete(user_client, active_until=until())) == (422, code)
    assert _nothing_scheduled()
    # The confirmations still count.
    assert _delete(user_client).json() == GONE


def test_the_preview_gives_the_dates(user_client, make_client, wait, until):
    team = _workspace(user_client, "team")
    _member(make_client, user_client, team, "bob", "admin")
    _schedule("bob", delete_after=_in(50))

    seen = _preview(user_client)
    assert (seen["grace_days"], seen["scheduled"], seen["if_until"]) == (30, None, None)
    assert _close(_day(seen["if_now"]["suspended_from"]), _in(0))
    assert _close(_day(seen["if_now"]["delete_after"]), _in(30))
    [workspace] = seen["workspaces"]
    assert workspace["outcome"] == "deleted"
    assert _close(_day(workspace["others_until"]), _in(50))

    seen = user_client.get(DELETION, params={"active_until": until}).json()
    assert _day(seen["if_until"]["suspended_from"]) == _day(until)
    assert _day(seen["if_until"]["delete_after"]) == _day(until) + timedelta(days=30)
    assert _close(_day(seen["if_now"]["suspended_from"]), _in(0))

    dates = _schedule_me(user_client, [team], active_until=until)
    assert _preview(user_client)["scheduled"] == dates


def test_with_no_wait_there_is_no_date(user_client):
    seen = _preview(user_client)
    assert (seen["grace_days"], seen["if_now"], seen["if_until"]) == (0, None, None)


# ---------------------------------------------------------------------
# Cancelling
# ---------------------------------------------------------------------

def test_a_cancel_puts_everything_back(user_client, until):
    team = _workspace(user_client, "team")
    _schedule_me(user_client, [team], active_until=until)
    assert len(_closing(team)) == 1
    for _ in range(2):
        assert user_client.delete(DELETION).status_code == 200
        assert _nothing_scheduled()
        assert _closing(team) == {}
    assert _preview(user_client)["scheduled"] is None
    _workspace(user_client, "another")


def test_a_cancel_is_for_a_browser_session(user_client, make_client, until):
    r = user_client.post(f"{ME}/api-tokens", json={"name": "script", "scope": "read-write"})
    _schedule_me(user_client, active_until=until)
    r = make_client().delete(DELETION, headers={"Authorization": f"Bearer {r.json()['token']}"})
    assert _said(r) == (403, "account_delete_browser_only")
    assert not _nothing_scheduled()


def test_deleting_again_after_a_cancel_takes_the_steps_again(user_client, until):
    _schedule_me(user_client, active_until=until)
    assert user_client.delete(DELETION).status_code == 200
    assert _said(_delete(user_client)) == PROOF_REQUIRED
    assert delete_account(user_client).json() == GONE


def test_what_is_scheduled_is_not_confirmed_twice(user_client, mail, until):  # noqa: F811
    dates = _schedule_me(user_client, active_until=until)
    give_email("alice", "alice@example.com")
    assert _said(_delete(user_client)) == SCHEDULED
    for step in ({"password": "wrong"}, {"send_email": True}):
        assert _said(user_client.post(PROOF, json=step)) == SCHEDULED
    assert mail == []
    assert _user("alice").delete_after == _day(dates["delete_after"])


# ---------------------------------------------------------------------
# The workspaces
# ---------------------------------------------------------------------

def test_no_new_workspace_while_scheduled(user_client, until):
    """It would go with the account, without having been in the confirmed list."""
    _schedule_me(user_client, active_until=until)
    for path in ("/api/tenants", "/api/personal/convert-to-tenant"):
        assert _said(user_client.post(path, json={"name": "late"})) == SCHEDULED
    assert _rows(Tenant) == []


def test_with_no_wait_a_workspace_goes_with_its_later_admin(user_client, make_client):
    team = _workspace(user_client, "team")
    solo = _workspace(user_client, "solo")
    _member(make_client, user_client, team, "bob", "admin")
    _schedule("bob", suspended_from=_in(5), delete_after=_in(5))

    assert delete_account(user_client, [team, solo]).json() == GONE
    assert [t.name for t in _rows(Tenant)] == ["team"]
    assert len(_closing(team)) == 1
    # Only what went is in the log.
    [event] = [e for e in _rows(AuditEvent) if e.action == "user.delete"]
    assert event.event_metadata == {"workspaces": [{"id": solo, "name": "solo"}]}


def test_scheduling_and_cancelling_are_audited(user_client, until):
    team = _workspace(user_client, "team")
    dates = _schedule_me(user_client, [team], active_until=until)
    for _ in range(2):
        user_client.delete(DELETION)
    events = [e for e in _rows(AuditEvent) if e.action.startswith("user.delete")]
    assert [e.action for e in events] == ["user.delete_scheduled", "user.delete_cancelled"]
    said = events[0].event_metadata
    assert said["workspaces"] == [{"id": team, "name": "team"}]
    assert {k: _day(said[k]) for k in dates} == {k: _day(v) for k, v in dates.items()}
    assert {(e.actor_label, e.tenant_id) for e in events} == {("alice", None)}

"""The job that deletes the accounts whose wait is over (#681)."""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

import account_deletion
from account_deletion import delete_account, delete_due_accounts
from dependencies import engine
from models import AuditEvent, Site, Tenant, User
from tests.conftest import login, register
from tests.test_account_deletion import DELETION, _member, _rows, _site, _workspace
from tests.test_account_schedule import NOW, SOON, _schedule
from tests.test_concurrent_writes import _while_another_writes
from tests.test_identity_proof import _said
from tests.test_passkey_login import _user

ME = "/api/users/me"
PAST = NOW - timedelta(seconds=1)


def _due(username: str = "alice", delete_after: datetime = PAST) -> None:
    _schedule(username, delete_after=delete_after, suspended_from=NOW - timedelta(days=30))


def _names(model=User) -> set[str]:
    field = "username" if model is User else "name"
    return {getattr(row, field) for row in _rows(model)}


def _delete_one(username: str) -> bool:
    user_id = _user(username).id
    with Session(engine) as s:
        done = delete_account(s, user_id)
        s.commit()
    return done


def test_an_account_goes_when_its_day_has_passed(user_client, make_client):
    team = _workspace(user_client, "team")
    _site(user_client, "site-a", team)
    assert user_client.post("/api/sites", json={"name": "home"}).status_code == 201
    bob = _member(make_client, user_client, team, "bob", "manager")
    assert bob.post("/api/personal").status_code == 200
    assert bob.post("/api/sites", json={"name": "bob-home"}).status_code == 201

    _due(delete_after=datetime.now(timezone.utc) + timedelta(seconds=30))
    assert delete_due_accounts() == 0
    assert not _delete_one("alice")
    assert _names() == {"alice", "bob"}

    _due()
    assert delete_due_accounts() == 1
    assert _names() == {"bob"}
    assert _names(Tenant) == set()
    assert _names(Site) == {"bob-home"}
    assert user_client.get(ME).status_code == 401
    events = [e for e in _rows(AuditEvent) if e.action == "user.delete"]
    assert len(events) == 1
    assert (events[0].category, events[0].actor_label) == ("security", "alice")
    assert events[0].event_metadata == {"workspaces": [{"id": team, "name": "team"}]}


def test_running_twice_changes_nothing(user_client, make_client):
    register(make_client(), "bob")
    _due()
    assert [delete_due_accounts(), delete_due_accounts()] == [1, 0]
    assert _names() == {"bob"}


def test_nobody_scheduled_nobody_goes(user_client):
    assert delete_due_accounts() == 0
    assert not _delete_one("alice")
    assert _names() == {"alice"}


def test_one_failing_does_not_stop_the_others(user_client, make_client, monkeypatch, caplog):
    register(make_client(), "bob")
    alice = _user("alice").id
    _due("alice", delete_after=PAST - timedelta(days=1))  # the first in turn
    _due("bob")
    real = account_deletion.delete_user

    def fails(session, user, fates):
        real(session, user, fates)
        if user.id == alice:
            raise RuntimeError("disk full")

    with monkeypatch.context() as m, caplog.at_level(logging.ERROR):
        m.setattr(account_deletion, "delete_user", fails)
        assert delete_due_accounts() == 1
    assert _names() == {"alice"}
    assert str(alice) in caplog.text
    assert delete_due_accounts() == 1
    assert _names() == set()


def _row_refused(*_):
    # What PostgreSQL says: the row, on a line of its own.
    orig = Exception("null value in column \"x\"\nDETAIL:  Failing row contains (hunter2).")
    raise IntegrityError("UPDATE wifi", None, orig)


def test_the_log_never_holds_a_row(user_client, monkeypatch, caplog):
    _due()
    monkeypatch.setattr(account_deletion, "delete_account", _row_refused)
    with caplog.at_level(logging.ERROR):
        assert delete_due_accounts() == 0
    assert str(_user("alice").id) in caplog.text
    assert "null value in column" in caplog.text
    assert "hunter2" not in caplog.text


def test_a_cancel_that_came_first_wins(user_client, monkeypatch):
    """Cancelled after the job had read who is due."""
    _due()
    real = delete_account

    def cancelled_meanwhile(session, user_id):
        assert user_client.delete(DELETION).status_code == 200
        return real(session, user_id)

    monkeypatch.setattr(account_deletion, "delete_account", cancelled_meanwhile)
    assert delete_due_accounts() == 0
    assert user_client.get(ME).json()["delete_after"] is None


def test_a_cancel_being_written_is_waited_for(user_client):
    _due()

    def cancel(session):
        user = session.get(User, _user("alice").id)
        user.suspended_from = user.delete_after = None
        session.add(user)

    assert _while_another_writes(cancel, delete_due_accounts) == 0
    assert _names() == {"alice"}


def test_a_cancel_that_came_later_finds_nobody(user_client):
    """The other way round: the job holds the account, the cancel waits."""
    _due()
    user_id = _user("alice").id
    r = _while_another_writes(
        lambda s: delete_account(s, user_id), lambda: user_client.delete(DELETION)
    )
    assert _said(r) == (401, "session_revoked")
    assert _names() == set()


def test_two_owners_and_the_workspace_goes_with_the_later(user_client, make_client):
    team = _workspace(user_client, "team")
    _site(user_client, "site-a", team)
    _member(make_client, user_client, team, "bob", "owner")
    _member(make_client, user_client, team, "carl", "viewer")
    _due("alice")
    _due("bob", delete_after=SOON)
    assert delete_due_accounts() == 1
    assert (_names(), _names(Tenant), _names(Site)) == ({"bob", "carl"}, {"team"}, {"site-a"})
    _due("bob")
    assert delete_due_accounts() == 1
    assert (_names(), _names(Tenant), _names(Site)) == ({"carl"}, set(), set())


def test_two_owners_due_together_take_the_workspace(user_client, make_client):
    """The app was off for both days."""
    team = _workspace(user_client, "team")
    _member(make_client, user_client, team, "bob", "owner")
    _due("alice")
    _due("bob")
    assert delete_due_accounts() == 2
    assert (_names(), _names(Tenant)) == (set(), set())


def test_a_workspace_with_a_new_owner_stays(user_client, make_client):
    team = _workspace(user_client, "team")
    _site(user_client, "site-a", team)
    bob = _member(make_client, user_client, team, "bob", "owner")
    _due("alice")
    assert delete_due_accounts() == 1
    assert _names(Tenant) == {"team"}
    sites = bob.get("/api/sites", headers={"X-Tenant-ID": team}).json()
    assert [s["name"] for s in sites] == ["site-a"]


def test_a_workspace_joined_while_it_waited_is_for_the_next_run(user_client, make_client, monkeypatch):
    """What was held isn't all there is any more: nothing goes on a guess."""
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    _workspace(bob, "team")
    _due()
    real, seen = account_deletion.owned_by, []

    def changes(session, user_id):
        found = real(session, user_id)
        seen.append(found)
        return found if len(seen) == 1 else found | {_rows(Tenant)[0].id}

    with monkeypatch.context() as m:
        m.setattr(account_deletion, "owned_by", changes)
        assert delete_due_accounts() == 0
    assert _names() == {"alice", "bob"}
    assert delete_due_accounts() == 1


# ---------------------------------------------------------------------
# When it runs
# ---------------------------------------------------------------------

def _until(true, seconds: float = 5) -> bool:
    end = time.monotonic() + seconds
    while not true() and time.monotonic() < end:
        time.sleep(0.01)
    return true()


def test_the_job_runs_at_the_start_and_stops_with_the_app(app, monkeypatch):
    began, go_on, over = threading.Event(), threading.Event(), threading.Event()

    def slow():
        began.set()
        go_on.wait(10)
        over.set()
        return 0

    monkeypatch.setattr(account_deletion, "delete_due_accounts", slow)
    with TestClient(app) as c:
        assert began.wait(5)
        # The app answers while the job is at work.
        assert c.get("/health").status_code == 200
        assert not over.is_set()
        go_on.set()
    # What it had begun was finished before the app was gone.
    assert over.is_set()


def test_the_job_goes_on_after_an_error(monkeypatch, caplog):
    """Its own job, not another server's: the one of the session may still be
    at its first run, and would be counted here."""
    runs = []

    def fails():
        runs.append(1)
        raise RuntimeError("the database is away")

    monkeypatch.setattr(account_deletion, "delete_due_accounts", fails)
    monkeypatch.setattr(account_deletion, "JOB_INTERVAL", timedelta(milliseconds=20))

    async def until_the_third() -> None:
        stop = asyncio.Event()
        job = asyncio.create_task(account_deletion.run_job(stop))
        assert await asyncio.to_thread(_until, lambda: len(runs) >= 3)
        stop.set()
        await asyncio.wait_for(job, 5)

    with caplog.at_level(logging.ERROR):
        asyncio.run(until_the_third())
    assert "the database is away" in caplog.text

"""The upgrade gives way to the version still serving and starts over (#610)."""

import logging

import pytest
from sqlalchemy.exc import OperationalError

import migration_lock


class _DriverError(Exception):
    def __init__(self, sqlstate):
        super().__init__("canceling statement, secret row values")
        self.sqlstate = sqlstate


def _error(sqlstate):
    return OperationalError("LOCK TABLE site", None, _DriverError(sqlstate))


@pytest.fixture
def clock(monkeypatch):
    """Time that passes only when the code sleeps; the sleeps, in order."""
    slept: list[float] = []
    monkeypatch.setattr(migration_lock.time, "sleep", slept.append)
    monkeypatch.setattr(migration_lock.time, "monotonic", lambda: sum(slept))
    return slept


def _failing(*errors):
    """An upgrade that raises each of `errors`, then works. Counts its runs."""
    left, runs = list(errors), []

    def upgrade():
        runs.append(1)
        if left:
            raise left.pop(0)

    return upgrade, runs


@pytest.mark.parametrize("sqlstate", ["55P03", "40P01"])
def test_a_taken_lock_starts_the_upgrade_over(clock, caplog, sqlstate):
    upgrade, runs = _failing(_error(sqlstate))
    with caplog.at_level(logging.WARNING, logger="alembic.lock"):
        migration_lock.retry_on_lock(upgrade)
    assert len(runs) == 2 and len(clock) == 1
    (record,) = [r for r in caplog.records if r.name == "alembic.lock"]
    assert "LOCK TABLE" not in record.getMessage() and "secret" not in record.getMessage()


def test_no_failure_runs_once(clock):
    upgrade, runs = _failing()
    migration_lock.retry_on_lock(upgrade)
    assert len(runs) == 1 and clock == []


@pytest.mark.parametrize("error", [_error("42P07"), _error(None), RuntimeError("the check failed")])
def test_another_error_is_raised_at_once(clock, error):
    upgrade, runs = _failing(error)
    with pytest.raises(type(error)) as raised:
        migration_lock.retry_on_lock(upgrade)
    assert raised.value is error and len(runs) == 1 and clock == []


def test_it_gives_up_with_the_real_error(clock):
    errors = [_error("55P03") for _ in range(1000)]
    upgrade, runs = _failing(*errors)
    with pytest.raises(OperationalError) as raised:
        migration_lock.retry_on_lock(upgrade)
    assert raised.value is errors[len(runs) - 1]
    assert 50 < sum(clock) <= migration_lock.GIVE_UP_AFTER_SECONDS
    assert max(clock) <= migration_lock.MAX_WAIT_SECONDS and clock[0] < clock[-1]

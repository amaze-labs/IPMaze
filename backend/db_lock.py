"""Hold the database BEFORE a check that decides a write (#542).

A route that reads ("is this address free?", "is there another admin?") and
then writes decides on what was true at the read: two requests at once both
pass. Take the lock first, then read: the second request waits for the first
to commit and sees what it wrote.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import false, update
from sqlmodel import Session, select


def lock_row(session: Session, model: Any, row_id: Any) -> None:
    """Hold `model`'s row `row_id` until this transaction ends.

    PostgreSQL: `FOR UPDATE` on the row. SQLite has one writer, but a read
    doesn't make a request the writer, and it ignores `FOR UPDATE`: an
    UPDATE that matches nothing takes the write lock (waiting for it like
    any write, #446) and changes nothing.

    Rows the session loaded before the lock are not read again: query, or
    `session.refresh`, what the check needs."""
    if session.get_bind().dialect.name == "sqlite":
        session.exec(update(model).where(false()).values(id=model.id).execution_options(synchronize_session=False))
    else:
        session.exec(select(model.id).where(model.id == row_id).with_for_update())

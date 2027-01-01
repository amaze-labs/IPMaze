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

# On the UPDATE that only takes SQLite's write lock: it matches no row, so the
# gate of `site_access.py` has nothing to judge.
CHANGES_NOTHING = "changes_nothing"


def lock_row(session: Session, model: Any, row_id: Any, *, key_share: bool = False) -> None:
    """Hold `model`'s row `row_id` until this transaction ends.

    PostgreSQL: `FOR UPDATE` on the row. SQLite has one writer, but a read
    doesn't make a request the writer, and it ignores `FOR UPDATE`: an
    UPDATE that matches nothing takes the write lock (waiting for it like
    any write, #446) and changes nothing.

    `key_share`: `FOR NO KEY UPDATE` instead. It still excludes every other
    `lock_row` and edit of the row, but not an INSERT that only references
    it (a foreign key takes `FOR KEY SHARE`), so the two can't deadlock.

    Rows the session loaded before the lock are not read again: query, or
    `session.refresh`, what the check needs."""
    if session.get_bind().dialect.name == "sqlite":
        session.exec(update(model).where(false()).values(id=model.id).execution_options(
            synchronize_session=False, **{CHANGES_NOTHING: True},
        ))
    else:
        session.exec(select(model.id).where(model.id == row_id).with_for_update(key_share=key_share))


def hold_and_refresh(session: Session, row: Any) -> None:
    """`lock_row(key_share=True)` on a row the session loaded before, then read
    again: what is decided on it from here on stays true until the commit.
    Pending changes are flushed first, or the new read would lose them."""
    session.flush()
    lock_row(session, type(row), row.id, key_share=True)
    session.refresh(row)


def lock_rows(session: Session, model: Any, *conditions: Any, **where: Any) -> None:
    """`lock_row(key_share=True)` on every row with these column values, by
    id: two requests that need several of them take them in one order, so
    neither can hold what the other waits for."""
    if session.get_bind().dialect.name == "sqlite":
        lock_row(session, model, None)
    else:
        session.exec(select(model.id).filter_by(**where).where(*conditions).order_by(model.id).with_for_update(key_share=True)).all()


def read_snapshot(session: Session) -> None:
    """Every read from here to the next commit sees the database as it is
    now, whatever is written meanwhile. Commit before writing anything:
    a write on top of a snapshot can be refused.

    SQLite: an explicit BEGIN, since the driver opens no transaction for a
    read; writers wait for its end (#446)."""
    session.commit()  # the isolation level is chosen before the first read
    if session.get_bind().dialect.name == "sqlite":
        session.connection().exec_driver_sql("BEGIN")
    else:
        session.connection(execution_options={"isolation_level": "REPEATABLE READ"})

"""SQLite has one writer (#446). A write that arrives while another one holds
the lock waits for it — long enough for the largest import — and a wait
that still runs out is a 503 with Retry-After, never a 500."""

import sqlite3

from sqlmodel import Session

from dependencies import SQLITE_BUSY_TIMEOUT_SECONDS, engine, get_session


def test_a_writer_waits_long_enough_for_a_big_import():
    with engine.connect() as conn:
        ms = conn.exec_driver_sql("PRAGMA busy_timeout").scalar()
    assert ms == SQLITE_BUSY_TIMEOUT_SECONDS * 1000 >= 30_000


def test_a_write_still_locked_after_the_wait_is_a_503(app, user_client):
    # The wait shortened for this one request, so the test doesn't sit out
    # the real 30 s; the pooled connection gets its timeout back after.
    def short_wait_session():
        with Session(engine) as session:
            # This very connection: after a rollback the session may take
            # another one from the pool, and leave this one impatient.
            raw = session.connection().connection.dbapi_connection
            raw.execute("PRAGMA busy_timeout = 200")
            try:
                yield session
            finally:
                raw.execute(f"PRAGMA busy_timeout = {SQLITE_BUSY_TIMEOUT_SECONDS * 1000}")

    # The engine's own file: DATABASE_FILE in the environment can name
    # another one once a module re-imports `tests.conftest`.
    other_writer = sqlite3.connect(engine.url.database, timeout=0)
    other_writer.execute("BEGIN IMMEDIATE")  # holds the write lock, like an import
    app.dependency_overrides[get_session] = short_wait_session
    try:
        r = user_client.post(
            "/api/sites", json={"name": "site-a", "latitude": 45.0, "longitude": 9.0}
        )
        assert r.status_code == 503, r.text
        assert r.json()["code"] == "database_busy"
        assert r.headers["retry-after"] == "5"
        assert r.headers["cache-control"] == "no-store"
        # Reads don't take the write lock: they keep answering.
        assert user_client.get("/api/sites").status_code == 200
    finally:
        app.dependency_overrides.pop(get_session, None)
        other_writer.rollback()
        other_writer.close()

    # Once the lock is free, the same request goes through.
    r = user_client.post(
        "/api/sites", json={"name": "site-a", "latitude": 45.0, "longitude": 9.0}
    )
    assert r.status_code == 201, r.text


def test_a_postgresql_deadlock_is_a_503(app, user_client):
    """PostgreSQL ends a deadlock by refusing one of the two (#576): that one
    did nothing, like a write that never got SQLite's lock."""
    from psycopg.errors import DeadlockDetected
    from sqlalchemy.exc import OperationalError

    def refused():
        raise OperationalError("DELETE FROM network", {}, DeadlockDetected("deadlock detected"))
        yield

    app.dependency_overrides[get_session] = refused
    try:
        r = user_client.get("/api/sites")
    finally:
        app.dependency_overrides.pop(get_session, None)
    assert r.status_code == 503, r.text
    assert r.json()["code"] == "database_busy"


def test_a_database_error_never_carries_the_values(user_client):
    """#545: the statement's parameters end up in the log with the
    traceback — a Wi-Fi password among them."""
    import pytest
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError

    with engine.connect() as conn, pytest.raises(OperationalError) as e:
        conn.execute(text("INSERT INTO no_such_table VALUES (:password)"), {"password": "hunter2-wifi"})
    assert "no_such_table" in str(e.value)
    assert "hunter2-wifi" not in str(e.value)


def test_an_integrity_error_logs_no_row_values():
    """PostgreSQL adds the row to its message, on a DETAIL line."""
    import asyncio
    import logging
    from types import SimpleNamespace

    from sqlalchemy.exc import IntegrityError

    from main import integrity_error_handler, log

    orig = Exception('null value in column "ssid"\nDETAIL:  Failing row contains (hunter2-wifi).')
    request = SimpleNamespace(method="POST", url=SimpleNamespace(path="/api/wifis"))
    records = []
    h = logging.Handler()
    h.emit = lambda r: records.append(r.getMessage())
    log.addHandler(h)
    try:
        asyncio.run(integrity_error_handler(request, IntegrityError("INSERT", {}, orig)))
    finally:
        log.removeHandler(h)
    assert records and 'null value in column "ssid"' in records[0]
    assert "hunter2-wifi" not in records[0]

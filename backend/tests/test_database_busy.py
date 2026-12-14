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
            conn = session.connection()
            conn.exec_driver_sql("PRAGMA busy_timeout = 200")
            try:
                yield session
            finally:
                session.rollback()
                session.connection().exec_driver_sql(
                    f"PRAGMA busy_timeout = {SQLITE_BUSY_TIMEOUT_SECONDS * 1000}"
                )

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

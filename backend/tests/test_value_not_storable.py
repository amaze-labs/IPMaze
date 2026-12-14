"""A value the database refuses as data is the caller's input, a 422 (#459).
PostgreSQL rejects a NUL character in text (and a string longer than its
column) with a DataError; it used to be the last-resort 500 — on the
sign-in too. The suite runs on SQLite, which stores both: the error is
raised the way psycopg raises it."""

from sqlalchemy.exc import DataError

from dependencies import get_session


class _NulRefused(Exception):
    def __str__(self):
        return "PostgreSQL text fields cannot contain NUL (0x00) bytes"


def _refusing_session():
    raise DataError("INSERT INTO site ...", {}, _NulRefused())
    yield  # pragma: no cover


def test_a_value_the_database_refuses_is_a_422(app, user_client):
    app.dependency_overrides[get_session] = _refusing_session
    try:
        for r in (
            user_client.post("/api/sites", json={"name": "a\u0000b", "latitude": 45.0, "longitude": 9.0}),
            user_client.post("/api/login", json={"username": "x\u0000", "password": "whatever"}),
        ):
            assert r.status_code == 422, r.text
            assert r.json()["code"] == "value_not_storable"
            assert r.headers["cache-control"] == "no-store"
    finally:
        app.dependency_overrides.pop(get_session, None)

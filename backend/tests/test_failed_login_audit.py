"""A failed login records what was typed only when it names an account
(#311): a password typed into the username field must not be stored."""

from sqlmodel import Session, select

from models import AuditEvent
from tests.conftest import register


def _labels(app):
    from dependencies import engine

    with Session(engine) as s:
        return [
            e.actor_label
            for e in s.exec(select(AuditEvent).where(AuditEvent.action == "auth.login.failed")).all()
        ]


def test_an_unknown_username_is_not_stored(client, app):
    r = client.post("/api/login", json={"username": "my-secret-password", "password": "x"})
    assert r.status_code == 401
    assert _labels(app) == ["unknown user"]


def test_a_real_username_is_kept(client, app):
    register(client, "alice")
    r = client.post("/api/login", json={"username": "alice", "password": "wrong-password"})
    assert r.status_code == 401
    assert _labels(app) == ["alice"]

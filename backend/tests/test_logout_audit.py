"""Signing out is recorded for a real session only (#453). The route needs
no session — signing out stays idempotent — and used to record
`auth.logout` for ANY call, as "anonymous": a loop of anonymous POSTs was
one committed audit row each, kept for AUDIT_RETENTION_DAYS."""

from sqlmodel import Session, select

from dependencies import ACCESS_TOKEN_COOKIE, engine
from models import AuditEvent


def _logouts():
    with Session(engine) as s:
        return s.exec(select(AuditEvent).where(AuditEvent.action == "auth.logout")).all()


def test_an_anonymous_sign_out_answers_but_records_nothing(client):
    for _ in range(5):
        assert client.post("/api/logout").status_code == 200
    client.cookies.set(ACCESS_TOKEN_COOKIE, "not.a.jwt")
    assert client.post("/api/logout").status_code == 200
    assert _logouts() == []


def test_a_real_sign_out_is_recorded_once_with_its_account(user_client):
    assert user_client.post("/api/logout").status_code == 200
    rows = _logouts()
    assert len(rows) == 1
    assert rows[0].actor_label == "alice"
    assert rows[0].actor_user_id is not None
    # The cookie is gone: a second call is anonymous, and not recorded.
    assert user_client.post("/api/logout").status_code == 200
    assert len(_logouts()) == 1


def test_a_revoked_session_signing_out_records_nothing(user_client, make_client):
    stale = dict(user_client.cookies)
    assert user_client.post("/api/users/me/logout-all").status_code == 200
    before = len(_logouts())
    other = make_client()
    for k, v in stale.items():
        other.cookies.set(k, v)
    assert other.post("/api/logout").status_code == 200
    assert len(_logouts()) == before

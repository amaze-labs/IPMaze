"""Changes to who can do what are written to the audit log (#471): a
service token's role, an account's email (where recovery goes) and
username (how it signs in), and an account's deletion."""

from sqlmodel import Session, select

from dependencies import engine
from models import AuditEvent
from tests.conftest import PASSWORD


def _events(action):
    with Session(engine) as s:
        return s.exec(select(AuditEvent).where(AuditEvent.action == action)).all()


def test_a_service_tokens_role_change_is_audited(user_client):
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    tok = user_client.post(
        f"/api/tenants/{t}/tokens", json={"name": "agent", "role": "viewer"}
    ).json()
    r = user_client.patch(f"/api/tenants/{t}/tokens/{tok['id']}", json={"role": "manager"})
    assert r.status_code == 200, r.text
    [e] = _events("tenant_token.update")
    assert str(e.tenant_id) == t
    assert e.target_label == "agent"
    assert e.event_metadata["role"] == "manager" and e.event_metadata["previous_role"] == "viewer"
    # A PATCH that changes nothing records nothing.
    user_client.patch(f"/api/tenants/{t}/tokens/{tok['id']}", json={"role": "manager"})
    assert len(_events("tenant_token.update")) == 1


def test_an_email_and_a_username_change_are_audited(user_client):
    me = user_client.get("/api/users/me").json()
    r = user_client.put(
        f"/api/users/{me['id']}",
        json={"email": "alice@example.com", "current_password": PASSWORD},
    )
    assert r.status_code == 200, r.text
    [e] = _events("user.email.change")
    assert e.tenant_id is None and e.actor_label == "alice"
    assert "alice@example.com" not in str(e.event_metadata or {})   # no address in the log

    r = user_client.put(f"/api/users/{me['id']}", json={"username": "alice2"})
    assert r.status_code == 200, r.text
    [e] = _events("user.username.change")
    assert e.event_metadata == {"previous_username": "alice", "username": "alice2"}

    user_client.put(f"/api/users/{me['id']}", json={"full_name": "Alice Example"})
    assert len(_events("user.email.change")) == len(_events("user.username.change")) == 1


def test_an_account_deletion_is_audited(user_client):
    r = user_client.request("DELETE", "/api/users/me", json={"password": PASSWORD})
    assert r.status_code == 200, r.text
    [e] = _events("user.delete")
    assert e.actor_label == "alice" and e.tenant_id is None

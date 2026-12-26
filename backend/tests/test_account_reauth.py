"""Moving the email and deleting the account ask for the current password
(#306): a session someone holds for a minute must not be enough to send the
password recovery elsewhere, or to wipe the account. A wrong or missing
password is a 403 — a 401 would read as "signed out" in the SPA."""

from tests.conftest import PASSWORD, delete_account


def _me(c):
    return c.get("/api/users/me").json()


def test_an_email_change_needs_the_current_password(user_client):
    me = _me(user_client)
    url = f"/api/users/{me['id']}"
    for body in ({}, {"current_password": "not-the-password"}):
        r = user_client.put(url, json={"email": "new@example.com", **body})
        assert r.status_code == 403, (body, r.text)
    assert _me(user_client)["email"] == me["email"]

    r = user_client.put(url, json={"email": "new@example.com", "current_password": PASSWORD})
    assert r.status_code == 200, r.text
    assert _me(user_client)["email"] == "new@example.com"


def test_the_rest_of_the_profile_needs_no_password(user_client):
    me = _me(user_client)
    r = user_client.put(f"/api/users/{me['id']}", json={"full_name": "Alice Example"})
    assert r.status_code == 200, r.text


def test_the_password_is_never_stored_or_echoed(user_client):
    me = _me(user_client)
    r = user_client.put(
        f"/api/users/{me['id']}",
        json={"email": "new@example.com", "current_password": PASSWORD},
    )
    assert "current_password" not in r.json()
    assert PASSWORD not in r.text


def test_deleting_the_account_needs_the_current_password(user_client):
    r = user_client.post("/api/users/me/deletion/proof", json={"password": "not-the-password"})
    assert r.status_code == 403, r.text
    r = user_client.request("DELETE", "/api/users/me", json={"workspace_ids": []})
    assert r.status_code == 403, r.text
    assert user_client.get("/api/users/me").status_code == 200

    r = delete_account(user_client)
    assert r.status_code == 200, r.text
    assert user_client.get("/api/users/me").status_code == 401


# ---- #454: the password change re-authenticates like the others ----------
def test_wrong_current_passwords_on_a_password_change_are_limited_and_audited(
    user_client, monkeypatch
):
    import rate_limit
    from sqlmodel import Session, select

    from dependencies import engine
    from models import AuditEvent

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    body = {"old_password": "not-the-password", "new_password": "another long passphrase 123"}
    statuses = [
        user_client.post("/api/users/me/password", json=body).status_code
        for _ in range(11)
    ]
    assert statuses[:10] == [403] * 10  # signed in: never a 401 (#455)
    assert statuses[10] == 429
    # Past the limit even the right password waits: no guessing around it.
    r = user_client.post(
        "/api/users/me/password", json={**body, "old_password": PASSWORD}
    )
    assert r.status_code == 429
    with Session(engine) as s:
        failed = s.exec(
            select(AuditEvent).where(AuditEvent.action == "auth.password_change.failed")
        ).all()
    assert len(failed) == 10
    assert {e.actor_label for e in failed} == {"alice"}

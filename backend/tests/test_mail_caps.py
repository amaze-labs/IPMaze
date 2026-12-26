"""Outgoing mail is capped, per purpose (#458). An invitation was limited per
inviting account only, a reset per address: a few accounts on an open
instance could make IPMaze mail any address without end. The budgets are
per purpose — a flood of invitations never stops a password reset — and
checked before anything changes, so a reset over its budget keeps the
link already sent valid. The API answers the same either way."""

import pytest

import mailer
import rate_limit
from rate_limit import RateLimiter
from tests.conftest import give_email, register


@pytest.fixture
def outbox(monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit, "_MAIL_LIMITS", {
        "reset": {"recipient": RateLimiter(3, 3600), "instance": RateLimiter(100, 3600)},
        "signup": {
            "recipient": RateLimiter(3, 3600), "address": RateLimiter(10, 3600),
            "instance": RateLimiter(100, 3600),
        },
        "confirm": {
            "recipient": RateLimiter(3, 3600), "address": RateLimiter(10, 3600),
            "sender": RateLimiter(10, 3600), "instance": RateLimiter(100, 3600),
        },
        "invitation": {
            "recipient": RateLimiter(3, 3600), "address": RateLimiter(10, 3600),
            "sender": RateLimiter(20, 3600),
            "instance": RateLimiter(100, 3600),
        },
    })
    for name in ("password_reset_request_limiter",):
        monkeypatch.setattr(rate_limit, name, RateLimiter(10_000, 60))
    import routers.password_reset as pr_router
    import routers.tenants as tenants_router
    monkeypatch.setattr(pr_router, "password_reset_request_limiter", RateLimiter(10_000, 60))
    monkeypatch.setattr(tenants_router, "invitation_create_limiter", RateLimiter(10_000, 60))
    import routers.users as users_router
    monkeypatch.setattr(users_router, "register_limiter", RateLimiter(10_000, 60))
    for name in ("login_ip_limiter", "login_username_limiter", "login_username_overflow_limiter"):
        monkeypatch.setattr(rate_limit, name, RateLimiter(10_000, 60))
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    sent = []
    monkeypatch.setattr(mailer, "deliver", lambda message: sent.append((message["To"], message.get_content())))
    return sent


def _invite(client, tid, email):
    r = client.post(f"/api/tenants/{tid}/invitations", json={"identifier": email, "role": "viewer"})
    assert r.status_code == 201, r.text


def test_one_workspace_mails_one_address_three_times_an_hour(user_client, outbox):
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    for _ in range(5):
        _invite(user_client, t, "victim@example.com")
    _invite(user_client, t, "VICTIM@example.com")         # same mailbox
    _invite(user_client, t, "other@example.com")
    assert [to for to, _ in outbox] == ["victim@example.com"] * 3 + ["other@example.com"]


def test_a_reset_over_its_budget_keeps_the_link_already_sent(client, outbox):
    register(client, "carol")
    give_email("carol", "carol@example.com")
    for _ in range(5):
        r = client.post("/api/auth/password-reset/request", json={"identifier": "carol@example.com"})
        assert r.status_code == 200
    assert len(outbox) == 3
    # The last link mailed still resets the password.
    token = outbox[-1][1].split("token=")[1].split()[0]
    r = client.post("/api/auth/password-reset/confirm", json={"token": token, "new_password": "a brand new passphrase 2026"})
    assert r.status_code == 200, r.text


def test_invitations_never_use_up_the_reset_budget(user_client, client, outbox, monkeypatch):
    rate_limit._MAIL_LIMITS["invitation"]["instance"] = RateLimiter(2, 3600)
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    for i in range(5):
        _invite(user_client, t, f"user{i}@example.com")
    assert len(outbox) == 2                                # the invitation budget
    register(client, "dave")
    give_email("dave", "dave@example.com")
    client.post("/api/auth/password-reset/request", json={"identifier": "dave@example.com"})
    assert outbox[-1][0] == "dave@example.com"             # a reset still goes out


def test_many_workspaces_together_mail_one_address_ten_times_an_hour(user_client, make_client, outbox):
    """A workspace each doesn't multiply the cap on one mailbox."""
    from tests.conftest import login

    tids = []
    for i in range(5):
        c = make_client()
        register(c, f"spammer{i}")
        login(c, f"spammer{i}")
        tids.append((c, c.post("/api/tenants", json={"name": f"ws-{i}"}).json()["id"]))
    for c, t in tids:
        for _ in range(3):
            _invite(c, t, "victim@example.com")
    assert [to for to, _ in outbox].count("victim@example.com") == 10


def test_a_mail_refused_by_one_budget_spends_none_of_the_others(user_client, outbox):
    """An inviter over its own cap doesn't use up the address's budget."""
    rate_limit._MAIL_LIMITS["invitation"]["sender"] = RateLimiter(2, 3600)
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    for i in range(6):
        _invite(user_client, t, f"user{i}@example.com")
    assert len(outbox) == 2
    assert rate_limit._MAIL_LIMITS["invitation"]["address"].has_token("mail:invitation:addr:user5@example.com")
    bucket = rate_limit._MAIL_LIMITS["invitation"]["recipient"]._buckets
    assert not any("user5@example.com" in k for k in bucket)

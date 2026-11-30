"""Mail is capped per recipient and per instance (#458). An invitation was
limited per inviting account only, a reset per address: a few accounts on
an open instance could send IPMaze mail, with text of their choosing, to
any address without end. The cap is at the one place mail leaves,
`mailer.send`; over it nothing is sent, and the API answers exactly as it
would have (no oracle)."""

import pytest

import mailer
import rate_limit
from rate_limit import RateLimiter


@pytest.fixture
def outbox(monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit, "mail_recipient_limiter", RateLimiter(3, 3600))
    monkeypatch.setattr(rate_limit, "mail_instance_limiter", RateLimiter(100, 3600))
    sent = []
    monkeypatch.setattr(mailer, "deliver", lambda message: sent.append(message["To"]))
    return sent


def test_one_address_gets_three_mails_an_hour(outbox):
    for _ in range(5):
        mailer.send("victim@example.com", "Hello", "text")
    mailer.send("VICTIM@example.com", "Hello", "text")   # same mailbox
    mailer.send("other@example.com", "Hello", "text")
    assert outbox == ["victim@example.com"] * 3 + ["other@example.com"]


def test_the_instance_sends_at_most_its_hourly_budget(outbox, monkeypatch):
    monkeypatch.setattr(rate_limit, "mail_instance_limiter", RateLimiter(4, 3600))
    for i in range(10):
        mailer.send(f"user{i}@example.com", "Hello", "text")
    assert len(outbox) == 4


def test_an_invitation_over_the_cap_still_answers_201(user_client, outbox, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    monkeypatch.setattr(rate_limit, "invitation_create_limiter", RateLimiter(1000, 60))
    import routers.tenants as tenants_router
    monkeypatch.setattr(tenants_router, "invitation_create_limiter", RateLimiter(1000, 60))
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    for _ in range(5):
        r = user_client.post(
            f"/api/tenants/{t}/invitations",
            json={"identifier": "victim@example.com", "role": "viewer"},
        )
        assert r.status_code == 201, r.text
    assert outbox == ["victim@example.com"] * 3

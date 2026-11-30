"""The per-client limits count an IPv6 client by its /64 (#457). One host
owns a /64 — as many fresh addresses as it likes — so a limit keyed on the
full address (registration, reset mails, login, token guessing) never
applied to it."""

import pytest
from starlette.requests import Request
from starlette.testclient import TestClient

import rate_limit
from rate_limit import rate_key
from tests.conftest import PASSWORD


def _req(host):
    return Request({"type": "http", "client": (host, 1234) if host else None, "headers": []})


@pytest.mark.parametrize("host, key", [
    ("198.51.100.7", "198.51.100.7"),
    ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
    ("2001:db8:1:2:bbbb:cccc:dddd:eeee", "2001:db8:1:2::/64"),
    ("::ffff:198.51.100.7", "198.51.100.7"),        # an IPv4 client on a dual stack
    ("testclient", "testclient"),                    # not an address: as is
    (None, "unknown"),
])
def test_the_key_of_a_client(host, key):
    assert rate_key(_req(host)) == key


def test_registrations_from_one_ipv6_64_share_one_budget(app, _server, monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    statuses = []
    for i in range(4):
        c = TestClient(app, client=(f"2001:db8:47:57::{i + 1:x}", 50000))
        r = c.post("/api/register", json={"username": f"user-{i}", "password": PASSWORD})
        statuses.append(r.status_code)
    assert statuses == [200, 200, 200, 429]
    # Another /64 has its own.
    c = TestClient(app, client=("2001:db8:47:58::1", 50000))
    assert c.post("/api/register", json={"username": "user-x", "password": PASSWORD}).status_code == 200

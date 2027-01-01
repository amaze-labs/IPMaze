"""The next free address and the last scan (#595): one that somebody answered
at is offered only when no other is left. A scan takes no address: nothing else
of a network's usage changes."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import update
from sqlmodel import Session

import models as m
from dependencies import engine
from tests.test_scan_report import send, site  # noqa: F401


def offered(c, network, headers=None) -> str | None:
    """`next-ip`'s answer, which the usage has to agree with."""
    r = c.get(f"/api/networks/{network['id']}/next-ip", headers=headers)
    usage = c.get("/api/networks/usage", headers=headers).json()
    said = r.json()["ip"] if r.status_code == 200 else None
    assert [u["next_ip"] for u in usage if u["network_id"] == network["id"]] == [said]
    return said


def usage_of(c, network) -> dict:
    [usage] = [u for u in c.get("/api/networks/usage").json() if u["network_id"] == network["id"]]
    return {k: v for k, v in usage.items() if k != "next_ip"}


@pytest.fixture
def answered(api, site):  # noqa: F811
    def report(*ips, **over):
        r = send(api.c, site, **{"method": "ping", "excluded": [], "answers": [{"ip": ip} for ip in ips], **over})
        assert r.status_code == 204, r.text
    return report


def test_an_address_that_answered_is_passed_over(api, site, answered):  # noqa: F811
    network = site["network"]
    first, before = offered(api.c, network), usage_of(api.c, network)
    assert first == "10.20.0.1"
    answered("10.20.0.1", "10.20.0.2")
    assert offered(api.c, network) == "10.20.0.3"
    assert usage_of(api.c, network) == before
    # Nothing keeps it from being recorded there.
    api.interface(api.host("nas-01")["id"], "eth0", network_id=network["id"], ip="10.20.0.1")
    answered()
    assert offered(api.c, network) == "10.20.0.2"


def test_one_that_is_ignored_is_still_taken_by_somebody(api, site, answered):  # noqa: F811
    answered("10.20.0.1")
    r = api.c.post(f"/api/networks/{site['network']['id']}/scan-ignores", json={"ip": "10.20.0.1"})
    assert r.status_code == 201, r.text
    assert offered(api.c, site["network"]) == "10.20.0.2"


def test_a_network_is_never_full_because_of_a_scan(api, site):  # noqa: F811
    small = api.network(site["id"], "10.30.0.0/29", gateway="10.30.0.1")
    ips = [f"10.30.0.{n}" for n in range(1, 7)]
    api.interface(api.host("nas-01")["id"], "eth0", network_id=small["id"], ip="10.30.0.2")
    before = usage_of(api.c, small)
    r = send(api.c, site, subnet="10.30.0.0/29", method="ping", excluded=[], answers=[{"ip": ip} for ip in ips])
    assert r.status_code == 204, r.text
    assert offered(api.c, small) == "10.30.0.3"
    assert usage_of(api.c, small) == before and not before["full"]


def test_a_scan_too_old_says_nothing(api, site, answered):  # noqa: F811
    answered("10.20.0.1")
    with Session(engine) as s:
        s.execute(update(m.NetworkScan).values(scanned_at=datetime.now(timezone.utc) - timedelta(days=40)))
        s.commit()
    assert offered(api.c, site["network"]) == "10.20.0.1"


def test_a_token_that_cannot_read_the_finds_is_not_told(api, site, answered, make_client):  # noqa: F811
    """The address it gets is the one it would get without a scan."""
    answered("10.20.0.1")
    shown = ["addresses", "gateway", "dhcp_start", "dhcp_end", "usage"]

    def asked(**more) -> str | None:
        r = api.c.post("/api/users/me/api-tokens", json={
            "name": "script", "scope": "read", "limits": {"areas": {"networks": {"show": shown}, **more}},
        })
        assert r.status_code == 201, r.text
        headers = {"Authorization": f"Bearer {r.json()['token']}"}
        return offered(make_client(), site["network"], headers)

    assert asked() == "10.20.0.1"
    assert asked(scans={"show": ["findings"]}) == "10.20.0.2"

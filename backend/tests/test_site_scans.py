"""Scans and an access kept to some sites (#595, #742): a scan is compared with
everything that is recorded, and what the access doesn't see is there without a
name. The scanner's own token may be kept to its site."""

from __future__ import annotations

import pytest

from tests.test_site_members import _in, _limit
from tests.test_site_tokens import MILAN, ROME, _call, _make, team  # noqa: F401

MAC, PHONE = "00:00:5E:00:53:01", "00:00:5E:00:53:02"


def _report(subnet: str, *answers) -> dict:
    return {"subnet": subnet, "method": "arp", "interval_seconds": 3600, "excluded": [],
            "answers": [{"ip": ip, "macs": [{"mac": mac}]} for ip, mac in answers]}


@pytest.fixture
def net(team):  # noqa: F811
    """A host at Rome, whose MAC answers at Milan; both networks by subnet."""
    t, alice, milan, rome = team
    networks = {n["subnet"]: n["id"] for n in alice.get("/api/networks", headers=_in(t)).json()}
    r = alice.post("/api/hosts", headers=_in(t), json={"hostname": "secret-nas", "kind": "physical"})
    assert r.status_code == 201, r.text
    r = alice.post("/api/interfaces", headers=_in(t), json={
        "host_id": r.json()["id"], "name": "eth0", "network_id": networks[ROME], "ip": "10.1.0.9", "mac": MAC,
    })
    assert r.status_code == 201, r.text
    return networks


def test_the_scanners_token_may_be_kept_to_its_site(team, net, make_client):  # noqa: F811
    t, alice, milan, rome = team
    made = _make(alice, t, role="manager", sites=_limit(milan))
    report = _report(MILAN, ("10.0.0.9", PHONE))
    for _ in range(2):  # the second drops what the first left
        r = _call(make_client, made, f"/api/sites/{milan}/agent/scan", "POST", json=report)
        assert r.status_code == 204, r.text
    r = _call(make_client, made, f"/api/sites/{rome}/agent/scan", "POST", json=_report(ROME, ("10.1.0.9", MAC)))
    assert (r.status_code, r.json()["code"]) == (404, "site_not_found")
    assert [s["subnet"] for s in alice.get("/api/scans", headers=_in(t)).json()] == [MILAN]


def test_a_hidden_device_is_not_an_unknown_one(team, net, make_client):  # noqa: F811
    t, alice, milan, rome = team
    for site, subnet, ip in ((milan, MILAN, "10.0.0.9"), (rome, ROME, "10.1.0.9")):
        r = alice.post(f"/api/sites/{site}/agent/scan", headers=_in(t), json=_report(subnet, (ip, MAC)))
        assert r.status_code == 204, r.text
    made = _make(alice, t, sites=_limit(milan))
    r = _call(make_client, made, "/api/scans")
    [scan] = r.json()
    assert scan["subnet"] == MILAN and "secret-nas" not in r.text and "10.1.0.9" not in r.text
    [whole] = [s for s in alice.get("/api/scans", headers=_in(t)).json() if s["subnet"] == MILAN]
    [finding], [full] = scan["findings"], whole["findings"]
    assert [d["name"] for d in full["devices"]] == ["secret-nas"]
    assert (finding["kind"], finding["ip"], finding["devices"]) == (full["kind"], "10.0.0.9", [])
    assert "devices" in finding["_withheld"]
    assert _call(make_client, made, f"/api/networks/{net[MILAN]}/scan").json() == scan
    assert _call(make_client, made, f"/api/networks/{net[ROME]}/scan").status_code == 404


def test_ignoring_and_forgetting_only_there(team, net, make_client):  # noqa: F811
    t, alice, milan, rome = team
    for site, subnet, ip in ((milan, MILAN, "10.0.0.9"), (rome, ROME, "10.1.0.8")):
        r = alice.post(f"/api/sites/{site}/agent/scan", headers=_in(t), json=_report(subnet, (ip, PHONE)))
        assert r.status_code == 204, r.text
    made = _make(alice, t, role="manager", sites=_limit(milan))

    def call(path, method="POST", **kw):
        return _call(make_client, made, path, method, **kw)

    assert call(f"/api/networks/{net[ROME]}/scan-ignores", json={"mac": PHONE}).status_code == 404
    assert call(f"/api/networks/{net[ROME]}/scan", "DELETE").status_code == 404
    r = call(f"/api/networks/{net[MILAN]}/scan-ignores", json={"mac": PHONE})
    assert r.status_code == 201, r.text
    assert call(f"/api/networks/{net[MILAN]}/scan-ignores/{r.json()['id']}", "DELETE").status_code == 200
    r = call(f"/api/networks/{net[MILAN]}/scan", "DELETE")
    assert r.status_code == 200, r.text
    assert [s["subnet"] for s in alice.get("/api/scans", headers=_in(t)).json()] == [ROME]


def test_the_next_free_address_passes_over_what_answered_there(team, net, make_client):  # noqa: F811
    t, alice, milan, _ = team
    made = _make(alice, t, sites=_limit(milan))
    path = f"/api/networks/{net[MILAN]}/next-ip"
    first = _call(make_client, made, path).json()["ip"]
    r = alice.post(f"/api/sites/{milan}/agent/scan", headers=_in(t), json=_report(MILAN, (first, PHONE)))
    assert r.status_code == 204, r.text
    assert _call(make_client, made, path).json()["ip"] not in (first, None)


def test_a_device_they_see_by_a_mac_they_do_not(team, net, make_client):  # noqa: F811
    """A host at both sites answers at Milan with the MAC of its interface at
    Rome: naming it would tell them that MAC."""
    t, alice, milan, rome = team
    host = alice.get("/api/interfaces", headers=_in(t)).json()[0]["host_id"]
    r = alice.post("/api/interfaces", headers=_in(t), json={
        "host_id": host, "name": "eth1", "network_id": net[MILAN], "ip": "10.0.0.20", "mac": PHONE,
    })
    assert r.status_code == 201, r.text
    made = _make(alice, t, sites=_limit(milan))

    def found(*answers, also=()):
        report = _report(MILAN, *answers)
        report["answers"][0]["macs"] += [{"mac": mac} for mac in also]
        r = alice.post(f"/api/sites/{milan}/agent/scan", headers=_in(t), json=report)
        assert r.status_code == 204, r.text
        [finding] = _call(make_client, made, "/api/scans").json()[0]["findings"]
        return finding

    hidden = found(("10.0.0.9", MAC))
    assert (hidden["kind"], hidden["devices"], hidden["recorded"]) == ("address_changed", [], [])
    assert {"devices", "recorded"} <= set(hidden["_withheld"])
    # Nor beside a MAC of nobody's.
    conflict = found(("10.0.0.9", MAC), also=["00:00:5E:00:53:99"])
    assert (conflict["kind"], conflict["devices"]) == ("ip_conflict", []) and "devices" in conflict["_withheld"]
    # By the MAC they do see, it is named.
    conflict = found(("10.0.0.9", PHONE), also=["00:00:5E:00:53:99"])
    assert (conflict["kind"], [d["name"] for d in conflict["devices"]]) == ("ip_conflict", ["secret-nas"])
    seen = found(("10.0.0.9", PHONE))
    assert ([d["name"] for d in seen["devices"]], seen["recorded"]) == (["secret-nas"], ["10.0.0.20"])


def test_nothing_is_withheld_that_was_not_there(team, net, make_client):  # noqa: F811
    t, alice, milan, _ = team
    alice.post(f"/api/sites/{milan}/agent/scan", headers=_in(t), json=_report(MILAN, ("10.0.0.9", MAC)))
    made = _make(alice, t, sites=_limit(milan))
    [finding] = _call(make_client, made, "/api/scans").json()[0]["findings"]
    assert (finding["kind"], finding["_withheld"]) == ("address_not_recorded", ["devices"])

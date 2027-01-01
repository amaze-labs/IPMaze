"""How the last scan of a network differs from what is recorded (#595), read
through the API: worked out at every read, never stored. The rules themselves
are in `test_scan_compare.py`."""

from __future__ import annotations

import json
import threading
from datetime import datetime, timedelta, timezone
from ipaddress import ip_network
from itertools import islice
from uuid import UUID

import pytest
from sqlalchemy import event, update
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, select

import models as m
import token_limits as t
from dependencies import RequestContext, engine
from routers import _scan
from routers._scan import load_inventories
from tests.conftest import join
from tests.test_authorization_matrix import DEMO, _me
from tests.test_scan_report import (  # noqa: F401
    SUBNET, _bearer, _member, add, code, rows, seen, send, site, workspace,
)


def hw(n: int) -> str:
    return f"00:00:5E:00:53:{n:02X}"


def at(n: int, mac: int, **more) -> dict:
    return seen(f"10.20.0.{n}", hw(mac), **more)


def scan_of(c, network, headers=None) -> dict:
    r = c.get(f"/api/networks/{network['id']}/scan", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def told(scan) -> list[tuple]:
    return [(f["kind"], f["ip"]) for f in scan["findings"]]


@pytest.fixture
def look(api, site):  # noqa: F811
    """Report these answers on the network and read what differs."""
    def report(*answers, **over) -> dict:
        r = send(api.c, site, **{"excluded": [], "answers": list(answers), **over})
        assert r.status_code == 204, r.text
        return scan_of(api.c, site["network"])

    return report


@pytest.fixture
def pool(api, site):  # noqa: F811
    r = api.c.put(f"/api/networks/{site['network']['id']}", json={"dhcp_start": "10.20.0.100", "dhcp_end": "10.20.0.199"})
    assert r.status_code == 200, r.text


def nic(api, site, hostname, ip=None, mac=None, **kw) -> dict:  # noqa: F811
    host = api.host(hostname)
    return api.interface(
        host["id"], "eth0", network_id=site["network"]["id"], ip=ip and f"10.20.0.{ip}", mac=mac and hw(mac), **kw,
    )


def appliance(api, site, name, **kw) -> dict:  # noqa: F811
    return api._post("/api/appliances", {"site_id": site["id"], "name": name, "kind": "router", **kw})


def managed(site, ip) -> dict:  # noqa: F811
    return {"management_network_id": site["network"]["id"], "management_ip": f"10.20.0.{ip}"}


def scanned_ago(network_id, interval=None, **ago) -> None:
    with Session(engine) as s:
        s.exec(update(m.NetworkScan).where(m.NetworkScan.network_id == UUID(network_id)).values(
            scanned_at=datetime.now(timezone.utc) - timedelta(**ago), interval_seconds=interval,
        ))
        s.commit()


# --------------------------------------------------------------- the answer


def test_a_find_disappears_when_it_is_recorded(api, site, look, rows):  # noqa: F811
    scan = look(seen(name="printer-02.lan", macs=[{"mac": hw(0x57), "vendor": "Example Devices, Inc."}]), interval_seconds=3600)
    [stored] = rows(m.NetworkScan)
    assert datetime.fromisoformat(scan.pop("scanned_at")) == stored.scanned_at
    assert datetime.fromisoformat(scan.pop("stale_at")) == stored.scanned_at + timedelta(hours=24)
    assert scan == {
        "network_id": site["network"]["id"], "subnet": SUBNET, "site_id": site["id"], "method": "arp",
        "answered": 1, "matched": 0, "leases": 0, "silent": 0, "differences": 1, "pool_hidden": 0, "ignored": [],
        "findings": [{
            "kind": "not_recorded", "ip": "10.20.0.57", "macs": [{"mac": hw(0x57), "vendor": "Example Devices, Inc."}],
            "name": "printer-02.lan", "port": None, "pool": "unknown", "hint": None, "devices": [], "owner": None,
            "recorded": [], "recorded_in_pool": False, "count": None, "fix": None,
        }],
    }

    nic(api, site, "printer-02", 57, 0x57)
    scan = scan_of(api.c, site["network"])
    assert (scan["findings"], scan["answered"], scan["matched"], scan["differences"]) == ([], 1, 1, 0)


def test_the_counts(api, site, look, pool):  # noqa: F811
    nic(api, site, "nas-01", 10, 10)
    nic(api, site, "nas-02", 11, 11)
    proxied = [at(50 + i, 1) for i in range(10)]
    scan = look(at(10, 10), at(57, 1), at(143, 9), *[a for a in proxied if a["ip"] != "10.20.0.57"], at(90, 1))
    # A line about the whole scan is no difference to correct.
    assert told(scan) == [("one_mac_many_addresses", "10.20.0.50"), ("not_recorded", "10.20.0.143")]
    assert scan["findings"][0]["count"] == 11
    assert [scan[k] for k in ("answered", "matched", "leases", "silent", "differences")] == [2, 1, 0, 1, 1]

    scan = look(*({"ip": f"10.20.0.{n}"} for n in (10, 57, 143)), method="ping")
    assert told(scan) == [("not_recorded", "10.20.0.57")] and scan["method"] == "ping"
    assert [scan[k] for k in ("answered", "matched", "leases", "silent", "differences")] == [3, 1, 1, 1, 1]
    scan = look(method="ping")
    assert (told(scan), scan["differences"]) == ([("nothing_answered", None)], 0)


def test_who_a_finding_names(api, site, look):  # noqa: F811
    first, second = (nic(api, site, f"nas-0{n}", 9 + n, 9 + n) for n in (1, 2))
    api._post("/api/reservations", {"network_id": site["network"]["id"], "ip": "10.20.0.20", "note": "for the new NAS"})
    [reserved] = api.c.get("/api/reservations").json()
    r = api.c.put(f"/api/networks/{site['network']['id']}", json={"gateway": "10.20.0.1"})
    assert r.status_code == 200, r.text
    scan = look(
        at(1, 0x30), at(10, 11), at(20, 0x57),
        seen("10.20.0.12", macs=[{"mac": hw(n)} for n in (11, 10)]), seen("10.20.0.60", "52:54:00:00:53:01"),
    )
    named = {f["ip"]: ([d["name"] for d in f["devices"]], f["owner"]) for f in scan["findings"]}
    assert named == {
        "10.20.0.10": (["nas-02"], {"kind": "host", "id": first["host_id"], "name": "nas-01"}),
        "10.20.0.12": (["nas-01", "nas-02"], None),
        "10.20.0.20": ([], {"kind": "reservation", "id": reserved["id"], "name": "for the new NAS"}),
        "10.20.0.60": ([], None),
    }
    assert scan["findings"][0]["devices"] == [{"kind": "host", "id": second["host_id"], "name": "nas-02"}]
    assert [f["hint"] for f in scan["findings"]] == [None, None, None, "virtual_machine"]


def test_the_order_of_the_list(api):
    """By site, then by subnet as a number."""
    made = {}
    for name in ("site-b", "site-a"):
        place = api.site(name)
        for subnet in ("10.20.10.0/24", "10.20.9.0/24", "10.20.0.0/24"):
            made[name, subnet] = api.network(place["id"], subnet)["id"]
            assert send(api.c, place, subnet=subnet, excluded=[], answers=[]).status_code == 204
    r = api.c.get("/api/scans")
    assert r.status_code == 200, r.text
    assert [s["network_id"] for s in r.json()] == [
        made[name, subnet] for name in ("site-a", "site-b") for subnet in ("10.20.0.0/24", "10.20.9.0/24", "10.20.10.0/24")
    ]
    assert r.json()[0] == scan_of(api.c, {"id": made["site-a", "10.20.0.0/24"]})


def test_the_ignored_devices_are_listed(api, site, look):  # noqa: F811
    then = datetime(2026, 12, 1, 8, 30, tzinfo=timezone.utc)
    network_id = UUID(site["network"]["id"])
    elsewhere = UUID(api.network(site["id"], "10.20.1.0/24")["id"])
    phone = m.NetworkScanIgnore(network_id=network_id, mac=hw(0x57), note="Guest phone", vendor="Example Devices, Inc.",
                                last_ip="10.20.0.143", last_seen_at=then, created_at=then)
    known = str(phone.id)
    add(phone, m.NetworkScanIgnore(network_id=network_id, ip="10.20.0.9"), m.NetworkScanIgnore(network_id=elsewhere, ip="10.20.1.9"))
    scan = look()
    assert [i["mac"] or i["ip"] for i in scan["ignored"]] == [hw(0x57), "10.20.0.9"]
    first = scan["ignored"][0]
    assert datetime.fromisoformat(first.pop("last_seen_at")) == then
    assert first == {"id": known, "mac": hw(0x57), "ip": None, "note": "Guest phone",
                     "vendor": "Example Devices, Inc.", "last_ip": "10.20.0.143"}


# ------------------------------------------------------------ what is recorded

# Each address of a row says whose it is in a field of its own.
_ID = {"host": "host_id", "appliance": "appliance_id", "vip": "vip_id", "reservation": "reservation_id", "member": "member_id"}


@pytest.fixture
def demo_api(api):
    r = api.c.post("/api/import", json=json.loads(DEMO.read_text()))
    assert r.status_code == 200, r.text
    return api


def _inventories(api, networks=None, answered=None):
    owner = _me(api.c)
    ctx = RequestContext(user_id=owner, username="alice", tenant_id=None, role=None)
    with Session(engine) as s:
        found = networks or s.exec(select(m.Network).where(m.Network.user_id == owner, m.Network.kind == "site")).all()
        return load_inventories(s, ctx, found, answered or {})


def test_the_inventory_says_what_the_addresses_say(demo_api):
    """Whoever `GET …/addresses` gives an address to has it here too: on the
    demo, and on registered networks around each of its public addresses."""
    sites = {s["name"]: s["id"] for s in demo_api.c.get("/api/sites").json()}
    for place, subnet, gateway in (
        ("Home lab", "198.51.100.24/29", None), ("Colo FRA", "203.0.113.0/29", "203.0.113.1"),
        ("Cloud EU", "203.0.113.48/28", None), ("Cloud EU", "203.0.113.64/28", "203.0.113.72"),
        ("Home lab", "192.0.2.64/28", None), ("Office", "192.0.2.32/28", None), ("Field kit", "192.0.2.144/28", None),
        ("Office", "192.0.2.64/28", None), ("Office", "203.0.113.128/28", None), ("Home lab", "203.0.113.128/28", None),
    ):
        demo_api.network(sites[place], subnet, gateway=gateway)
    with Session(engine) as s:  # a mesh from before meshes had a network of their own
        lan = s.exec(select(m.Network).where(m.Network.subnet == "10.10.10.0/24")).one()
        mesh = m.Overlay(name="old", provider="wireguard", topology="mesh", network_id=lan.id, user_id=lan.user_id)
        s.add(mesh)
        s.flush()
        s.add(m.OverlayMember(name="phone-08", kind="user_device", overlay_ip="10.10.10.222", overlay_id=mesh.id, user_id=lan.user_id))
        s.commit()

    inventories, kinds = _inventories(demo_api), set()
    assert len(inventories) > 20
    for network_id, inventory in inventories.items():
        rows = demo_api.c.get(f"/api/networks/{network_id}/addresses").json()  # noqa: F811
        recorded = {
            r["ip"]: (r["kind"], r.get(_ID.get(r["kind"])), r["label"] if r["kind"] == "reservation" else r["hostname"])
            for r in rows if r["kind"] != "reserved"
        }
        owners = {str(ip): (o.kind, o.id and str(o.id), o.name) for ip, o in inventory.owners.items()}
        assert owners == recorded, network_id
        assert {str(inventory.gateway)} - {"None"} == {r["ip"] for r in rows if r["gateway"]}
        kinds |= {(r["kind"], r["public_address_id"] is not None, r["mac"] is not None) for r in rows}
        for ip, owner in inventory.owners.items():
            assert owner.kind not in ("host", "appliance") or owner.id in inventory.devices, ip
        # The MAC of the address itself.
        macs = {r["ip"]: r["mac"] for r in rows if r["kind"] == "host" and not r["public_address_id"]}
        assert macs == {str(ip): d.addrs[ip].mac for d in inventory.devices.values() for ip in d.addrs if str(ip) in macs}
    assert {k for k, public, _ in kinds if public} == {"host", "appliance", "vip", "reservation", "gateway"}
    assert {k for k, public, _ in kinds if not public} == {"host", "appliance", "vip", "reservation", "gateway", "member", "reserved"}


def test_many_networks_are_loaded_like_one(demo_api):
    with Session(engine) as s:
        answered = {n: {"02:00:5E:10:00:01", hw(1)} for n in s.exec(select(m.Network.id)).all()}
        together = _inventories(demo_api, answered=answered)
        for network_id, inventory in together.items():
            assert _inventories(demo_api, [s.get(m.Network, network_id)], answered) == {network_id: inventory}


def test_a_network_only_has_the_devices_that_matter_there(api, site):  # noqa: F811
    """Those on it, and whoever has a MAC that answered there: with hundreds of
    networks, every device on each would be a second of work."""
    api.interface(nic(api, site, "nas-01", 10, 10)["host_id"], "eth1", mac=hw(11))
    pc = nic(api, site, "pc-01", mac=9, addressing="dhcp")["host_id"]
    api.interface(api.host("web-01")["id"], "eth0", mac=hw(0x20))
    for name in ("vm-01", "vm-02"):
        api.interface(api.host(name)["id"], "eth0", mac=hw(0x57))
    appliance(api, site, "sw-core", management_mac=hw(2))
    here, other = UUID(site["network"]["id"]), UUID(api.network(site["id"], "10.20.1.0/24")["id"])

    def names(inventory) -> set[str]:
        return {d.party.name for d in inventory.devices.values()}

    found = _inventories(api, answered={here: {hw(0x57)}, other: {hw(2), hw(11), hw(0x99)}})
    assert names(found[here]) == {"nas-01", "pc-01", "vm-01", "vm-02"} and found[here].devices[UUID(pc)].dhcp
    assert names(found[other]) == {"sw-core", "nas-01"}
    [nas] = [d for d in found[other].devices.values() if d.party.name == "nas-01"]
    assert (nas.macs, nas.addrs) == ({hw(10), hw(11)}, {})


def test_a_device_on_dhcp_is_a_match_wherever_it_is(api, site, look, pool):  # noqa: F811
    nic(api, site, "pc-01", mac=9, addressing="dhcp")
    assert (scan := look(at(143, 9), at(57, 9)))["matched"] == 2 and scan["findings"] == []


def test_an_appliance_here_on_an_address_not_recorded(api, site, look, pool):  # noqa: F811
    appliance(api, site, "sw-core", kind="switch", management_mac=hw(9), management_network_id=site["network"]["id"])
    assert told(look(at(143, 9))) == []
    assert told(look(at(57, 9))) == [("address_not_recorded", "10.20.0.57")]


def test_a_mac_is_the_devices_whatever_its_interface(api, site, look):  # noqa: F811
    """Recorded on another network, or on none: it is still that device."""
    host = nic(api, site, "nas-01", 10)["host_id"]
    api.interface(host, "eth1", mac=hw(11))
    assert told(look(at(10, 11))) == []
    # Which of the two moved there isn't known: .10 may still be right.
    [finding] = look(at(57, 11))["findings"]
    assert (finding["kind"], finding["recorded"], finding["fix"]) == ("address_changed", ["10.20.0.10"], None)


def test_a_physical_port_is_a_match(api, site, look, rows):  # noqa: F811
    """There is nowhere to record a MAC: on no port, or on a front panel's."""
    router = appliance(api, site, "gw-01", port_count=2)
    on = {"network_id": site["network"]["id"]}
    r = api.c.put(f"/api/appliances/{router['id']}", json={"addresses": [
        {**on, "ip": "10.20.0.1", "port_id": router["ports"][0]["id"]}, {**on, "ip": "10.20.0.2"},
    ]})
    assert r.status_code == 200, r.text
    scan = look(at(1, 1), at(2, 2))
    assert (scan["findings"], scan["matched"]) == ([], 2)
    # A port may still have one from when the router was virtual.
    with Session(engine) as s:
        s.exec(update(m.AppliancePort).where(m.AppliancePort.id == UUID(router["ports"][0]["id"])).values(mac=hw(3)))
        s.commit()
    assert told(look(at(1, 1), at(2, 2))) == [("different_device", "10.20.0.1")]
    assert told(look(at(1, 3), at(2, 3))) == []


def test_an_address_that_routers_hold(api, site, look):  # noqa: F811
    """#664: a VIP answers with the MAC of whoever holds it, a router of its own
    record included. Which one is active isn't recorded, so it is no difference."""
    network = site["network"]
    r = api.c.put(f"/api/networks/{network['id']}", json={"gateway": "10.20.0.1"})
    assert r.status_code == 200, r.text
    routers = [
        appliance(api, site, f"fw-{n}", management_mac=hw(ip), **managed(site, ip)) for n, ip in (("a", 2), ("b", 3))
    ]
    held = [
        api._post("/api/vips", {"hostname": f"gw-{ip}", "network_id": network["id"], "ip": f"10.20.0.{ip}", "mac": hw(0x11),
                                "appliance_ids": [a["id"] for a in routers]})
        for ip in (1, 50)  # the gateway's address, and one that isn't
    ]
    assert all(len(v["appliance_ids"]) == 2 for v in held)
    both = [{"mac": hw(2)}, {"mac": hw(3)}]
    for answers in (
        [at(1, 2), at(50, 3)], [at(1, 0x11), at(50, 0x11)], [seen("10.20.0.1", macs=both), seen("10.20.0.50", macs=both)],
    ):
        scan = look(at(2, 2), at(3, 3), *answers)
        assert (scan["findings"], scan["matched"], scan["silent"]) == ([], 4, 0)


# ------------------------------------------------------------- the one to change


def _fix(kind, record, appliance_id=None) -> dict:
    return {
        "kind": kind, "id": record["id"], "appliance_id": appliance_id,
        "addressing": record["addressing"] if kind == "interface" else None,
    }


def test_fix_names_the_record_with_no_mac(api, site, look):  # noqa: F811
    server = nic(api, site, "nas-01", 10)
    api.interface(server["host_id"], "eth1", network_id=site["network"]["id"], ip="10.20.0.11", mac=hw(11))
    switch = appliance(api, site, "sw-core", kind="switch", **managed(site, 2))
    router = appliance(api, site, "fw-a", virtual=True)
    port = api._post(f"/api/appliances/{router['id']}/ports", {"number": 1})
    r = api.c.put(f"/api/appliances/{router['id']}", json={
        "addresses": [{"network_id": site["network"]["id"], "ip": "10.20.0.1", "port_id": port["id"]}],
    })
    assert r.status_code == 200, r.text
    scan = look(at(1, 1), at(2, 2), at(10, 10))
    assert {f["kind"] for f in scan["findings"]} == {"mac_missing"}
    assert {f["ip"]: f["fix"] for f in scan["findings"]} == {
        "10.20.0.1": _fix("port", port, router["id"]),
        "10.20.0.2": _fix("appliance", switch),
        "10.20.0.10": _fix("interface", server),
    }
    # Written there, it is no difference any more.
    for path, body in (
        (f"/api/appliances/{router['id']}/ports/{port['id']}", {"mac": hw(1)}),
        (f"/api/appliances/{switch['id']}", {"management_mac": hw(2)}), (f"/api/interfaces/{server['id']}", {"mac": hw(10)}),
    ):
        r = api.c.put(path, json=body)
        assert r.status_code == 200, r.text
    assert scan_of(api.c, site["network"])["findings"] == []


@pytest.mark.parametrize("found, in_pool", [(73, False), (143, True)])
def test_fix_names_the_record_with_the_old_address(api, site, look, pool, found, in_pool):  # noqa: F811
    server = nic(api, site, "nas-01", 10, 10)
    switch = appliance(api, site, "sw-core", kind="switch", management_mac=hw(2), **managed(site, 2))
    scan = look(at(found, 10), at(found + 1, 2))
    assert [(f["kind"], f["recorded"], f["pool"]) for f in scan["findings"]] == [
        ("address_changed", [ip], "inside" if in_pool else "outside") for ip in ("10.20.0.10", "10.20.0.2")
    ]
    assert [f["recorded_in_pool"] for f in scan["findings"]] == [False, False]
    # An appliance's address can't say that it is a lease.
    assert [f["fix"] for f in scan["findings"]] == [_fix("interface", server), None if in_pool else _fix("appliance", switch)]

    dynamic = {"addressing": "dhcp", "ip": None}  # what a lease is corrected to
    r = api.c.put(f"/api/interfaces/{server['id']}", json=dynamic if in_pool else {"ip": f"10.20.0.{found}"})
    assert r.status_code == 200, r.text
    r = api.c.put(f"/api/appliances/{switch['id']}", json={"management_ip": None if in_pool else f"10.20.0.{found + 1}"})
    assert r.status_code == 200, r.text
    assert scan_of(api.c, site["network"])["findings"] == []


def test_fix_says_what_the_address_is_recorded_as(api, site, look, pool):  # noqa: F811
    """A reservation that answers elsewhere in the pool isn't a lease because of
    that: the page starts from what is recorded."""
    reserved = nic(api, site, "printer-02", 141, 0x41, addressing="reserved")
    static = nic(api, site, "nas-01", 142, 0x42)
    findings = look(at(151, 0x41), at(152, 0x42))["findings"]
    assert [f["fix"] for f in findings] == [_fix("interface", reserved), _fix("interface", static)]
    assert [f["fix"]["addressing"] for f in findings] == ["reserved", "static"]
    assert [f["recorded_in_pool"] for f in findings] == [True, True]
    r = api.c.put(f"/api/interfaces/{reserved['id']}", json={"addressing": "reserved", "ip": "10.20.0.151"})
    assert r.status_code == 200, r.text
    assert told(scan_of(api.c, site["network"])) == [("address_changed", "10.20.0.152")]


def test_fix_with_no_pool_recorded(api, site, look):  # noqa: F811
    switch = appliance(api, site, "sw-core", kind="switch", management_mac=hw(2), **managed(site, 2))
    [finding] = look(at(73, 2))["findings"]
    assert (finding["pool"], finding["fix"]) == ("unknown", _fix("appliance", switch))


def test_fix_is_nobody_when_there_is_not_exactly_one(api, site, look):  # noqa: F811
    server = nic(api, site, "nas-01", 10, 10)
    api.interface(server["host_id"], "eth1", network_id=site["network"]["id"], ip="10.20.0.11", mac=hw(11))
    router = appliance(api, site, "fw-a", virtual=True)
    port = api._post(f"/api/appliances/{router['id']}/ports", {"number": 1, "mac": hw(1)})
    r = api.c.put(f"/api/appliances/{router['id']}", json={
        "addresses": [{"network_id": site["network"]["id"], "ip": "10.20.0.1", "port_id": port["id"]}],
    })
    assert r.status_code == 200, r.text
    scan = look(at(57, 10), at(58, 1), at(59, 0x59))
    assert [(f["kind"], f["recorded"], f["fix"]) for f in scan["findings"]] == [
        ("address_changed", ["10.20.0.10", "10.20.0.11"], None),  # two
        ("address_changed", ["10.20.0.1"], None),  # one of an appliance's further ones
        ("not_recorded", [], None),
    ]


def test_fix_is_the_record_of_the_mac_that_answered(api, site, look):  # noqa: F811
    """The device's only address, with another MAC or with none: writing the new
    address there could make a right record wrong."""
    laptop = nic(api, site, "laptop-01", 10, 10)
    api.interface(laptop["host_id"], "wlan0", mac=hw(11))
    router = appliance(api, site, "fw-a", virtual=True, management_mac=hw(2), **managed(site, 2))
    api._post(f"/api/appliances/{router['id']}/ports", {"number": 1, "mac": hw(3)})
    bonded = nic(api, site, "nas-01", 20)
    api.interface(bonded["host_id"], "eth1", mac=hw(20))

    def fixes(*answers) -> list[tuple]:
        findings = look(*answers)["findings"]
        assert {f["kind"] for f in findings} == {"address_changed"}
        return [(f["recorded"], f["fix"]) for f in findings]

    assert fixes(at(57, 11), at(58, 3), at(59, 20)) == [
        (["10.20.0.10"], None), (["10.20.0.2"], None), (["10.20.0.20"], None),
    ]
    assert fixes(at(57, 10), at(58, 2)) == [
        (["10.20.0.10"], _fix("interface", laptop)), (["10.20.0.2"], _fix("appliance", router)),
    ]


def test_fix_is_nobody_when_the_mac_answered_for_somebody_else_too(api, site, look):  # noqa: F811
    """A router doing proxy ARP, or machines behind one MAC: whose it is isn't
    known, and one press would record it on a host it isn't of."""
    for n in range(10, 22):
        nic(api, site, f"vm-{n}", n)
    switch = appliance(api, site, "sw-core", kind="switch", **managed(site, 2))

    def fixes(*answers) -> dict:
        findings = look(*answers)["findings"]
        assert {f["kind"] for f in findings} == {"mac_missing"}
        return {f["ip"]: f["fix"] for f in findings}

    assert fixes(*(at(n, 1) for n in range(10, 22)), at(2, 2)) == {
        **{f"10.20.0.{n}": None for n in range(10, 22)}, "10.20.0.2": _fix("appliance", switch),
    }
    # Kept for somebody, or the gateway's: not that host's either.
    api._post("/api/reservations", {"network_id": site["network"]["id"], "ip": "10.20.0.30", "note": "for the new NAS"})
    assert api.c.put(f"/api/networks/{site['network']['id']}", json={"gateway": "10.20.0.1"}).status_code == 200
    assert fixes(at(1, 1), at(10, 1)) == {"10.20.0.10": None}
    assert [f["fix"] for f in look(at(30, 1), at(10, 1))["findings"]] == [None, None]
    # Next to another MAC it still answered there.
    assert [f["fix"] for f in look(at(10, 1), seen("10.20.0.11", macs=[{"mac": hw(1)}, {"mac": hw(9)}]))["findings"]] == [None, None]


def test_fix_when_the_mac_answered_at_other_addresses_of_the_host(api, site, look):  # noqa: F811
    server = nic(api, site, "nas-01", 10)
    second = api.interface(server["host_id"], "eth1", network_id=site["network"]["id"], ip="10.20.0.11")
    assert [f["fix"] for f in look(at(10, 10), at(11, 10))["findings"]] == [_fix("interface", server), _fix("interface", second)]
    # A VIP answers with the MAC of the host that holds it, and one nobody has is no other device's.
    api._post("/api/vips", {"hostname": "vip-web", "network_id": site["network"]["id"], "ip": "10.20.0.5"})
    findings = look(at(5, 10), at(10, 10), at(57, 10))["findings"]
    assert [(f["kind"], f["fix"]) for f in findings] == [("mac_missing", _fix("interface", server)), ("not_recorded", None)]


def test_fix_is_not_a_public_address(api, site):  # noqa: F811
    network = api.network(site["id"], "198.51.100.0/28")
    host = api.host("web-01")
    iface = api.interface(host["id"], "eth0", mac=hw(9))
    api._post("/api/public-addresses", {"site_id": site["id"], "address": "198.51.100.5", "interface_id": iface["id"]})
    r = send(api.c, site, subnet="198.51.100.0/28", excluded=[], answers=[seen("198.51.100.9", hw(9))])
    assert r.status_code == 204, r.text
    [finding] = scan_of(api.c, network)["findings"]
    assert (finding["kind"], finding["recorded"], finding["fix"]) == ("address_changed", ["198.51.100.5"], None)


# ----------------------------------------------------- after the scan was made


def test_the_subnet_changed_after_the_scan(api, site, look):  # noqa: F811
    look(at(57, 0x57), at(200, 9))
    path = f"/api/networks/{site['network']['id']}"

    def after(subnet) -> tuple:
        r = api.c.put(path, json={"subnet": subnet})
        assert r.status_code == 200, r.text
        scan = scan_of(api.c, site["network"])
        assert scan["subnet"] == subnet and api.c.get("/api/scans").json() == [scan]
        return scan["answered"], told(scan)

    assert after("10.20.0.0/25") == (1, [("not_recorded", "10.20.0.57")])
    assert after("10.20.0.192/26") == (1, [("not_recorded", "10.20.0.200")])
    # Too large to have been scanned.
    for subnet in ("10.0.0.0/8", "10.20.0.0/19"):
        assert after(subnet) == (0, [])
    assert after("10.20.0.57/32") == (1, [("not_recorded", "10.20.0.57")])


@pytest.mark.parametrize("method", ["arp", "ping"])
def test_a_network_renumbered_after_the_scan_has_none(api, site, look, rows, method):  # noqa: F811
    """What answered was on another subnet: it says nothing of this one, and
    not that nobody is there."""
    path = f"/api/networks/{site['network']['id']}"
    answers = [at(57, 0x57), at(200, 9)] if method == "arp" else [{"ip": "10.20.0.57"}, {"ip": "10.20.0.200", "port": 443}]
    look(*answers, method=method)

    def renumber(subnet) -> None:
        r = api.c.put(path, json={"subnet": subnet})
        assert r.status_code == 200, r.text

    for subnet in ("10.21.0.0/24", "10.20.0.0/29"):
        renumber(subnet)
        assert api.c.get("/api/scans").json() == []
        for r in (api.c.get(f"{path}/scan"), api.c.delete(f"{path}/scan")):
            assert (r.status_code, code(r)) == (404, "scan_not_found")
    # Nor does it say where an ignored device is.
    renumber("10.21.0.0/24")
    ignored = api.c.post(f"{path}/scan-ignores", json={"mac": hw(0x57)}).json()
    assert (ignored["last_ip"], ignored["last_seen_at"]) == (None, None)
    # The next report is of the new one, and with no answers it says so.
    kinds = [] if method == "arp" else ["nothing_answered"]
    scan = look(subnet="10.21.0.0/24", method=method)
    assert (scan["answered"], [f["kind"] for f in scan["findings"]]) == (0, kinds)
    assert api.c.get("/api/scans").json() == [scan] and rows(m.NetworkScanAnswer) == []
    # That one had no answers at all, so another subnet changes nothing.
    renumber("10.22.0.0/24")
    assert [f["kind"] for f in scan_of(api.c, site["network"])["findings"]] == kinds


def test_what_was_not_asked_is_not_silent(api, site, look):  # noqa: F811
    nic(api, site, "nas-01", 10, 10)
    nic(api, site, "nas-02", 130, 11)
    assert look()["silent"] == 2
    assert look(excluded=["10.20.0.128/25", "10.0.0.0/30"])["silent"] == 1
    assert look(excluded=["10.0.0.0/8"], method="ping")["findings"] == []


def test_a_record_made_while_it_is_read(api, site, look):  # noqa: F811
    """It is in all of the comparison or in none of it."""
    look(at(57, 0x57))
    network_id, writers = UUID(site["network"]["id"]), []

    def register():
        with Session(engine) as s:
            network = s.get(m.Network, network_id)
            router = m.NetworkAppliance(name="gw-01", kind="router", site_id=network.site_id, user_id=network.user_id)
            s.add(router)
            s.flush()
            s.add(m.ApplianceAddress(network_id=network_id, ip="10.20.0.57", appliance_id=router.id))
            s.commit()

    def hook(_conn, _cursor, statement, *_):
        if "FROM appliance_port" in statement and not writers:  # the appliances are read by now
            writers.append(threading.Thread(target=register))
            writers[0].start()
            writers[0].join(0.5)

    event.listen(engine, "before_cursor_execute", hook)
    try:
        scan = scan_of(api.c, site["network"])
    finally:
        event.remove(engine, "before_cursor_execute", hook)
        for writer in writers:
            writer.join()
    assert writers and told(scan) == [("not_recorded", "10.20.0.57")]
    assert told(scan_of(api.c, site["network"])) == []


def test_the_comparison_keeps_no_write_waiting(api, site, look, monkeypatch):  # noqa: F811
    look(at(57, 0x57))
    waits = []

    def compare(*args):
        with engine.connect() as c:
            c.exec_driver_sql("PRAGMA busy_timeout = 100")
            try:
                c.execute(update(m.Network).values(description="written meanwhile"))
                c.commit()
            except OperationalError as exc:
                waits.append(str(exc))
            finally:
                c.invalidate()  # the pragma is this connection's
        return real(*args)

    real = _scan.compare
    monkeypatch.setattr(_scan, "compare", compare)
    for path in ("/api/scans", f"/api/networks/{site['network']['id']}/scan"):
        assert api.c.get(path).status_code == 200
    assert waits == []


def test_an_old_scan_is_not_shown(api, site, look):  # noqa: F811
    look(at(57, 0x57))
    path, network_id = f"/api/networks/{site['network']['id']}/scan", site["network"]["id"]
    day = 86_400
    for days, interval, shown in (
        (29, None, True), (31, None, False), (29, 3600, True), (31, 3600, False), (41, 14 * day, True), (43, 14 * day, False),
    ):
        scanned_ago(network_id, interval, days=days)
        r = api.c.get(path)
        assert (r.status_code, len(api.c.get("/api/scans").json())) == ((200, 1) if shown else (404, 0)), (days, interval)
        assert shown or code(r) == "scan_not_found"
        if not shown:
            assert api.c.delete(path).status_code == 404


def test_stale_at(api, site, look, rows):  # noqa: F811
    for interval, hours in ((None, 24), (3600, 24), (43_200, 24), (86_400, 48)):
        scan = look(interval_seconds=interval)
        [stored] = rows(m.NetworkScan)
        assert datetime.fromisoformat(scan["stale_at"]) - stored.scanned_at == timedelta(hours=hours)


def test_delete_a_scan(api, site, look, rows):  # noqa: F811
    path, network_id = f"/api/networks/{site['network']['id']}", site["network"]["id"]
    other = api.network(site["id"], "10.20.1.0/24")
    assert send(api.c, site, subnet="10.20.1.0/24", excluded=[], answers=[]).status_code == 204
    add(m.NetworkScanIgnore(network_id=UUID(network_id), mac=hw(9)))
    assert api.c.put(path, json={"scan_ignores_pool": True}).status_code == 200
    look(at(57, 0x57))

    r = api.c.delete(f"{path}/scan")
    assert (r.status_code, r.json()) == (200, {"message": "Scan deleted"}), r.text
    for r in (api.c.get(f"{path}/scan"), api.c.delete(f"{path}/scan")):
        assert (r.status_code, code(r)) == (404, "scan_not_found")
    assert [s["network_id"] for s in api.c.get("/api/scans").json()] == [other["id"]]
    assert rows(m.NetworkScanAnswer) == [] and len(rows(m.NetworkScanIgnore)) == 1
    assert api.c.get(path).json()["scan_ignores_pool"] is True
    # The next report brings it back.
    assert (told(scan := look(at(57, 0x57))), len(scan["ignored"])) == ([("not_recorded", "10.20.0.57")], 1)


def test_a_network_with_no_scan(api, site):  # noqa: F811
    assert api.c.get("/api/scans").json() == []
    for network_id, expected in (
        (site["network"]["id"], "scan_not_found"), ("00000000-0000-0000-0000-000000000000", "network_not_found"),
    ):
        for r in (api.c.get(f"/api/networks/{network_id}/scan"), api.c.delete(f"/api/networks/{network_id}/scan")):
            assert (r.status_code, code(r)) == (404, expected)


def test_the_queries_do_not_grow(demo_api):
    """One scanned network and ten: the same number of statements."""
    networks = [n for n in demo_api.c.get("/api/networks").json() if n["kind"] == "site"]

    def scan(network):
        r = send(demo_api.c, {"id": network["site_id"]}, subnet=network["subnet"], excluded=[],
                 answers=[seen(str(a), hw(i)) for i, a in enumerate(islice(ip_network(network["subnet"]).hosts(), 5))])
        assert r.status_code == 204, r.text

    def count() -> int:
        statements = []
        hook = lambda *a: statements.append(a[2])  # noqa: E731
        event.listen(engine, "before_cursor_execute", hook)
        try:
            assert demo_api.c.get("/api/scans").status_code == 200
        finally:
            event.remove(engine, "before_cursor_execute", hook)
        return len(statements)

    alone = [n for n in networks if [x["subnet"] for x in networks if x["site_id"] == n["site_id"]].count(n["subnet"]) == 1]
    scan(alone[0])
    one = count()
    for network in alone[1:10]:
        scan(network)
    assert len(demo_api.c.get("/api/scans").json()) == 10
    assert count() == one


# ------------------------------------------------------------- who may see it


def test_scope(user_client, make_client, workspace):  # noqa: F811
    tenant, site = workspace  # noqa: F811
    named, path = {"X-Tenant-ID": tenant}, f"/api/networks/{site['network']['id']}/scan"
    assert send(user_client, site, headers=named).status_code == 204
    bob, carol = _member(make_client, "bob"), _member(make_client, "carol")
    join(user_client, bob, tenant, "bob", "viewer")

    assert told(scan_of(bob, site["network"], named)) == [("not_recorded", "10.20.0.57")]
    assert len(bob.get("/api/scans", headers=named).json()) == 1
    r = bob.delete(path, headers=named)
    assert (r.status_code, code(r)) == (403, "read_only_role")
    # Bob has no Personal: he joined before choosing one (#735).
    assert (bob.get("/api/scans").status_code, bob.get(path).status_code) == (409, 409)
    for c in (carol, user_client):  # in their own Personal
        assert c.get("/api/scans").json() == []
        for r in (c.get(path), c.delete(path)):
            assert (r.status_code, code(r)) == (404, "network_not_found")
    assert carol.get(path, headers=named).status_code == 403
    assert user_client.delete(path, headers=named).status_code == 200


def test_the_devices_of_another_scope_are_not_compared(user_client, api, make_client, workspace):  # noqa: F811
    """The same MAC recorded in the caller's Personal is no device here."""
    tenant, site = workspace  # noqa: F811
    api.interface(api.host("nas-01")["id"], "eth0", mac=hw(0x57))
    named = {"X-Tenant-ID": tenant}
    assert send(user_client, site, headers=named).status_code == 204
    [finding] = scan_of(user_client, site["network"], named)["findings"]
    assert (finding["kind"], finding["devices"]) == ("not_recorded", [])


@pytest.fixture
def limited(api, make_client):
    """A caller with a token of these limits."""
    def caller(limits, scope="read"):
        made = api.c.post("/api/users/me/api-tokens", json={"name": "t", "scope": scope, "limits": limits.stored()})
        assert made.status_code == 201, made.text
        c = make_client()
        c.headers.update(_bearer(made.json()["token"]))
        return c

    return caller


NEEDS = t.ROUTES["/api/scans"].needs
NAMES = {"hosts.hostname", "appliances.name", "reservations.note", "lines.description"}


def _limits(show, alias=()) -> t.Limits:
    return t.Limits(frozenset(p.partition(".")[0] for p in (*show, *alias)), frozenset(show), frozenset(alias))


def test_a_limited_token(api, site, look, limited):  # noqa: F811
    first, second = (nic(api, site, f"nas-0{n}", 9 + n, 9 + n) for n in (1, 2))
    api._post("/api/reservations", {"network_id": site["network"]["id"], "ip": "10.20.0.20", "note": "for the new NAS"})
    add(m.NetworkScanIgnore(network_id=UUID(site["network"]["id"]), mac=hw(9), note="Guest phone"))
    full = look(seen("10.20.0.57", macs=[{"mac": hw(10)}, {"mac": hw(11)}]), at(10, 11), at(20, 0x57, name="nas-03.lan"))
    paths = "/api/scans", f"/api/networks/{site['network']['id']}/scan"
    assert t.ROUTES[paths[0]].needs == t.ROUTES["/api/networks/{network_id}/scan"].needs

    c = limited(_limits(["scans.findings"]))
    for path in paths:
        r = c.get(path)
        assert (r.status_code, code(r)) == (403, "limited_token_needs"), r.text
        assert "interfaces.mac" in r.json()["params"]["needs"]

    def both(show, alias=()) -> dict:
        c = limited(_limits(show, alias))
        r = c.get(paths[1])
        assert r.status_code == 200 and c.get(paths[0]).json() == [r.json()], r.text
        return r.json()

    # With what it needs and nothing more: all but the names.
    scan = both(NEEDS)
    assert "_withheld" not in scan and scan["ignored"] == full["ignored"]
    assert [f["kind"] for f in scan["findings"]] == [f["kind"] for f in full["findings"]]
    parties = [p for f in scan["findings"] for p in (*f["devices"], f["owner"]) if p]
    assert len(parties) == 5 and all(p["name"] is None and p["_withheld"] == ["name"] for p in parties)
    # What a device says it is called is usually its recorded name.
    assert all(f["name"] is None and f["_withheld"] == ["name"] for f in scan["findings"])

    aliased = both(NEEDS, ["hosts.hostname"])
    ids = sorted((first["host_id"], second["host_id"]))  # in an order that tells nothing
    assert aliased["findings"][2]["devices"] == [
        {"kind": "host", "id": i, "name": t.alias_of("hosts.hostname", i)} for i in ids
    ]
    both_names = {"hosts.hostname", "appliances.name"}
    for shown in ({"hosts.hostname"}, {"appliances.name"}, set()):
        for hidden in ((), both_names - shown):
            findings = both({*NEEDS, *shown}, hidden)["findings"]
            assert all(f["name"] is None and "name" in f["_withheld"] for f in findings), (shown, hidden)
    seen_names = [f["name"] for f in both({*NEEDS, *both_names})["findings"]]
    assert seen_names == [f["name"] for f in full["findings"]] == [None, "nas-03.lan", None]
    assert both({*NEEDS, *NAMES}) == full


@pytest.mark.parametrize("prop", sorted(set(NEEDS)))
def test_a_scan_is_refused_whole_without_one_of_what_it_needs(api, site, look, limited, prop):  # noqa: F811
    look()
    r = limited(_limits(set(NEEDS) - {prop})).get(f"/api/networks/{site['network']['id']}/scan")
    assert (r.status_code, code(r), r.json()["params"]["needs"]) == (403, "limited_token_needs", prop)


def test_deleting_a_scan_with_a_limited_token(api, site, look, limited):  # noqa: F811
    look()
    path = f"/api/networks/{site['network']['id']}/scan"
    reports = t.Limits(frozenset({"scans"}), write=frozenset({"scans.report"}))
    r = limited(reports, "read-write").delete(path)
    assert (r.status_code, code(r)) == (403, "limited_token_write"), r.text
    r = limited(t.Limits(frozenset({"scans"}), write=frozenset({"scans.ignored"})), "read-write").delete(path)
    assert r.status_code == 200, r.text


def test_which_purposes_read_the_scans(api, site, look, limited):  # noqa: F811
    look()
    reads = {
        key for key, limits in t.PURPOSES.items()
        if limits and limited(limits, "read-write").get("/api/scans").status_code == 200
    }
    assert reads == {"monitoring"}

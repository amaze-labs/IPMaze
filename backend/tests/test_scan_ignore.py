"""What a person chose not to be told about a network (#595): one device, or
whatever nobody recorded in its DHCP pool; and both in an export."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

import pytest

import models as m
import token_limits as t
from db_lock import lock_row
from tests.conftest import join
from tests.test_scan_findings import (  # noqa: F401
    NAMES, NEEDS, _limits, at, hw, limited, look, nic, pool, scan_of, scanned_ago, told,
)
from tests.test_scan_report import (  # noqa: F401
    SUBNET, _member, _while_another_writes, code, rows, seen, send, site, workspace,
)


def path_of(site) -> str:  # noqa: F811
    return f"/api/networks/{site['network']['id']}"


@pytest.fixture
def ignore(api, site):  # noqa: F811
    def post(**body) -> dict:
        r = api.c.post(f"{path_of(site)}/scan-ignores", json=body)
        assert r.status_code == 201, r.text
        return r.json()

    return post


@pytest.fixture
def switch(api, site):  # noqa: F811
    def put(on: bool) -> None:
        r = api.c.put(path_of(site), json={"scan_ignores_pool": on})
        assert r.status_code == 200, r.text

    return put


# ------------------------------------------------------------- one device


def test_ignored_by_mac_at_any_address(api, site, look, ignore):  # noqa: F811
    look(at(143, 0x57), at(58, 0x58))
    ignore(mac=hw(0x57))
    assert told(scan_of(api.c, site["network"])) == [("not_recorded", "10.20.0.58")]
    assert told(look(at(150, 0x57), at(58, 0x58))) == [("not_recorded", "10.20.0.58")]


def test_ignored_by_ip_behind_a_router(api, site, look, ignore):  # noqa: F811
    look({"ip": "10.20.0.57", "port": 443}, {"ip": "10.20.0.58"}, method="ping")
    ignore(ip="10.20.0.57")
    scan = scan_of(api.c, site["network"])
    assert (told(scan), scan["differences"]) == ([("not_recorded", "10.20.0.58")], 1)
    # Where a MAC is seen it says who is there: it may be another device.
    assert told(look(at(57, 0x57))) == [("not_recorded", "10.20.0.57")]


def test_ignored_on_one_network_only(api, site, look, ignore):  # noqa: F811
    other = api.network(site["id"], "10.20.1.0/24")
    ignore(mac=hw(0x57))
    assert told(look(at(57, 0x57))) == []
    look(seen("10.20.1.57", hw(0x57)), subnet="10.20.1.0/24")
    assert told(scan_of(api.c, other)) == [("not_recorded", "10.20.1.57")]


def test_several_macs_need_all(api, site, look, ignore):  # noqa: F811
    """A device recorded with two MACs that answers with both where it has no
    address: the one finding with several MACs that can be hidden."""
    host = nic(api, site, "nas-01", 10, 10)["host_id"]
    api.interface(host, "eth1", mac=hw(11))
    both = seen("10.20.0.57", macs=[{"mac": hw(10)}, {"mac": hw(11)}])
    assert told(look(both)) == [("address_changed", "10.20.0.57")]
    ignore(mac=hw(10))
    assert told(scan_of(api.c, site["network"])) == [("address_changed", "10.20.0.57")]
    ignore(mac=hw(11))
    assert told(scan_of(api.c, site["network"])) == []


def test_every_other_difference_can_be_ignored(api, site, look, ignore):  # noqa: F811
    nic(api, site, "nas-01", 10, 10)
    nic(api, site, "nas-02", 11)
    nic(api, site, "nas-03", 12, 12)
    api.interface(api.host("nas-04")["id"], "eth0", mac=hw(13))
    api._post("/api/reservations", {"network_id": site["network"]["id"], "ip": "10.20.0.20", "note": "for the new NAS"})
    scan = look(at(10, 10), at(11, 1), at(20, 2), at(30, 10), at(31, 12), at(32, 13), seen("10.20.0.33", "02:00:5E:00:53:01"))
    assert sorted(kind for kind, _ in told(scan)) == [
        "additional_address", "address_changed", "address_not_recorded", "mac_missing", "not_recorded_local_mac",
        "reserved_in_use",
    ]
    for finding in scan["findings"]:
        ignore(mac=finding["macs"][0]["mac"])
    left = scan_of(api.c, site["network"])
    assert (left["findings"], left["differences"], len(left["ignored"])) == ([], 0, 6)


def test_what_cannot_be_hidden(api, site, look, pool, ignore, switch):  # noqa: F811
    """Somebody is on an address that belongs to somebody else, or the scan
    says little about the network."""
    nic(api, site, "nas-01", 10, 10)
    scan = look(at(10, 0x57), seen("10.20.0.143", macs=[{"mac": hw(0x58)}, {"mac": hw(0x59)}]))
    listed = [("different_device", "10.20.0.10"), ("ip_conflict", "10.20.0.143")]
    assert told(scan) == listed
    for mac in (0x57, 0x58, 0x59):
        ignore(mac=hw(mac))
    switch(True)
    scan = scan_of(api.c, site["network"])
    assert (told(scan), scan["differences"], scan["pool_hidden"]) == (listed, 2, 0)

    ignore(mac=hw(1))
    assert told(look(*(at(140 + n, 1) for n in range(10)))) == [("one_mac_many_addresses", "10.20.0.140")]
    assert told(look(method="ping")) == [("nothing_answered", None)]


# ------------------------------------------------------------------- the pool


def test_the_pool_switch(api, site, look, pool, ignore, switch):  # noqa: F811
    nic(api, site, "nas-01", 10, 10)
    api._post("/api/reservations", {"network_id": site["network"]["id"], "ip": "10.20.0.120", "note": "for the new NAS"})
    scan = look(
        at(57, 0x57), at(110, 10), at(120, 0x20), at(143, 0x43), at(144, 0x44), seen("10.20.0.145", "02:00:5E:00:53:45"),
    )
    assert (len(scan["findings"]), scan["pool_hidden"]) == (6, 0)
    switch(True)
    scan = scan_of(api.c, site["network"])
    left = [("not_recorded", "10.20.0.57"), ("address_changed", "10.20.0.110"), ("reserved_in_use", "10.20.0.120")]
    assert (told(scan), scan["pool_hidden"], scan["differences"]) == (left, 3, 3)
    # One that is ignored is not listed for that, whatever the switch says.
    ignore(mac=hw(0x43))
    scan = scan_of(api.c, site["network"])
    assert (told(scan), scan["pool_hidden"]) == (left, 2)

    # With no pool recorded there is nothing to leave out.
    r = api.c.put(path_of(site), json={"dhcp_start": None, "dhcp_end": None})
    assert r.status_code == 200 and r.json()["scan_ignores_pool"] is True, r.text
    scan = scan_of(api.c, site["network"])
    assert (len(scan["findings"]), scan["pool_hidden"]) == (5, 0)


def test_differences_leaves_them_out(api, site, look, pool, ignore, switch):  # noqa: F811
    """What was found stays the same: only the list gets shorter."""
    nic(api, site, "nas-01", 10, 10)
    nic(api, site, "nas-02", 11, 11)
    before = look(at(10, 10), at(57, 0x57), at(58, 0x58), at(143, 0x43))
    assert before["differences"] == 3
    ignore(mac=hw(0x57))
    switch(True)
    after = scan_of(api.c, site["network"])
    assert (after["differences"], after["pool_hidden"], told(after)) == (1, 1, [("not_recorded", "10.20.0.58")])
    same = ("scanned_at", "stale_at", "answered", "matched", "leases", "silent")
    assert [after[k] for k in same] == [before[k] for k in same]
    assert api.c.get("/api/scans").json() == [after]


# ------------------------------------------------------------------ the routes


def test_list_again(api, site, look, ignore, rows):  # noqa: F811
    look(at(57, 0x57))
    phone = ignore(mac=hw(0x57), note="Guest phone")
    [listed] = scan_of(api.c, site["network"])["ignored"]
    assert listed == phone
    other = api.network(site["id"], "10.20.1.0/24")
    r = api.c.delete(f"/api/networks/{other['id']}/scan-ignores/{phone['id']}")
    assert (r.status_code, code(r)) == (404, "scan_ignore_not_found")

    path = f"{path_of(site)}/scan-ignores/{phone['id']}"
    r = api.c.delete(path)
    assert (r.status_code, r.json()) == (200, {"message": "Device listed again"}), r.text
    scan = scan_of(api.c, site["network"])
    assert (told(scan), scan["ignored"], rows(m.NetworkScanIgnore)) == ([("not_recorded", "10.20.0.57")], [], [])
    r = api.c.delete(path)
    assert (r.status_code, code(r)) == (404, "scan_ignore_not_found")


def test_what_the_scan_saw_of_it(api, site, look, ignore, rows):  # noqa: F811
    vendor = "Example Devices, Inc."
    maker = [{"mac": hw(0x57), "vendor": vendor}]
    look(seen("10.20.0.143", macs=maker), seen("10.20.0.60", macs=maker), at(58, 0x58))
    [scan] = rows(m.NetworkScan)
    phone = ignore(mac="00-00-5e-00-53-57", note="  Guest phone ")
    assert datetime.fromisoformat(phone.pop("last_seen_at")) == scan.scanned_at
    assert phone.pop("id")
    # On two addresses: the lowest.
    assert phone == {"mac": hw(0x57), "ip": None, "note": "Guest phone", "vendor": vendor, "last_ip": "10.20.0.60"}
    # By its address, without a scan of it, with one too old to be shown.
    assert ignore(ip="10.20.0.58")["last_ip"] == "10.20.0.58"
    unseen = {"vendor": None, "last_ip": None, "last_seen_at": None, "note": None}
    assert ignore(mac=hw(0x99), note=" ").items() >= unseen.items()
    scanned_ago(site["network"]["id"], days=31)
    assert ignore(mac=hw(0x58)).items() >= unseen.items()


@pytest.mark.parametrize("body, expected", [
    ({}, "scan_ignore_one"), ({"note": "Guest phone"}, "scan_ignore_one"),
    ({"mac": hw(1), "ip": "10.20.0.57"}, "scan_ignore_one"),
    ({"mac": "nonsense"}, "mac_invalid"), ({"mac": ""}, "mac_invalid"), ({"ip": "10.20.0"}, "ipv4_invalid"),
    ({"mac": hw(1), "note": "n" * 121}, "string_too_long"),
])
def test_what_is_refused(api, site, rows, body, expected):  # noqa: F811
    r = api.c.post(f"{path_of(site)}/scan-ignores", json=body)
    assert (r.status_code, code(r)) == (422, expected), r.text
    assert rows(m.NetworkScanIgnore) == []


def test_an_address_of_another_subnet(api, site, ignore, rows):  # noqa: F811
    r = api.c.post(f"{path_of(site)}/scan-ignores", json={"ip": "10.20.1.57"})
    assert (r.status_code, code(r)) == (422, "scan_address_outside"), r.text
    assert r.json()["params"] == {"ip": "10.20.1.57", "subnet": SUBNET}
    assert rows(m.NetworkScanIgnore) == []

    # On the subnet as it is once the network is held.
    def smaller(s):
        s.get(m.Network, UUID(site["network"]["id"])).subnet = "10.20.0.0/25"

    r = _while_another_writes(smaller, lambda: api.c.post(f"{path_of(site)}/scan-ignores", json={"ip": "10.20.0.200"}))
    assert (r.status_code, code(r)) == (422, "scan_address_outside"), r.text


def test_already_ignored(api, site, ignore):  # noqa: F811
    ignore(mac=hw(0x57))
    ignore(ip="10.20.0.57")
    for body, device in (({"mac": hw(0x57).lower()}, hw(0x57)), ({"ip": "10.20.0.57", "note": "again"}, "10.20.0.57")):
        r = api.c.post(f"{path_of(site)}/scan-ignores", json=body)
        assert (r.status_code, code(r), r.json()["params"]) == (409, "scan_already_ignored", {"device": device})


def test_ignored_twice_at_once(api, site, rows):  # noqa: F811
    network_id = UUID(site["network"]["id"])
    r = _while_another_writes(
        lambda s: s.add(m.NetworkScanIgnore(network_id=network_id, mac=hw(0x57))),
        lambda: api.c.post(f"{path_of(site)}/scan-ignores", json={"mac": hw(0x57)}),
    )
    assert (r.status_code, code(r)) == (409, "scan_already_ignored"), r.text
    assert len(rows(m.NetworkScanIgnore)) == 1


def test_listed_again_twice_at_once(api, site, ignore, rows):  # noqa: F811
    phone = ignore(mac=hw(0x57))
    r = _while_another_writes(
        lambda s: s.delete(s.get(m.NetworkScanIgnore, UUID(phone["id"]))),
        lambda: api.c.delete(f"{path_of(site)}/scan-ignores/{phone['id']}"),
    )
    assert (r.status_code, code(r)) == (404, "scan_ignore_not_found"), r.text
    assert rows(m.NetworkScanIgnore) == []


def test_listed_again_waits_for_who_holds_the_network(api, site, ignore, rows):  # noqa: F811
    """A report updates the same rows, with the network held."""
    phone = ignore(mac=hw(0x57))

    def report(s):
        lock_row(s, m.Network, UUID(site["network"]["id"]))
        s.get(m.NetworkScanIgnore, UUID(phone["id"])).last_ip = "10.20.0.143"

    r = _while_another_writes(report, lambda: api.c.delete(f"{path_of(site)}/scan-ignores/{phone['id']}"))
    assert r.status_code == 200, r.text
    assert rows(m.NetworkScanIgnore) == []


def test_the_network_is_deleted_meanwhile(api, site, rows):  # noqa: F811
    r = _while_another_writes(
        lambda s: s.delete(s.get(m.Network, UUID(site["network"]["id"]))),
        lambda: api.c.post(f"{path_of(site)}/scan-ignores", json={"mac": hw(0x57)}),
    )
    assert (r.status_code, code(r)) == (404, "deleted_meanwhile"), r.text
    assert rows(m.NetworkScanIgnore) == []


def test_not_on_the_range_of_a_mesh(api):
    api._post("/api/overlays", {"name": "mesh", "provider": "wireguard", "topology": "mesh", "subnet": "10.99.0.0/24"})
    [mesh] = [n for n in api.c.get("/api/networks").json() if n["kind"] == "mesh"]
    r = api.c.post(f"/api/networks/{mesh['id']}/scan-ignores", json={"mac": hw(0x57)})
    assert (r.status_code, code(r)) == (422, "not_on_mesh_network")


def test_who_may_ignore(user_client, make_client, workspace):  # noqa: F811
    tenant, site = workspace  # noqa: F811
    named, path = {"X-Tenant-ID": tenant}, f"{path_of(site)}/scan-ignores"
    bob, carol = _member(make_client, "bob"), _member(make_client, "carol")
    join(user_client, bob, tenant, "bob", "viewer")
    made = user_client.post(path, json={"mac": hw(0x57)}, headers=named)
    assert made.status_code == 201, made.text
    one = f"{path}/{made.json()['id']}"
    for c, headers, expected in (
        (bob, named, (403, "read_only_role")), (carol, {}, (404, "network_not_found")),
        (user_client, {}, (404, "network_not_found")),
    ):
        for r in (c.post(path, json={"mac": hw(0x58)}, headers=headers), c.delete(one, headers=headers)):
            assert (r.status_code, code(r)) == expected
    assert user_client.delete(one, headers=named).status_code == 200


def test_a_limited_token_is_told_what_it_could_read(api, site, look, limited):  # noqa: F811
    """Asking for one MAC after the other would tell where each device is."""
    look(at(57, 0x57), at(58, 0x58))
    writes, path = frozenset({"scans.ignored"}), f"{path_of(site)}/scan-ignores"

    def token(show):
        limits = _limits(show)
        return limited(t.Limits(limits.areas | {"scans"}, limits.show, write=writes), "read-write")

    c = token({"scans.ignored"})
    r = c.post(path, json={"mac": hw(0x57)})
    assert r.status_code == 201, r.text
    assert r.json() == {"id": r.json()["id"], "_withheld": ["ip", "last_ip", "last_seen_at", "mac", "note", "vendor"]}
    assert c.delete(f"{path}/{r.json()['id']}").status_code == 200
    r = token(NEEDS).post(path, json={"mac": hw(0x58)})
    assert (r.status_code, r.json()["last_ip"]) == (201, "10.20.0.58"), r.text

    reports = limited(t.PURPOSES["scanner"], "read-write")
    for r in (reports.post(path, json={"mac": hw(0x59)}), reports.delete(f"{path}/{r.json()['id']}")):
        assert (r.status_code, code(r)) == (403, "limited_token_write")


# ------------------------------------------------------------ export and import


def _choices(c) -> dict:
    return {
        n["subnet"]: (n["scan_ignores_pool"], n["scan_ignores"]) for n in c.get("/api/export").json()["networks"]
    }


def test_export_and_import(api, site, look, pool, ignore, switch, rows):  # noqa: F811
    api.network(site["id"], "10.20.1.0/24")
    look(at(57, 0x57))
    ignore(mac=hw(0x57), note="Guest phone")
    ignore(ip="10.20.0.9")
    switch(True)
    chosen = {
        SUBNET: (True, [
            {"mac": None, "ip": "10.20.0.9", "note": None}, {"mac": hw(0x57), "ip": None, "note": "Guest phone"},
        ]),
        "10.20.1.0/24": (False, []),
    }
    doc = api.c.get("/api/export").json()
    assert _choices(api.c) == chosen
    assert "Example Devices" not in str(doc) and "scanned_at" not in str(doc) and "last_ip" not in str(doc)

    r = api.c.post("/api/import", json=doc)
    assert (r.status_code, r.json()["warnings"]) == (200, []), r.text
    assert _choices(api.c) == chosen
    assert [rows(x) for x in (m.NetworkScan, m.NetworkScanAnswer)] == [[], []]
    assert {(i.mac, i.ip, i.note, i.vendor, i.last_ip, i.last_seen_at) for i in rows(m.NetworkScanIgnore)} == {
        (hw(0x57), None, "Guest phone", None, None, None), (None, "10.20.0.9", None, None, None, None),
    }


def test_a_subnet_edited_later_is_still_a_backup(api, site, ignore):  # noqa: F811
    ignore(ip="10.20.0.200")
    r = api.c.put(path_of(site), json={"subnet": "10.20.0.0/25"})
    assert r.status_code == 200, r.text
    r = api.c.post("/api/import", json=api.c.get("/api/export").json())
    assert r.status_code == 200, r.text
    assert _choices(api.c) == {"10.20.0.0/25": (False, [{"mac": None, "ip": "10.20.0.200", "note": None}])}


def test_an_older_document(api, site):  # noqa: F811
    doc = api.c.get("/api/export").json()
    for network in doc["networks"]:
        del network["scan_ignores_pool"], network["scan_ignores"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert _choices(api.c) == {SUBNET: (False, [])}
    doc["networks"][0]["scan_ignores_pool"] = None
    assert api.c.post("/api/import", json=doc).status_code == 200


@pytest.mark.parametrize("ignored, message", [
    ([{"mac": hw(0x57)}, {"mac": "00-00-5e-00-53-57"}], f"{hw(0x57)} is already ignored on this network"),
    ([{"ip": "10.20.0.9"}, {"mac": hw(1)}, {"ip": "10.20.0.9"}], "10.20.0.9 is already ignored on this network"),
    ([{"note": "Guest phone"}], "A device is ignored by its MAC address or by its IP address: exactly one of the two"),
    ([{"mac": hw(1), "ip": "10.20.0.9"}],
     "A device is ignored by its MAC address or by its IP address: exactly one of the two"),
    ([{"mac": "nonsense"}], None),
])
def test_twice_in_a_document(api, site, ignore, rows, ignored, message):  # noqa: F811
    """Or neither a MAC nor an address: the row is named, nothing is changed."""
    ignore(mac=hw(0x99))
    doc = api.c.get("/api/export").json()
    doc["networks"][0]["scan_ignores"] = ignored
    r = api.c.post("/api/import", json=doc)
    assert (r.status_code, code(r)) == (422, "import_row_invalid"), r.text
    assert r.json()["params"]["row"] == {"kind": "network", "name": SUBNET, "index": None}
    if message:
        assert r.json()["params"]["message"] == message
    assert [i.mac for i in rows(m.NetworkScanIgnore)] == [hw(0x99)]


def test_a_mesh_in_a_document_has_neither(api):
    api._post("/api/overlays", {"name": "mesh", "provider": "wireguard", "topology": "mesh", "subnet": "10.99.0.0/24"})
    doc = api.c.get("/api/export").json()
    for chosen in ({"scan_ignores_pool": True}, {"scan_ignores": [{"mac": hw(1)}]}):
        r = api.c.post("/api/import", json={**doc, "networks": [{**doc["networks"][0], **chosen}]})
        assert (r.status_code, code(r)) == (422, "import_row_invalid"), r.text
    assert api.c.post("/api/import", json=doc).status_code == 200


# ------------------------------------------------------------- the activity log


def test_the_activity_log_says_what_was_done(user_client, workspace, rows):  # noqa: F811
    """Not that a network was deleted or created: these routes are under one."""
    tenant, site = workspace  # noqa: F811
    named, path = {"X-Tenant-ID": tenant}, path_of(site)
    assert send(user_client, site, headers=named).status_code == 204
    known = {e.id for e in rows(m.AuditEvent)}

    r = user_client.post(f"{path}/scan-ignores", json={"mac": hw(0x57)}, headers=named)
    assert r.status_code == 201, r.text
    ignored = r.json()["id"]
    for again in (f"{path}/scan-ignores/{ignored}", f"{path}/scan"):
        assert user_client.delete(again, headers=named).status_code == 200

    events = sorted((e for e in rows(m.AuditEvent) if e.id not in known), key=lambda e: e.created_at)
    assert [(e.action, e.target_type, e.target_id, e.target_label, e.status) for e in events] == [
        ("scan_ignore.create", "scan_ignore", ignored, hw(0x57), 201),
        ("scan_ignore.delete", "scan_ignore", ignored, hw(0x57), 200),
        ("scan.delete", "scan", site["network"]["id"], SUBNET, 200),
    ]
    assert {(e.category, e.actor_label, str(e.tenant_id)) for e in events} == {("application", "alice", tenant)}


def test_nothing_is_logged_in_a_personal_scope(api, site, look, ignore, rows):  # noqa: F811
    look(at(57, 0x57))
    known = len(rows(m.AuditEvent))
    ignored = ignore(mac=hw(0x57))["id"]
    for path in (f"{path_of(site)}/scan-ignores/{ignored}", f"{path_of(site)}/scan"):
        assert api.c.delete(path).status_code == 200
    assert len(rows(m.AuditEvent)) == known

"""An interface's port type and speed, and the speed to expect on a cable
(#726): the fields on a physical host's own port, never with a Wi-Fi, agreeing
like an appliance port's, and `link_speed`, the lower of the two ends — derived
in the overviews and the topology, never stored."""

import copy

import pytest

from models import ALLOWED_INTERFACE_MEDIA, ALLOWED_PORT_SPEEDS, PORT_SPEEDS
from routers._link_speed import link_speed


@pytest.fixture
def site(api):
    return api.site()["id"]


@pytest.fixture
def sw(api, site):
    return api.appliance(site, name="sw1", ports=None)


def _port(api, appliance, number=1, **fields):
    return api._post(f"/api/appliances/{appliance['id']}/ports", {"number": number, **fields})


def _iface(api, hostname, **fields):
    return api.interface(api.host(hostname)["id"], "eth0", **fields)


def _cable(api, appliance, port, **peer):
    api._post(f"/api/appliances/{appliance['id']}/ports/{port['id']}/link", peer)


def _put(api, iface, **fields):
    return api.c.put(f"/api/interfaces/{iface['id']}", json=fields)


def _refused(r, status, code):
    assert (r.status_code, r.json()["code"]) == (status, code), r.text


def _seen_from_host(api, hostname):
    hosts = api.c.get("/api/hosts/overview").json()
    return next(h for h in hosts if h["hostname"] == hostname)["interfaces"][0]


def _seen_from_port(api, appliance, number=1):
    row = api.c.get("/api/appliances/overview", params={"appliance_id": appliance["id"]}).json()[0]
    return next(p for p in row["ports"] if p["number"] == number)


def _cable_edges(api):
    return {e["id"].partition(":")[0]: e["data"]["link_speed"]
            for e in api.c.get("/api/topology").json()["edges"] if e["kind"] == "cable"}


@pytest.mark.parametrize("one, other, expected", [
    ("1G", "1G", "1G"),
    ("2.5G", "1G", "1G"),
    # The text would say otherwise: "100M" < "10G" < "1G", "100G" < "25G".
    ("100M", "1G", "100M"),
    ("10G", "1G", "1G"),
    ("100G", "25G", "25G"),
    ("10M", "100M", "10M"),
    ("1G", None, None),
    (None, None, None),
])
def test_a_link_runs_at_the_slower_end(one, other, expected):
    assert link_speed(one, other) == link_speed(other, one) == expected


def test_the_speeds_are_ranked_by_what_they_are():
    def mbps(speed):
        return float(speed[:-1]) * (1000 if speed.endswith("G") else 1)

    assert set(PORT_SPEEDS) == ALLOWED_PORT_SPEEDS
    assert list(PORT_SPEEDS) == sorted(PORT_SPEEDS, key=mbps)


# ---- the field --------------------------------------------------------


def test_it_is_recorded_changed_and_cleared(api):
    assert _iface(api, "pc-1")["speed"] is None
    nic = _iface(api, "nas-1", speed="2.5G")
    assert nic["speed"] == "2.5G"
    assert _put(api, nic, name="lan").json()["speed"] == "2.5G"  # omitted: kept
    assert _put(api, nic, speed="10G").json()["speed"] == "10G"
    assert _put(api, nic, speed=None).json()["speed"] is None


def test_only_a_known_speed(api):
    nic = _iface(api, "nas-1")
    r = _put(api, nic, speed="3G")
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "port_speed_invalid"


# Either of the two is enough to say "this is a port with a cable".
PORT_FIELDS = pytest.mark.parametrize("field, value", [("media", "SFP+"), ("speed", "1G")])


def test_its_type_is_recorded_changed_and_cleared(api):
    assert _iface(api, "pc-1")["media"] is None
    nic = _iface(api, "nas-1", media="SFP28")
    assert (nic["media"], nic["speed"]) == ("SFP28", None)  # never filled in
    assert _put(api, nic, name="lan").json()["media"] == "SFP28"
    assert _put(api, nic, media="USB").json()["media"] == "USB"
    assert _put(api, nic, media=None).json()["media"] is None


def test_its_type_is_a_ports_without_the_cellular_ones(api):
    assert ALLOWED_INTERFACE_MEDIA == {"RJ45", "SFP", "SFP+", "SFP28", "QSFP", "QSFP28", "USB"}
    nic = _iface(api, "nas-1")
    for media in ("LTE", "5G", "fiber"):
        r = _put(api, nic, media=media)
        assert r.status_code == 422 and r.json()["detail"][0]["type"] == "port_media_invalid"


@pytest.mark.parametrize("fields, code", [
    ({"media": "SFP+", "speed": "25G"}, "port_speed_media_mismatch"),
    ({"media": "USB", "speed": "1G"}, "port_speed_media_mismatch"),
    ({"media": "SFP+", "poe_needed": "at"}, "port_poe_copper_only"),
])
def test_type_speed_and_poe_agree(api, fields, code):
    r = api.c.post("/api/interfaces", json={"host_id": api.host("nas-1")["id"], "name": "eth0", **fields})
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == code
    # One at a time: judged on the row the save would leave, whichever is last.
    for i, order in enumerate((fields, dict(reversed(fields.items())))):
        (first, one), (last, other) = order.items()
        nic = _iface(api, f"pc-{i}", **{first: one})
        _refused(_put(api, nic, **{last: other}), 422, code)
        assert _put(api, nic, **{first: None, last: other}).status_code == 200


def test_a_combination_from_an_import_still_renames(api, site):
    nic = _iface(api, "nas-1", media="SFP+")
    doc = api.c.get("/api/export").json()
    doc["interfaces"][0]["speed"] = "25G"
    assert api.c.post("/api/import", json=doc).status_code == 200
    nic = api.c.get("/api/interfaces").json()[0]
    assert (nic["media"], nic["speed"]) == ("SFP+", "25G")
    assert _put(api, nic, name="lan").status_code == 200
    _refused(_put(api, nic, speed="25G"), 422, "port_speed_media_mismatch")


@PORT_FIELDS
def test_only_a_physical_hosts_port_has_them(api, field, value):
    nic = _iface(api, "nas-1", **{field: value})
    vm = api.host("vm-1", kind="virtual")
    r = api.c.post("/api/interfaces", json={"host_id": vm["id"], "name": "eth0", field: value})
    _refused(r, 422, "interface_port_not_physical")
    _refused(_put(api, api.interface(vm["id"], "eth1"), **{field: value}), 422, "interface_port_not_physical")
    # Moving it to a VM, or its host becoming one, would leave it untrue.
    _refused(_put(api, nic, host_id=vm["id"]), 422, "interface_port_not_physical")
    host = f"/api/hosts/{nic['host_id']}"
    _refused(api.c.put(host, json={"kind": "virtual"}), 409, "host_has_port")
    assert _put(api, nic, host_id=vm["id"], **{field: None}).status_code == 200
    assert api.c.put(host, json={"kind": "virtual"}).status_code == 200


def test_a_bonds_members_have_them_its_device_none(api):
    host = api.host("srv-1")
    members = [api.interface(host["id"], name, media="SFP+", speed="10G") for name in ("eth0", "eth1")]
    api.bond(name="bond0", host_id=host["id"], member_ids=[m["id"] for m in members])
    rows = api.c.get("/api/interfaces").json()
    device = next(i for i in rows if i["represents_bond_id"])
    assert (device["media"], device["speed"]) == (None, None)
    assert [(i["media"], i["speed"]) for i in rows if i["bond_id"]] == [("SFP+", "10G")] * 2
    for fields in ({"media": "SFP+"}, {"speed": "10G"}):
        _refused(_put(api, device, **fields), 422, "interface_port_not_physical")


@PORT_FIELDS
def test_a_port_or_a_wifi(api, site, field, value):
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})["id"]
    net = api.network(site, wifi_id=wifi)["id"]
    air = {"network_id": net, "addressing": "dhcp", "wifi_id": wifi}
    host = api.host("laptop-1")["id"]
    r = api.c.post("/api/interfaces", json={"host_id": host, "name": "wlan0", field: value, **air})
    _refused(r, 409, "wifi_interface_port")

    nic = api.interface(host, "nic0", **{field: value})
    _refused(_put(api, nic, **air), 409, "wifi_interface_port")
    # One save that takes one off and puts the other on.
    assert _put(api, nic, **{field: None}, **air).json()["wifi_id"] == wifi
    _refused(_put(api, nic, **{field: value}), 409, "wifi_interface_port")
    r = _put(api, nic, **{field: value}, wifi_id=None).json()
    assert (r[field], r["wifi_id"]) == (value, None)


# ---- over the cable ---------------------------------------------------


def test_a_port_and_a_host(api, sw):
    port = _port(api, sw, media="RJ45", speed="1G")
    nic = _iface(api, "nas-1", speed="2.5G")
    assert (_seen_from_port(api, sw)["link_speed"], _seen_from_host(api, "nas-1")["link_speed"]) == (None, None)
    _cable(api, sw, port, peer_interface_id=nic["id"])

    here, there = _seen_from_port(api, sw), _seen_from_host(api, "nas-1")
    assert (here["speed"], here["peer"]["speed"], here["link_speed"]) == ("1G", "2.5G", "1G")
    assert (there["speed"], there["cabled_to"]["speed"], there["link_speed"]) == ("2.5G", "1G", "1G")
    assert _cable_edges(api) == {"cable": "1G"}

    _put(api, nic, speed=None)
    here, there = _seen_from_port(api, sw), _seen_from_host(api, "nas-1")
    assert (here["speed"], here["peer"]["speed"], here["link_speed"]) == ("1G", None, None)
    assert (there["speed"], there["cabled_to"]["speed"], there["link_speed"]) == (None, "1G", None)
    assert _cable_edges(api) == {"cable": None}


def test_two_ports(api, site, sw):
    other = api.appliance(site, name="sw2", ports=None)
    up, down = _port(api, sw, speed="10G"), _port(api, other, speed="1G")
    _cable(api, sw, up, peer_port_id=down["id"])
    for appliance, own, far in ((sw, "10G", "1G"), (other, "1G", "10G")):
        p = _seen_from_port(api, appliance)
        assert (p["speed"], p["peer"]["speed"], p["link_speed"]) == (own, far, "1G")
    assert _cable_edges(api) == {"cable": "1G"}


def test_each_end_says_the_others_type(api, sw):
    """And the API refuses nothing about it: transceivers, adapters and
    breakout cables exist."""
    port, nic = _port(api, sw, media="SFP+", speed="10G"), _iface(api, "nas-1", media="RJ45", speed="2.5G")
    _cable(api, sw, port, peer_interface_id=nic["id"])
    here, there = _seen_from_port(api, sw), _seen_from_host(api, "nas-1")
    assert (here["media"], here["peer"]["media"], here["link_speed"]) == ("SFP+", "RJ45", "2.5G")
    # `port_media` names the far port, so it stays a port's.
    assert here["peer"]["port_media"] is None
    assert (there["media"], there["cabled_to"]["media"], there["link_speed"]) == ("RJ45", "SFP+", "2.5G")

    other = _iface(api, "pc-1", media="USB")
    api._post(f"/api/interfaces/{_iface(api, 'pc-2', media='QSFP')['id']}/link", {"peer_interface_id": other["id"]})
    assert _seen_from_host(api, "pc-1")["cabled_to"]["media"] == "QSFP"
    assert _seen_from_host(api, "pc-2")["cabled_to"]["media"] == "USB"


def test_two_hosts(api):
    a, b = _iface(api, "nas-1", speed="10G"), _iface(api, "pc-1", speed="2.5G")
    api._post(f"/api/interfaces/{a['id']}/link", {"peer_interface_id": b["id"]})
    for hostname, own, far in (("nas-1", "10G", "2.5G"), ("pc-1", "2.5G", "10G")):
        i = _seen_from_host(api, hostname)
        assert (i["speed"], i["cabled_to"]["speed"], i["link_speed"]) == (own, far, "2.5G")
    assert _cable_edges(api) == {"hcable": "2.5G"}


def test_the_topology_has_an_interfaces_speed(api):
    _iface(api, "nas-1", speed="2.5G")
    node = next(n for n in api.c.get("/api/topology").json()["nodes"] if n["type"] == "host")
    assert node["data"]["interfaces"][0]["speed"] == "2.5G"


# ---- export / import --------------------------------------------------


def _doc(api, site):
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})["id"]
    net = api.network(site, wifi_id=wifi)["id"]
    _iface(api, "tablet-1", network_id=net, addressing="dhcp", wifi_id=wifi)
    host = api.host("srv-1")["id"]
    members = [api.interface(host, name, media="SFP+", speed="10G")["id"] for name in ("eth0", "eth1")]
    api.bond(name="bond0", host_id=host, member_ids=members)
    _iface(api, "nas-1", media="RJ45", speed="2.5G")
    api.interface(api.host("vm-1", kind="virtual")["id"], "eth0")
    return api.c.get("/api/export").json()


def test_export_and_import_keep_them(api, site):
    doc = _doc(api, site)
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200 and not r.json()["warnings"], r.text
    assert api.c.get("/api/export").json()["interfaces"] == doc["interfaces"]


def test_a_document_without_them_imports(api, site):
    doc = _doc(api, site)
    for row in doc["interfaces"]:
        del row["media"], row["speed"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert {(i["media"], i["speed"]) for i in api.c.get("/api/interfaces").json()} == {(None, None)}


def _where(doc, which) -> dict:
    return next(i for i in doc["interfaces"] if which(i))


@pytest.mark.parametrize("field, value", [("media", "RJ45"), ("speed", "1G")])
@pytest.mark.parametrize("where, why", [
    ("vm", "a VM has no port"), ("device", "the ports of its members"), ("wifi", "on a Wi-Fi"),
])
def test_an_import_drops_a_port_where_there_is_none(api, site, where, why, field, value):
    """The version before this one doesn't know the columns: during a rolling
    update it can make a VM of a host that has them, or join a Wi-Fi."""
    doc = _doc(api, site)
    vm = next(h["_ref"] for h in doc["hosts"] if h["hostname"] == "vm-1")
    device = next(b["interface_ref"] for b in doc["bonds"])
    row = _where(doc, {
        "vm": lambda i: i["host_ref"] == vm,
        "device": lambda i: i["_ref"] == device,
        "wifi": lambda i: i.get("wifi_ref"),
    }[where])
    clean = copy.deepcopy(doc["interfaces"])
    row[field] = value
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [warning] = r.json()["warnings"]
    assert why in warning and "port type and speed dropped" in warning
    assert api.c.get("/api/export").json()["interfaces"] == clean


def test_an_import_knows_a_bond_device_with_an_empty_ref(api, site):
    doc = _doc(api, site)
    [bond] = doc["bonds"]
    device = _where(doc, lambda i: i["_ref"] == bond["interface_ref"])
    device["_ref"] = bond["interface_ref"] = ""
    device["media"] = "SFP+"
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert len(r.json()["warnings"]) == 1
    device = next(i for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"])
    assert device["media"] is None


def test_an_import_refuses_a_value_the_api_refuses(api, site):
    doc = _doc(api, site)
    nas = next(h["_ref"] for h in doc["hosts"] if h["hostname"] == "nas-1")
    for field, value in (("speed", "3G"), ("media", "LTE")):
        bad = copy.deepcopy(doc)
        _where(bad, lambda i: i["host_ref"] == nas)[field] = value
        assert api.c.post("/api/import", json=bad).status_code == 422

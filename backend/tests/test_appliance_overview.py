"""GET /api/appliances/overview — one aggregated row per appliance for the
appliance cards and detail: ports in number order with the far end of each
cable resolved, bonds in member order, broadcast Wi-Fis."""

from uuid import uuid4


def _ov(api, **params):
    r = api.c.get("/api/appliances/overview", params=params)
    assert r.status_code == 200, r.text
    return {row["name"]: row for row in r.json()}


def _ports(api, appliance_id):
    r = api.c.get(f"/api/appliances/{appliance_id}/ports")
    assert r.status_code == 200, r.text
    return {p["number"]: p for p in r.json()}


def _link(api, appliance_id, port_id, **peer):
    r = api.c.post(f"/api/appliances/{appliance_id}/ports/{port_id}/link", json=peer)
    assert r.status_code == 201, r.text


def test_route_is_not_captured_by_appliance_id_and_is_scoped(api, make_client):
    assert api.c.get("/api/appliances/overview").json() == []
    site = api.site()
    a, b = api.appliance(site["id"], "sw-a"), api.appliance(site["id"], "sw-b")
    assert set(_ov(api)) == {"sw-a", "sw-b"}
    assert list(_ov(api, appliance_id=a["id"])) == ["sw-a"]
    assert api.c.get("/api/appliances/overview", params={"appliance_id": str(uuid4())}).status_code == 404

    from tests.conftest import login, register
    other = make_client()
    register(other, "eve")
    login(other, "eve")
    assert other.get("/api/appliances/overview").json() == []
    assert other.get("/api/appliances/overview", params={"appliance_id": b["id"]}).status_code == 404


def test_every_key_is_present(api):
    site = api.site()
    ap = api.appliance(site["id"], "ap-1", kind="ap", ports=None)
    row = _ov(api)["ap-1"]
    assert set(row) == {
        "id", "kind", "name", "model", "description", "site_id", "management_ip", "management_mac",
        "management_network", "managed", "external_source", "external_id", "created_at", "updated_at",
        "wifis", "wifi_clients", "wireless_path", "wireless_path_peer", "wireless_aps", "ports", "bonds", "panel_layout", "poe_needed", "integrated_ap",
        "public_addresses", "management_gateway", "addresses",
        "virtual", "parent_host_id", "parent_host_ids", "parents", "cluster", "pair",
        "ranges", "cloud_network", "subnets", "way_out_of", "tunnels",
    }
    # An AP's intrinsic uplink is port 0, uncabled.
    [uplink] = row["ports"]
    assert (uplink["number"], uplink["role"], uplink["peer"]) == (0, "uplink", None)
    assert row["id"] == ap["id"] and row["wifis"] == [] and row["bonds"] == []


def test_cables_resolve_from_either_end(api):
    site = api.site()
    net = api.network(site["id"], "10.0.0.0/24")
    core, edge = api.appliance(site["id"], "core"), api.appliance(site["id"], "edge")
    cp, ep = _ports(api, core["id"]), _ports(api, edge["id"])
    # Stored once, from core's side: edge must still see it.
    _link(api, core["id"], cp[4]["id"], peer_port_id=ep[1]["id"])
    host = api.host("pve-01", kind="physical")
    eno1 = api.interface(host["id"], "eno1", ip="10.0.0.2", network_id=net["id"])
    _link(api, core["id"], cp[1]["id"], peer_interface_id=eno1["id"])

    ov = _ov(api)
    assert [p["number"] for p in ov["core"]["ports"]] == [1, 2, 3, 4]
    by_n = {p["number"]: p for p in ov["core"]["ports"]}
    assert by_n[2]["peer"] is None
    assert by_n[4]["peer"]["kind"] == "appliance"
    assert (by_n[4]["peer"]["appliance_name"], by_n[4]["peer"]["port_number"]) == ("edge", 1)
    assert by_n[4]["peer"]["hostname"] is None
    far = by_n[1]["peer"]
    assert (far["kind"], far["hostname"], far["host_kind"], far["interface"], far["interface_ip"]) == (
        "host", "pve-01", "physical", "eno1", "10.0.0.2"
    )
    assert far["bond_name"] is None and far["appliance_id"] is None
    edge_1 = next(p for p in ov["edge"]["ports"] if p["number"] == 1)
    assert (edge_1["peer"]["appliance_name"], edge_1["peer"]["port_number"]) == ("core", 4)


def test_bonds_both_sides(api):
    site = api.site()
    net = api.network(site["id"], "10.0.0.0/24")
    sw = api.appliance(site["id"], "sw")
    p = _ports(api, sw["id"])
    lag = api.bond(name="lag-nas", appliance_id=sw["id"], member_ids=[p[3]["id"], p[2]["id"]])
    nas = api.host("nas-01", kind="physical")
    eth0, eth1 = api.interface(nas["id"], "eth0"), api.interface(nas["id"], "eth1")
    api.bond(name="bond0", host_id=nas["id"], member_ids=[eth0["id"], eth1["id"]], network_id=net["id"], ip="10.0.0.40")
    _link(api, sw["id"], p[2]["id"], peer_interface_id=eth1["id"])

    row = _ov(api)["sw"]
    assert row["bonds"] == [{"id": lag["id"], "name": "lag-nas", "mode": lag["mode"], "member_ids": [p[3]["id"], p[2]["id"]]}]
    port2 = next(x for x in row["ports"] if x["number"] == 2)
    assert port2["bond_id"] == lag["id"]
    # The member carries no address: the host bond's device row does.
    assert (port2["peer"]["interface"], port2["peer"]["interface_ip"]) == ("eth1", None)
    assert (port2["peer"]["bond_name"], port2["peer"]["bond_ip"]) == ("bond0", "10.0.0.40")
    assert (port2["peer"]["interface_addressing"], port2["peer"]["bond_addressing"]) == ("none", "static")


def test_host_peer_carries_its_addressing(api):
    """#176: a NULL address alone can't tell a DHCP lease from no address."""
    site = api.site()
    net = api.network(site["id"], "10.0.0.0/24", dhcp_start="10.0.0.100", dhcp_end="10.0.0.200")
    sw = api.appliance(site["id"], "sw")
    p = _ports(api, sw["id"])
    static = api.interface(api.host("nas-01")["id"], "eth0", ip="10.0.0.7", network_id=net["id"])
    dhcp = api.interface(api.host("cam-01")["id"], "eth0", addressing="dhcp", network_id=net["id"])
    none = api.interface(api.host("pve-01")["id"], "eno1", addressing="none")
    for n, iface in ((1, static), (2, dhcp), (3, none)):
        _link(api, sw["id"], p[n]["id"], peer_interface_id=iface["id"])
    core = api.appliance(site["id"], "core")
    _link(api, sw["id"], p[4]["id"], peer_port_id=_ports(api, core["id"])[1]["id"])

    by_n = {x["number"]: x["peer"] for x in _ov(api)["sw"]["ports"]}
    got = {n: (by_n[n]["interface_ip"], by_n[n]["interface_addressing"], by_n[n]["bond_addressing"]) for n in (1, 2, 3)}
    assert got == {1: ("10.0.0.7", "static", None), 2: (None, "dhcp", None), 3: (None, "none", None)}
    # An appliance peer has no interface: both keys present, both null.
    assert (by_n[4]["interface_addressing"], by_n[4]["bond_addressing"]) == (None, None)


def test_bond_member_addressing_comes_from_the_device_row(api):
    site = api.site()
    net = api.network(site["id"], "10.0.0.0/24", dhcp_start="10.0.0.100", dhcp_end="10.0.0.200")
    sw = api.appliance(site["id"], "sw")
    p = _ports(api, sw["id"])
    nas = api.host("nas-01", kind="physical")
    eth0, eth1 = api.interface(nas["id"], "eth0"), api.interface(nas["id"], "eth1")
    bond = api.bond(name="bond0", host_id=nas["id"], member_ids=[eth0["id"], eth1["id"]], network_id=net["id"])
    r = api.c.put(f"/api/interfaces/{bond['interface_id']}", json={"addressing": "dhcp"})
    assert r.status_code == 200, r.text
    _link(api, sw["id"], p[1]["id"], peer_interface_id=eth0["id"])

    peer = next(x for x in _ov(api)["sw"]["ports"] if x["number"] == 1)["peer"]
    assert (peer["interface"], peer["interface_ip"], peer["interface_addressing"]) == ("eth0", None, "none")
    assert (peer["bond_name"], peer["bond_ip"], peer["bond_addressing"]) == ("bond0", None, "dhcp")


def test_ap_lists_the_wifis_it_broadcasts(api):
    site = api.site()
    corp = api._post("/api/wifis", {"ssid": "corp"})
    guest = api._post("/api/wifis", {"ssid": "guest"})
    ap = api.appliance(site["id"], "ap-1", kind="ap", ports=None)
    r = api.c.put(f"/api/appliances/{ap['id']}", json={"wifi_ids": [guest["id"], corp["id"]]})
    assert r.status_code == 200, r.text
    assert _ov(api)["ap-1"]["wifis"] == [{"id": corp["id"], "name": "corp"}, {"id": guest["id"], "name": "guest"}]

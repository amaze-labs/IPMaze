"""Public addresses (#610): any number of IPs and subnets that come in at a
site or on one of its Internet lines, each on the interface or VIP that has
it. Once per site, and a used address in a network of that site."""

from __future__ import annotations

import importlib.util
import pathlib

import pytest

from tests.conftest import Api, login, register

SUBNET = "198.51.100.24/29"  # .24 - .31


@pytest.fixture
def net(api):
    """site-a: a router with two WAN ports, and a server on the LAN."""
    site, other = api.site("site-a"), api.site("site-b")
    lan = api.network(site["id"])
    gw = api.appliance(site["id"], "gw-a", kind="router", ports=None)
    ports = [
        api._post(f"/api/appliances/{gw['id']}/ports", {"number": n, "media": "RJ45", "role": "wan"}) for n in (1, 2)
    ]
    host = api.host("vm-web")
    nic = api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.0.0.10")
    return {"site": site, "other": other, "lan": lan, "gw": gw, "ports": ports, "host": host, "nic": nic}


def _line(api, net, n=0, status=200, **body):
    r = api.c.put(
        f"/api/appliances/{net['gw']['id']}/ports/{net['ports'][n]['id']}/uplink", json={"kind": "fiber", **body}
    )
    assert r.status_code == status, r.text
    return r.json()


def _put(api, path, status=200, **body):
    r = api.c.put(path, json=body)
    assert r.status_code == status, r.text
    return r.json()


def _nic(api, net, status=200, **body):
    return _put(api, f"/api/interfaces/{net['nic']['id']}", status, **body)


def _record(api, address, status=201, **body):
    r = api.c.post("/api/public-addresses", json={"address": address, **body})
    assert r.status_code == status, r.text
    return r.json()


def _vip(api, network, name="vip-web", ip="10.0.0.50", **body):
    return api._post("/api/vips", {"hostname": name, "network_id": network["id"], "ip": ip, **body})


def _all(api, **params) -> list[dict]:
    r = api.c.get("/api/public-addresses", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _values(api, **params) -> list[str]:
    return [a["address"] for a in _all(api, **params)]


# ---------------------------------------------------------------------
#  The values, and the endpoint
# ---------------------------------------------------------------------

@pytest.mark.parametrize("typed,stored", [
    (" 198.51.100.25 ", "198.51.100.25"), ("198.51.100.25/32", "198.51.100.25"),
    ("2001:DB8:0::1", "2001:db8::1"), ("2001:db8::1/128", "2001:db8::1"),
    ("198.51.100.24/30", "198.51.100.24/30"), ("2001:DB8:0:0::/48", "2001:db8::/48"),
])
def test_one_value_one_way_to_write_it(api, net, typed, stored):
    assert _record(api, typed, site_id=net["site"]["id"])["address"] == stored
    again = _record(api, stored, 409, site_id=net["site"]["id"])
    assert (again["code"], again["params"]) == ("public_address_at_site", {"address": stored, "site": "site-a"})
    assert _line(api, net, public_addresses=[typed, stored])["public_addresses"] == [stored]
    assert _values(api) == [stored]


@pytest.mark.parametrize("value", ["", "  ", "gateway", "198.51.100.256", "198.51.100.24/33"])
def test_what_is_not_an_address_is_refused(api, net, value):
    r = _record(api, value, 422, site_id=net["site"]["id"])
    assert r["detail"][0]["type"] == "public_address_invalid"
    _line(api, net, 0, 422, public_addresses=[value])


def test_a_subnet_with_an_ip_in_it_says_both(api, net):
    e = _record(api, "198.51.100.25/30", 422, site_id=net["site"]["id"])["detail"][0]
    assert e["type"] == "public_address_host_bits"
    assert {k: e["ctx"][k] for k in ("subnet", "ip")} == {"subnet": "198.51.100.24/30", "ip": "198.51.100.25"}


def test_a_record_has_one_place_and_one_holder(api, net):
    site, line = net["site"]["id"], _line(api, net)["id"]
    vip = _vip(api, net["lan"])["id"]
    for places in ({}, {"site_id": site, "uplink_id": line}):
        assert _record(api, "198.51.100.25", 422, **places)["detail"][0]["type"] == "public_address_place_required"
    r = _record(api, "198.51.100.25", 422, site_id=site, interface_id=net["nic"]["id"], vip_id=vip)
    assert r["detail"][0]["type"] == "public_address_one_holder"

    a = _record(api, "198.51.100.25", site_id=site, interface_id=net["nic"]["id"], description="web")
    path = f"/api/public-addresses/{a['id']}"
    assert (a["derived_site_id"], a["interface_id"], a["description"]) == (site, net["nic"]["id"], "web")
    # omitted keeps; the other place and the other holder take over
    a = _put(api, path, uplink_id=line)
    assert (a["site_id"], a["uplink_id"], a["derived_site_id"]) == (None, line, site)
    assert (a["interface_id"], a["description"]) == (net["nic"]["id"], "web")
    a = _put(api, path, vip_id=vip)
    assert (a["interface_id"], a["vip_id"]) == (None, vip)
    a = _put(api, path, vip_id=None, site_id=site)
    assert (a["site_id"], a["uplink_id"], a["vip_id"]) == (site, None, None)
    assert _put(api, path, 422, site_id=None)["code"] == "public_address_place_required"
    assert api.c.get(path).json() == a
    assert api.c.delete(path).json() == {"message": "Public address deleted"}
    assert api.c.get(path).json()["code"] == "public_address_not_found"


def test_the_list_of_a_site_has_its_lines(api, net):
    _line(api, net, public_addresses=["198.51.100.25"])
    _record(api, "203.0.113.8", site_id=net["site"]["id"])
    _record(api, "203.0.113.8", site_id=net["other"]["id"])  # at another site it can
    assert _values(api, site_id=net["site"]["id"]) == ["198.51.100.25", "203.0.113.8"]
    assert len(_all(api)) == 3
    for site in (api.c.get(f"/api/sites/{net['site']['id']}").json(), api.c.get("/api/sites").json()[0]):
        assert site["public_addresses"] == ["198.51.100.25", "203.0.113.8"]
        assert "public_subnet" not in site


def test_an_address_moves_only_to_a_free_place(api, net):
    line = _line(api, net, carrier="ISP One", public_addresses=["198.51.100.25"])
    a = _record(api, "203.0.113.8", site_id=net["site"]["id"])
    path = f"/api/public-addresses/{a['id']}"
    r = _put(api, path, 409, address="198.51.100.25")
    assert (r["code"], r["params"]["line"]) == ("public_address_on_line", "ISP One")
    assert _put(api, path, uplink_id=line["id"])["derived_site_id"] == net["site"]["id"]


def test_what_goes_takes_or_frees_its_addresses(api, net):
    """The site and the line take them, the machine leaves them."""
    line = _line(api, net, public_addresses=["198.51.100.25"])
    vip = _vip(api, net["lan"], public_addresses=["198.51.100.26"])
    _nic(api, net, public_addresses=["203.0.113.8"])
    assert api.c.delete(f"/api/vips/{vip['id']}").status_code == 200
    assert api.c.delete(f"/api/hosts/{net['host']['id']}").status_code == 200
    assert {(a["address"], a["interface_id"], a["vip_id"]) for a in _all(api)} == {
        ("198.51.100.25", None, None), ("198.51.100.26", None, None), ("203.0.113.8", None, None),
    }
    r = api.c.put(
        f"/api/appliances/{net['gw']['id']}/ports/{net['ports'][0]['id']}", json={"role": "access", "remove_uplink": True}
    )
    assert r.status_code == 200, r.text
    assert line["id"] not in {a["uplink_id"] for a in _all(api)}
    assert api.c.delete(f"/api/sites/{net['site']['id']}").status_code == 200
    assert _all(api) == []


def test_a_hosts_line_takes_its_addresses(api, net):
    fw = api.host("fw-a")
    wan = api.interface(fw["id"], "wan0", network_id=net["lan"]["id"])
    line = _put(api, f"/api/interfaces/{wan['id']}/uplink", kind="fiber", public_addresses=["198.51.100.25"])
    assert _all(api)[0]["derived_site_id"] == net["site"]["id"]
    assert line["public_addresses"] == ["198.51.100.25"]
    assert api.c.delete(f"/api/interfaces/{wan['id']}/uplink").status_code == 200
    assert _all(api) == []


# ---------------------------------------------------------------------
#  The list of a line
# ---------------------------------------------------------------------

def test_a_lines_list(api, net):
    site = net["site"]["id"]
    _record(api, "198.51.100.26", site_id=site, interface_id=net["nic"]["id"], description="web")
    line = _line(api, net, carrier="ISP One", public_addresses=["198.51.100.25", "198.51.100.26"])
    # at the site: it moved, with its machine and its note
    moved = next(a for a in _all(api) if a["address"] == "198.51.100.26")
    assert (moved["uplink_id"], moved["interface_id"], moved["description"]) == (line["id"], net["nic"]["id"], "web")
    assert line["public_address"] == "198.51.100.25"  # what the router has comes first
    # a save sends them back, or doesn't name them: nothing changes
    before = _all(api)
    assert _line(api, net, public_addresses=line["public_addresses"])["id"] == line["id"]
    _line(api, net, carrier="ISP One")
    _line(api, net, carrier="ISP One", public_addresses=None)
    assert [(a["id"], a["interface_id"], a["description"]) for a in _all(api)] == [
        (a["id"], a["interface_id"], a["description"]) for a in before
    ]
    # on another line of the site
    r = _line(api, net, 1, 409, public_addresses=["198.51.100.26"])
    assert (r["code"], r["params"]) == ("public_address_on_line", {"address": "198.51.100.26", "line": "ISP One"})
    # taken off = deleted
    assert _line(api, net, public_addresses=["198.51.100.26"])["public_addresses"] == ["198.51.100.26"]
    assert _line(api, net, public_addresses=[])["public_address"] is None
    assert _all(api) == []


def test_a_line_with_no_carrier_is_called_by_its_port(api, net):
    _line(api, net, public_addresses=["198.51.100.25"])
    assert _line(api, net, 1, 409, public_addresses=["198.51.100.25"])["params"]["line"] == "gw-a Port 1"


# ---------------------------------------------------------------------
#  The list of an interface or a VIP
# ---------------------------------------------------------------------

@pytest.fixture(params=["interface", "vip"])
def machine(request, api, net):
    """The same rules for both: (its path, its field on a record)."""
    if request.param == "interface":
        return f"/api/interfaces/{net['nic']['id']}", "interface_id", net["nic"]["id"]
    vip = _vip(api, net["lan"])
    return f"/api/vips/{vip['id']}", "vip_id", vip["id"]


def test_a_machines_list(api, net, machine):
    path, field, machine_id = machine
    line = _line(api, net, public_addresses=[SUBNET])
    free = _record(api, "203.0.113.8", site_id=net["site"]["id"], description="spare")
    # at the site on nobody: assigned; not recorded: on the line whose subnet has it, else at the site
    got = _put(api, path, public_addresses=["203.0.113.8", "198.51.100.26", "192.0.2.7"])
    assert got["public_addresses"] == ["192.0.2.7", "198.51.100.26", "203.0.113.8"]
    assert api.c.get(path).json()["public_addresses"] == got["public_addresses"]
    rows = {a["address"]: a for a in _all(api)}
    assert (rows["203.0.113.8"]["id"], rows["203.0.113.8"]["description"]) == (free["id"], "spare")
    assert (rows["198.51.100.26"]["uplink_id"], rows["198.51.100.26"]["site_id"]) == (line["id"], None)
    assert (rows["192.0.2.7"]["uplink_id"], rows["192.0.2.7"]["site_id"]) == (None, net["site"]["id"])
    assert {rows[a][field] for a in got["public_addresses"]} == {machine_id}
    # omitted and null keep
    assert _put(api, path)["public_addresses"] == got["public_addresses"]
    assert _put(api, path, public_addresses=None)["public_addresses"] == got["public_addresses"]
    # taken off: recorded, on nobody
    assert _put(api, path, public_addresses=["192.0.2.7"])["public_addresses"] == ["192.0.2.7"]
    rows = {a["address"]: a for a in _all(api)}
    assert len(rows) == 4 and rows["203.0.113.8"][field] is None and rows["198.51.100.26"]["uplink_id"] == line["id"]


def test_an_address_is_not_taken_from_another_machine(api, net):
    other = api.interface(api.host("vm-mail")["id"], "eth0", network_id=net["lan"]["id"], public_addresses=["198.51.100.25"])
    vip = _vip(api, net["lan"], public_addresses=["198.51.100.26"])
    r = _nic(api, net, 409, public_addresses=["198.51.100.25"])
    assert (r["code"], r["params"]) == (
        "public_address_on_interface", {"address": "198.51.100.25", "host": "vm-mail", "interface": "eth0"}
    )
    r = _nic(api, net, 409, public_addresses=["198.51.100.26"])
    assert (r["code"], r["params"]) == ("public_address_on_vip", {"address": "198.51.100.26", "vip": "vip-web"})
    assert _put(api, f"/api/vips/{vip['id']}", 409, public_addresses=["198.51.100.25"])["code"] == "public_address_on_interface"
    # the address's own endpoint moves it
    a = next(a for a in _all(api) if a["address"] == "198.51.100.25")
    assert a["interface_id"] == other["id"]
    _put(api, f"/api/public-addresses/{a['id']}", interface_id=net["nic"]["id"])
    assert _nic(api, net)["public_addresses"] == ["198.51.100.25"]


def test_two_lines_that_could_have_it_leave_it_at_the_site(api, net):
    _line(api, net, 0, public_addresses=[SUBNET])
    _line(api, net, 1, public_addresses=["198.51.100.0/24"])
    _nic(api, net, public_addresses=["198.51.100.26"])
    assert next(a for a in _all(api) if a["interface_id"])["site_id"] == net["site"]["id"]


def test_with_no_site_there_is_nowhere_to_record_it(api, net):
    host = api.host("vps-a")
    body = {"host_id": host["id"], "name": "eth0", "public_addresses": ["203.0.113.8"]}
    r = api.c.post("/api/interfaces", json=body)
    assert (r.status_code, r.json()["code"]) == (422, "public_address_no_site")
    assert api.c.get("/api/interfaces").json() == [_nic(api, net)]  # nothing half-saved
    nic = api.interface(host["id"], "eth0")
    # the address's own endpoint says the site, and that places the host
    a = _record(api, "203.0.113.8", site_id=net["other"]["id"], interface_id=nic["id"])
    path = f"/api/interfaces/{nic['id']}"
    assert _put(api, path, public_addresses=["203.0.113.8", "203.0.113.9"])["public_addresses"] == ["203.0.113.8", "203.0.113.9"]
    assert set(_values(api, site_id=net["other"]["id"])) == {"203.0.113.8", "203.0.113.9"}
    assert a["derived_site_id"] == net["other"]["id"]


def test_a_bond_has_it_on_its_own_interface(api, net):
    """A member keeps what it had, like its own IP, and gets nothing new."""
    nics = [api.interface(net["host"]["id"], f"eth{n}") for n in (1, 2)]
    _record(api, "203.0.113.8", site_id=net["site"]["id"], interface_id=nics[0]["id"])
    bond = api.bond(name="bond0", mode="lacp", member_ids=[n["id"] for n in nics], host_id=net["host"]["id"])
    member = f"/api/interfaces/{nics[0]['id']}"
    assert _put(api, member, public_addresses=["203.0.113.8"])["public_addresses"] == ["203.0.113.8"]
    assert _put(api, member, 422, public_addresses=["203.0.113.9"])["code"] == "public_address_on_bond_member"
    r = _record(api, "203.0.113.9", 422, site_id=net["site"]["id"], interface_id=nics[1]["id"])
    assert r["code"] == "public_address_on_bond_member"
    device = next(i for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"] == bond["id"])
    assert _put(api, f"/api/interfaces/{device['id']}", public_addresses=["203.0.113.9"])["public_addresses"] == ["203.0.113.9"]
    before = api.c.get("/api/export").json()
    r = api.c.post("/api/import", json=before)
    assert r.status_code == 200 and r.json()["warnings"] == [], r.text
    assert api.c.get("/api/export").json()["public_addresses"] == before["public_addresses"]


# ---------------------------------------------------------------------
#  One owner
# ---------------------------------------------------------------------

@pytest.fixture
def dmz(api, net):
    """The public subnet, registered as a network of the same site."""
    return api.network(net["site"]["id"], SUBNET)


def _addresses(api, network) -> dict[str, dict]:
    r = api.c.get(f"/api/networks/{network['id']}/addresses")
    assert r.status_code == 200, r.text
    rows = r.json()
    rows = rows if isinstance(rows, list) else rows["addresses"]
    assert len({a["ip"] for a in rows}) == len(rows), "an address is listed twice"
    return {a["ip"]: a for a in rows}


def _used(api, network) -> int:
    return next(u for u in api.c.get("/api/networks/usage").json() if u["network_id"] == network["id"])["used"]


def test_a_recorded_ip_is_a_used_address(api, net, dmz):
    empty = _used(api, dmz)
    a = _record(api, "198.51.100.25", site_id=net["site"]["id"])
    _record(api, "198.51.100.26", site_id=net["other"]["id"])  # another site's: not in this network
    _record(api, "198.51.100.28/30", site_id=net["site"]["id"])  # a subnet is no address
    row = _addresses(api, dmz)["198.51.100.25"]
    assert (row["kind"], row["public_address_id"]) == ("reservation", a["id"])
    assert _used(api, dmz) == empty + 1
    assert api.c.get(f"/api/networks/{dmz['id']}/next-ip").json()["ip"] == "198.51.100.26"
    # on nobody and on no line: whoever takes it as its own IP gets it, and it is still one address
    nic = api.interface(net["host"]["id"], "eth1", network_id=dmz["id"], ip="198.51.100.25")
    assert nic["public_addresses"] == ["198.51.100.25"]
    row = _addresses(api, dmz)["198.51.100.25"]
    assert (row["kind"], row["public_address_id"], _used(api, dmz)) == ("host", a["id"], empty + 1)


def test_a_machines_public_address_is_its_own_ip_in_both_orders(api, net, dmz):
    nic = api.interface(net["host"]["id"], "eth1", network_id=dmz["id"], ip="198.51.100.25")
    path = f"/api/interfaces/{nic['id']}"
    assert _put(api, path, public_addresses=["198.51.100.25"])["public_addresses"] == ["198.51.100.25"]
    assert _put(api, path, ip="198.51.100.26", public_addresses=["198.51.100.25", "198.51.100.26"])["ip"] == "198.51.100.26"
    assert _put(api, path, ip="198.51.100.25")["ip"] == "198.51.100.25"
    # another machine: refused, whichever of the two is second
    r = api.c.post("/api/vips", json={"hostname": "vip-a", "network_id": dmz["id"], "ip": "198.51.100.26"})
    assert (r.status_code, r.json()["code"], r.json()["params"]) == (409, "ip_used_by_public_address", {"ip": "198.51.100.26"})
    _vip(api, dmz, "vip-b", "198.51.100.27")
    assert _nic(api, net, 409, public_addresses=["198.51.100.27"])["code"] == "ip_used_by_vip"
    r = _record(api, "198.51.100.27", 409, site_id=net["site"]["id"], interface_id=nic["id"])
    assert r["code"] == "ip_used_by_vip"
    r = api.c.post("/api/reservations", json={"network_id": dmz["id"], "ip": "198.51.100.26", "note": "spare"})
    assert (r.status_code, r.json()["code"]) == (409, "ip_used_by_public_address")
    r = _record(api, "198.51.100.25", 409, uplink_id=_line(api, net)["id"])
    assert r["code"] == "public_address_at_site"


def test_its_own_ip_stays_its_public_address(api, net, dmz):
    """One fact: it can't be the interface's IP and somebody else's."""
    _record(api, "198.51.100.25", site_id=net["site"]["id"])
    nic = api.interface(net["host"]["id"], "eth1", network_id=dmz["id"], ip="198.51.100.25")
    assert _put(api, f"/api/interfaces/{nic['id']}", public_addresses=[])["public_addresses"] == ["198.51.100.25"]
    r = _put(api, f"/api/public-addresses/{_all(api)[0]['id']}", 409, interface_id=net["nic"]["id"])
    assert r["code"] == "ip_used_by_interface"


def test_a_bond_member_given_a_recorded_ip_does_not_take_the_address(api, net, dmz):
    """It is the bond's own interface that has one, however it gets it."""
    nics = [api.interface(net["host"]["id"], f"eth{n}", network_id=dmz["id"]) for n in (1, 2)]
    bond = api.bond(name="bond0", mode="lacp", member_ids=[n["id"] for n in nics], host_id=net["host"]["id"])
    _record(api, "198.51.100.25", site_id=net["site"]["id"])
    r = _put(api, f"/api/interfaces/{nics[0]['id']}", 422, ip="198.51.100.25")
    assert r["code"] == "public_address_on_bond_member"
    assert [a["interface_id"] for a in _all(api)] == [None]
    device = next(i for i in api.c.get("/api/interfaces").json() if i["represents_bond_id"] == bond["id"])
    _put(api, f"/api/interfaces/{device['id']}", network_id=dmz["id"], ip="198.51.100.25")
    assert [a["interface_id"] for a in _all(api)] == [device["id"]]


def test_a_lines_address_belongs_to_its_router(api, net, dmz):
    _line(api, net, public_addresses=["198.51.100.25"])
    row = _addresses(api, dmz)["198.51.100.25"]
    assert row["kind"] == "appliance"
    r = api.c.post("/api/interfaces", json={"host_id": net["host"]["id"], "name": "eth1", "network_id": dmz["id"], "ip": "198.51.100.25"})
    assert (r.status_code, r.json()["code"]) == (409, "ip_used_by_public_address")
    used = _used(api, dmz)
    _put(api, f"/api/appliances/{net['gw']['id']}", management_network_id=dmz["id"], management_ip="198.51.100.25")
    assert _used(api, dmz) == used
    # the machine that names it in the same request gets it
    _put(api, f"/api/appliances/{net['gw']['id']}", management_network_id=None, management_ip=None)
    nic = api.interface(
        net["host"]["id"], "eth1", network_id=dmz["id"], ip="198.51.100.25", public_addresses=["198.51.100.25"]
    )
    assert nic["public_addresses"] == ["198.51.100.25"] and _addresses(api, dmz)["198.51.100.25"]["kind"] == "host"


@pytest.mark.parametrize("line_first", [True, False])
def test_a_router_pairs_vip_has_its_lines_address(api, net, dmz, line_first):
    fw = api._post("/api/appliances", {
        "site_id": net["site"]["id"], "name": "fw-a", "kind": "router", "virtual": True,
        "addresses": [{"network_id": dmz["id"], "ip": "198.51.100.27"}]})
    wan = api._post(f"/api/appliances/{fw['id']}/ports", {"role": "wan"})

    def line():
        _put(api, f"/api/appliances/{fw['id']}/ports/{wan['id']}/uplink", kind="fiber", public_addresses=["198.51.100.25", "198.51.100.27"])

    if line_first:
        line()
    _vip(api, dmz, "vip-fw", "198.51.100.25", appliance_ids=[fw["id"]])
    if not line_first:
        line()
    assert _used(api, dmz) == 2 and set(_addresses(api, dmz)) >= {"198.51.100.25", "198.51.100.27"}


def test_a_reservation_is_used_up(api, net, dmz):
    api._post("/api/reservations", {"network_id": dmz["id"], "ip": "198.51.100.25", "note": "for web"})
    _record(api, "198.51.100.25", site_id=net["site"]["id"])
    assert api.c.get("/api/reservations", params={"network_id": dmz["id"]}).json() == []
    assert _used(api, dmz) == 1


def test_a_networks_own_addresses_are_accepted_and_counted_once(api, net):
    dmz = api.network(net["site"]["id"], SUBNET, gateway="198.51.100.30")
    before, used = _addresses(api, dmz), _used(api, dmz)
    for ip in ("198.51.100.24", "198.51.100.30", "198.51.100.31"):
        _record(api, ip, site_id=net["site"]["id"])
        assert _addresses(api, dmz).get(ip, {}).get("kind") == before.get(ip, {}).get("kind")
    assert _used(api, dmz) == used


# ---------------------------------------------------------------------
#  The single fields of before
# ---------------------------------------------------------------------

@pytest.mark.parametrize("body", [{}, {"public_address": None}, {"public_address": ""}, {"public_address": "198.51.100.25"}])
def test_an_old_client_that_saves_a_line_deletes_nothing(api, net, body):
    _line(api, net, public_addresses=["198.51.100.25", "198.51.100.26"])
    before = _all(api)
    assert len(_line(api, net, carrier="ISP One", **body)["public_addresses"]) == 2
    assert [a["id"] for a in _all(api)] == [a["id"] for a in before]


@pytest.mark.parametrize("body", [{}, {"public_subnet": None}, {"public_subnet": ""}, {"public_subnet": "198.51.100.25"}])
def test_an_old_client_that_saves_a_site_deletes_nothing(api, net, body):
    _line(api, net, public_addresses=["198.51.100.25"])
    site = _put(api, f"/api/sites/{net['site']['id']}", name="site-a2", **body)
    assert (site["name"], site["public_addresses"]) == ("site-a2", ["198.51.100.25"])


def test_the_old_field_of_a_line(api, net):
    # none recorded: recorded, a subnet with an IP in it as the two
    assert _line(api, net, public_address="198.51.100.25/30")["public_addresses"] == ["198.51.100.24/30", "198.51.100.25"]
    r = _line(api, net, 0, 409, public_address="203.0.113.8")
    assert (r["code"], r["params"]) == ("public_address_use_list", {"field": "public_address"})
    # one recorded, no machine has it: it takes the value
    _line(api, net, public_addresses=["198.51.100.25"])
    row = _all(api)[0]
    assert _line(api, net, public_address="203.0.113.8")["public_address"] == "203.0.113.8"
    assert [a["id"] for a in _all(api)] == [row["id"]]
    # a machine has it
    _nic(api, net, public_addresses=["203.0.113.8"])
    assert _line(api, net, 0, 409, public_address="203.0.113.9")["code"] == "public_address_use_list"
    # recorded at the site on no line: it moves here
    _line(api, net, public_addresses=[])
    a = _record(api, "192.0.2.7", site_id=net["site"]["id"])
    assert _line(api, net, public_address="192.0.2.7")["id"] == api.c.get(f"/api/public-addresses/{a['id']}").json()["uplink_id"]
    # on another line: refused, as in the list
    r = _line(api, net, 1, 409, public_address="192.0.2.7")
    assert (r["code"], r["params"]["address"]) == ("public_address_on_line", "192.0.2.7")
    assert _line(api, net, 0, 422, public_address="gateway")["detail"][0]["type"] == "uplink_address_invalid"


def test_the_old_field_of_a_site(api, net):
    path = f"/api/sites/{net['site']['id']}"
    created = api._post("/api/sites", {"name": "site-c", "public_subnet": "203.0.113.8/32"})
    assert created["public_addresses"] == ["203.0.113.8"]
    # what a line has is the line's: the site's own value comes next to it, and it is that one a new value replaces
    _line(api, net, public_addresses=["203.0.113.8"])
    line = _all(api)[0]
    for value in ("198.51.100.25", "198.51.100.26"):
        assert sorted(_put(api, path, public_subnet=value)["public_addresses"]) == [value, "203.0.113.8"]
    assert line in _all(api)
    _record(api, "192.0.2.7", site_id=net["site"]["id"])
    r = _put(api, path, 409, public_subnet="198.51.100.27")
    assert (r["code"], r["params"]) == ("public_address_use_list", {"field": "public_subnet"})


# ---------------------------------------------------------------------
#  Scope
# ---------------------------------------------------------------------

def test_nothing_of_another_account_is_reachable(api, net, make_client):
    vip = _vip(api, net["lan"])["id"]
    theirs = {
        "site_id": net["site"]["id"], "uplink_id": _line(api, net)["id"], "interface_id": net["nic"]["id"], "vip_id": vip,
    }
    a = _record(api, "198.51.100.25", site_id=net["site"]["id"])
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    mine = Api(bob)
    site = mine.site("site-b")["id"]
    assert _all(mine) == []
    assert bob.get("/api/public-addresses", params={"site_id": theirs["site_id"]}).status_code == 404
    own = _record(mine, "198.51.100.25", site_id=site)
    path = f"/api/public-addresses/{own['id']}"
    for field, value in theirs.items():
        code = {"site_id": "site", "uplink_id": "uplink", "interface_id": "interface", "vip_id": "vip"}[field] + "_not_found"
        place = {} if field in ("site_id", "uplink_id") else {"site_id": site}
        assert _record(mine, "198.51.100.26", 404, **place, **{field: value})["code"] == code
        assert _put(mine, path, 404, **{field: value})["code"] == code
    for r in (bob.get, bob.delete, lambda p: bob.put(p, json={"description": "x"})):
        assert r(f"/api/public-addresses/{a['id']}").status_code == 404


# ---------------------------------------------------------------------
#  Documents
# ---------------------------------------------------------------------

def _import(api, doc) -> dict:
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    return r.json()


def test_an_export_comes_back_the_same(api, net):
    _line(api, net, 0, public_addresses=[SUBNET, "198.51.100.25"])
    _line(api, net, 1, public_addresses=["2001:db8::/48"])
    _nic(api, net, public_addresses=["198.51.100.26"])
    _vip(api, net["lan"], public_addresses=["203.0.113.8"])
    _record(api, "203.0.113.9", site_id=net["other"]["id"], description="spare")
    doc = api.c.get("/api/export").json()
    assert not any("public_subnet" in s for s in doc["sites"]) and not any("public_address" in u for u in doc["uplinks"])
    result = _import(api, doc)
    assert (result["imported"]["public_addresses"], result["warnings"]) == (6, [])
    again = api.c.get("/api/export").json()
    key = lambda a: (a["address"], a["description"] or "")
    assert sorted(again["public_addresses"], key=key) == sorted(doc["public_addresses"], key=key)
    assert {k: v for k, v in again.items() if k not in ("public_addresses", "exported_at")} == {
        k: v for k, v in doc.items() if k not in ("public_addresses", "exported_at")
    }


@pytest.mark.parametrize("field,code", [
    ("uplink_ref", "import_uplink_ref_not_found"), ("vip_ref", "import_vip_ref_not_found"),
])
def test_a_ref_to_nothing_refuses_the_document(api, net, field, code):
    _record(api, "203.0.113.9", site_id=net["site"]["id"])
    doc = api.c.get("/api/export").json()
    row = doc["public_addresses"][0]
    row[field] = "x_9"
    if field == "uplink_ref":
        row["site_ref"] = None
    r = api.c.post("/api/import", json=doc)
    assert (r.status_code, r.json()["code"]) == (422, code), r.text
    assert _values(api) == ["203.0.113.9"]


# What was typed before #610: (the site's `public_subnet`, its two lines' `public_address`).
OLD = [
    ("198.51.100.24/30", (None, None)),
    ("198.51.100.25/30", ("198.51.100.25", None)),
    ("198.51.100.25", ("198.51.100.25", "203.0.113.8")),
    ("198.51.100.24/30", ("198.51.100.25/30", None)),
    ("198.51.100.0/24", ("198.51.100.25", "198.51.100.129")),
    ("198.51.100.25", ("198.51.100.0/24", "203.0.113.8")),
    ("2001:DB8:0::1/48", ("2001:db8::1", None)),
    ("10.0.0.1", ("192.0.2.7/32", None)),
    ("not-an-address", ("behind the modem", "not-an-address")),
    (" 198.51.100.25 ", ("", None)),
]


def _migration():
    path = next((pathlib.Path(__file__).parent.parent / "alembic" / "versions").glob("*f2a8c6e0b471*.py"))
    spec = importlib.util.spec_from_file_location("migration_610", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("subnet,lines", OLD)
def test_an_older_document_is_read_like_the_upgrade_reads_the_database(api, net, subnet, lines):
    """The migration has its own copy of the rules: on the same values the
    two leave the same rows."""
    import sqlalchemy as sa

    for n in (0, 1):
        _line(api, net, n, carrier=f"ISP {n}")
    doc = api.c.get("/api/export").json()
    doc.pop("public_addresses")
    next(s for s in doc["sites"] if s["name"] == "site-a")["public_subnet"] = subnet
    for u in doc["uplinks"]:
        u.pop("_ref")
        u["public_address"] = lines[int(u["carrier"][-1])]
    result = _import(api, doc)
    carrier = {}
    for a in api.c.get("/api/appliances/overview").json():
        for p in a["ports"]:
            if p["uplink"]:
                carrier[p["uplink"]["id"]] = p["uplink"]["carrier"]
    imported = sorted((a["address"], carrier.get(a["uplink_id"], "site")) for a in _all(api))
    assert len(result["warnings"]) == (3 if subnet == "not-an-address" else 0)

    m = _migration()
    engine = sa.create_engine("sqlite://")
    with engine.connect() as con:
        for ddl in (
            "site (id, user_id, tenant_id, created_by_token_id, public_subnet, updated_at)",
            "uplink (id, port_id, interface_id, user_id, tenant_id, created_by_token_id, public_address, updated_at)",
            "public_address (id, address, description, site_id, uplink_id, interface_id, vip_id, user_id, tenant_id,"
            " created_by_token_id, created_at, updated_at)",
            "appliance_port (id, appliance_id)", "network_appliance (id, site_id)",
            "interface (id, host_id, network_id)", "network (id, site_id, kind)", "overlay (id, network_id)",
        ):
            con.execute(sa.text(f"CREATE TABLE {ddl}"))
        site_id, gw_id = m.uuid4(), m.uuid4()
        con.execute(sa.insert(m.site).values(id=site_id, public_subnet=subnet))
        con.execute(sa.insert(m.network_appliance).values(id=gw_id, site_id=site_id))
        names = {}
        for n, value in enumerate(lines):
            port_id, line_id = m.uuid4(), m.uuid4()
            names[line_id] = f"ISP {n}"
            con.execute(sa.insert(m.appliance_port).values(id=port_id, appliance_id=gw_id))
            con.execute(sa.insert(m.uplink).values(id=line_id, port_id=port_id, public_address=value))
        from alembic.migration import MigrationContext
        from alembic.operations import Operations

        with Operations.context(MigrationContext.configure(con)):
            m._move_values(con)
        moved = sorted((r.address, names.get(r.uplink_id, "site")) for r in con.execute(sa.select(m.public_address)))
    assert imported == moved

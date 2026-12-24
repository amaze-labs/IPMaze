"""DHCP as a first-class addressing mode (#134).

`Interface.addressing` finally separates the three things a NULL `ip` used to
mean at once: an address we own (`static`), one a DHCP server hands out
(`dhcp`), and no address at all (`none`, the #67 bridge member / trunk port).
"""

import pytest


@pytest.fixture
def net(api):
    site = api.site()
    return api.network(site["id"], subnet="10.0.0.0/24", gateway="10.0.0.1")


def _iface(api, host_id, name="eth0", **kw):
    return api.c.post(
        "/api/interfaces", json={"host_id": host_id, "name": name, **kw}
    )


# ---------------------------------------------------------------------
# The three states
# ---------------------------------------------------------------------

def test_an_interface_can_be_recorded_as_dhcp(api, net):
    h = api.host("node01")
    r = _iface(api, h["id"], network_id=net["id"], addressing="dhcp")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["addressing"] == "dhcp"
    assert body["ip"] is None and body["network_id"] == net["id"]
    # …and reads back as such, which is the whole point over a bare NULL.
    got = api.c.get(f"/api/interfaces/{body['id']}").json()
    assert got["addressing"] == "dhcp"


def test_dhcp_requires_a_network(api):
    h = api.host("node01")
    r = _iface(api, h["id"], addressing="dhcp")
    assert r.status_code == 422
    assert "must be on a network" in r.json()["detail"]


def test_dhcp_refuses_a_static_ip(api, net):
    h = api.host("node01")
    r = _iface(api, h["id"], network_id=net["id"], ip="10.0.0.5", addressing="dhcp")
    assert r.status_code == 422
    assert "cannot carry a static IP" in r.json()["detail"]


def test_none_refuses_an_ip(api, net):
    h = api.host("node01")
    r = _iface(api, h["id"], network_id=net["id"], ip="10.0.0.5", addressing="none")
    assert r.status_code == 422
    assert "no addressing cannot carry an IP" in r.json()["detail"]


def test_many_dhcp_clients_share_one_network(api, net):
    """`uq_interface_network_ip` exempts them — NULL is distinct — which is
    what makes a subnet full of DHCP hosts recordable at all."""
    for n in range(3):
        h = api.host(f"node{n:02d}")
        r = _iface(api, h["id"], network_id=net["id"], addressing="dhcp")
        assert r.status_code == 201, r.text


# ---------------------------------------------------------------------
# Inference: clients written before the field keep working
# ---------------------------------------------------------------------

def test_an_ip_without_addressing_is_static(api, net):
    h = api.host("node01")
    r = _iface(api, h["id"], network_id=net["id"], ip="10.0.0.5")
    assert r.json()["addressing"] == "static"


def test_no_ip_without_addressing_is_none(api, net):
    """What an IP-less row always meant (#67). Defaulting it to `static`
    would have re-created the ambiguity this field exists to remove."""
    h = api.host("node01")
    r = _iface(api, h["id"], network_id=net["id"])
    assert r.json()["addressing"] == "none"


def test_setting_an_ip_promotes_an_addressless_interface(api, net):
    h = api.host("node01")
    i = _iface(api, h["id"], network_id=net["id"]).json()
    r = api.c.put(f"/api/interfaces/{i['id']}", json={"ip": "10.0.0.5"})
    assert r.status_code == 200, r.text
    assert r.json()["addressing"] == "static"


def test_clearing_an_ip_makes_a_static_interface_addressless(api, net):
    h = api.host("node01")
    i = _iface(api, h["id"], network_id=net["id"], ip="10.0.0.5").json()
    r = api.c.put(f"/api/interfaces/{i['id']}", json={"ip": None})
    assert r.status_code == 200, r.text
    assert r.json()["addressing"] == "none"


def test_an_unrelated_update_leaves_dhcp_alone(api, net):
    """Inference keys off the IP being touched. A rename must not silently
    turn a DHCP client into an addressless NIC."""
    h = api.host("node01")
    i = _iface(api, h["id"], network_id=net["id"], addressing="dhcp").json()
    r = api.c.put(f"/api/interfaces/{i['id']}", json={"name": "eth1"})
    assert r.status_code == 200, r.text
    assert r.json()["addressing"] == "dhcp"


def test_giving_a_dhcp_interface_an_ip_is_refused_not_inferred(api, net):
    """Leaving DHCP is a decision, so it must be stated — never a side effect
    of writing an address."""
    h = api.host("node01")
    i = _iface(api, h["id"], network_id=net["id"], addressing="dhcp").json()
    r = api.c.put(f"/api/interfaces/{i['id']}", json={"ip": "10.0.0.5"})
    assert r.status_code == 422
    assert "cannot carry a static IP" in r.json()["detail"]
    r = api.c.put(
        f"/api/interfaces/{i['id']}",
        json={"ip": "10.0.0.5", "addressing": "static"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["addressing"] == "static"


# ---------------------------------------------------------------------
# A DHCP host is a first-class citizen
# ---------------------------------------------------------------------

def test_a_dhcp_interface_can_be_cabled_to_a_switch_port(api, net):
    """True before this change too — pinned so it stays true, since being
    unable to cable a DHCP host is what started #134."""
    site_id = api.c.get(f"/api/networks/{net['id']}").json()["site_id"]
    sw = api.appliance(site_id, name="switch01", kind="switch", ports=2)
    h = api.host("node01")
    i = _iface(api, h["id"], network_id=net["id"], addressing="dhcp").json()
    port = api.c.get(f"/api/appliances/{sw['id']}").json()["ports"][0]
    r = api.c.post(
        f"/api/appliances/{sw['id']}/ports/{port['id']}/link",
        json={"peer_interface_id": i["id"]},
    )
    assert r.status_code == 201, r.text


def test_a_dhcp_host_keeps_its_site_in_the_topology(api, net):
    """Site attribution walks network_id, never the IP — so an address we do
    not own costs the host nothing."""
    h = api.host("node01")
    _iface(api, h["id"], network_id=net["id"], addressing="dhcp")
    topo = api.c.get("/api/topology").json()
    ids = {n["id"] for n in topo["nodes"]}
    assert f"host:{h['id']}" in ids, sorted(ids)


# ---------------------------------------------------------------------
# next-ip stops handing out the DHCP pool
# ---------------------------------------------------------------------

def test_next_ip_skips_the_dhcp_pool(api):
    site = api.site()
    n = api.network(
        site["id"], subnet="10.1.0.0/24", gateway="10.1.0.1",
        dhcp_start="10.1.0.2", dhcp_end="10.1.0.200",
    )
    r = api.c.get(f"/api/networks/{n['id']}/next-ip")
    assert r.status_code == 200, r.text
    assert r.json()["ip"] == "10.1.0.201"


def test_next_ip_409s_when_only_the_pool_is_left(api):
    site = api.site()
    n = api.network(
        site["id"], subnet="10.2.0.0/29", gateway="10.2.0.1",
        dhcp_start="10.2.0.2", dhcp_end="10.2.0.6",
    )
    r = api.c.get(f"/api/networks/{n['id']}/next-ip")
    assert r.status_code == 409, r.text


# ---------------------------------------------------------------------
# Export / import
# ---------------------------------------------------------------------

def _import_as(make_client, doc, username="carol"):
    from tests.conftest import login, register

    other = make_client()
    register(other, username)
    login(other, username)
    return other, other.post("/api/import", json=doc)


def test_round_trip_preserves_addressing(api, make_client, net):
    h = api.host("node01")
    _iface(api, h["id"], "eth0", network_id=net["id"], addressing="dhcp")
    _iface(api, h["id"], "eth1", network_id=net["id"], ip="10.0.0.5")
    _iface(api, h["id"], "eth2")

    doc = api.c.get("/api/export").json()
    other, r = _import_as(make_client, doc)
    assert r.status_code == 200, r.text
    got = {i["name"]: i["addressing"] for i in other.get("/api/interfaces").json()}
    assert got == {"eth0": "dhcp", "eth1": "static", "eth2": "none"}


def test_a_backup_without_the_field_still_imports(api, make_client, net):
    """Older documents carry no `addressing`; each row gets the meaning its
    IP already implied."""
    h = api.host("node01")
    _iface(api, h["id"], "eth0", network_id=net["id"], ip="10.0.0.5")
    _iface(api, h["id"], "eth1", network_id=net["id"])

    doc = api.c.get("/api/export").json()
    for i in doc["interfaces"]:
        i.pop("addressing", None)

    other, r = _import_as(make_client, doc)
    assert r.status_code == 200, r.text
    got = {i["name"]: i["addressing"] for i in other.get("/api/interfaces").json()}
    assert got == {"eth0": "static", "eth1": "none"}


def test_import_rejects_a_dhcp_interface_carrying_an_ip(api, make_client, net):
    h = api.host("node01")
    _iface(api, h["id"], "eth0", network_id=net["id"], ip="10.0.0.5")
    doc = api.c.get("/api/export").json()
    doc["interfaces"][0]["addressing"] = "dhcp"
    _, r = _import_as(make_client, doc)
    assert r.status_code == 422
    assert "cannot carry a static IP" in r.json()["detail"]


# ---------------------------------------------------------------------
# `reserved`: on DHCP, always with the same address (#607)
# ---------------------------------------------------------------------

@pytest.fixture
def pool_net(api):
    return api.network(
        api.site("site-b")["id"], subnet="10.20.0.0/24", gateway="10.20.0.1",
        dhcp_start="10.20.0.100", dhcp_end="10.20.0.200",
    )


def _reserved(api, net, ip="10.20.0.110", host="ws-01", **kw):
    h = api.host(host)
    r = _iface(api, h["id"], network_id=net["id"], ip=ip, addressing="reserved", **kw)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.mark.parametrize("ip", ["10.20.0.110", "10.20.0.21"])
def test_a_reservation_keeps_its_address_in_the_pool_or_outside(api, pool_net, ip):
    i = _reserved(api, pool_net, ip)
    got = api.c.get(f"/api/interfaces/{i['id']}").json()
    assert (got["addressing"], got["ip"], got["mac"]) == ("reserved", ip, None)


def test_a_reservation_needs_no_recorded_pool(api, net):
    assert _reserved(api, net, "10.0.0.5")["addressing"] == "reserved"


@pytest.mark.parametrize("ip, network, code", [
    (None, True, "reserved_requires_ip"),
    ("", True, "reserved_requires_ip"),
    (None, False, "reserved_requires_network"),
    ("10.20.0.110", False, "reserved_requires_network"),
    ("10.20.0.1", True, None),
    ("10.99.0.5", True, None),
])
def test_a_reservation_refused(api, pool_net, ip, network, code):
    h = api.host("ws-01")
    body = {"network_id": pool_net["id"]} if network else {}
    r = _iface(api, h["id"], ip=ip, addressing="reserved", **body)
    assert r.status_code == 422, r.text
    # An IP without a network is refused by the model, before the placement.
    if code and not (ip and not network):
        assert r.json()["code"] == code


@pytest.mark.parametrize("first, second", [("reserved", "static"), ("static", "reserved"), ("reserved", "reserved")])
def test_a_reserved_address_is_taken_like_any_other(api, pool_net, first, second):
    a, b = api.host("ws-01"), api.host("ws-02")
    where = {"network_id": pool_net["id"], "ip": "10.20.0.110"}
    assert _iface(api, a["id"], addressing=first, **where).status_code == 201
    assert _iface(api, b["id"], addressing=second, **where).status_code == 409


def test_a_reservation_uses_up_an_address_kept_for_later(api, pool_net):
    r = api.c.post("/api/reservations", json={"network_id": pool_net["id"], "ip": "10.20.0.21", "note": "printer"})
    assert r.status_code == 201, r.text
    _reserved(api, pool_net, "10.20.0.21")
    assert api.c.get("/api/reservations").json() == []


def test_a_new_address_or_name_keeps_the_reservation(api, pool_net):
    i = _reserved(api, pool_net)
    for body in ({"ip": "10.20.0.111"}, {"name": "eth1"}):
        r = api.c.put(f"/api/interfaces/{i['id']}", json=body)
        assert r.status_code == 200, r.text
        assert (r.json()["addressing"], r.json()["ip"]) == ("reserved", "10.20.0.111")


@pytest.mark.parametrize("body, code", [
    ({"ip": None}, "reserved_requires_ip"),
    ({"ip": None, "network_id": None}, "reserved_requires_network"),
])
def test_clearing_a_reserved_address_is_refused_not_inferred(api, pool_net, body, code):
    i = _reserved(api, pool_net)
    r = api.c.put(f"/api/interfaces/{i['id']}", json=body)
    assert (r.status_code, r.json()["code"]) == (422, code)
    got = api.c.get(f"/api/interfaces/{i['id']}").json()
    assert (got["ip"], got["addressing"], got["network_id"]) == ("10.20.0.110", "reserved", pool_net["id"])


def test_moving_between_static_reserved_and_dynamic(api, pool_net):
    h = api.host("ws-01")
    i = _iface(api, h["id"], network_id=pool_net["id"], ip="10.20.0.110").json()
    for body, ip in (
        ({"addressing": "reserved"}, "10.20.0.110"),
        ({"addressing": "dhcp", "ip": None}, None),
        ({"addressing": "reserved", "ip": "10.20.0.110"}, "10.20.0.110"),
        ({"addressing": "static"}, "10.20.0.110"),
    ):
        r = api.c.put(f"/api/interfaces/{i['id']}", json=body)
        assert r.status_code == 200, r.text
        assert (r.json()["addressing"], r.json()["ip"]) == (body["addressing"], ip)


def test_round_trip_preserves_a_reservation(api, make_client, pool_net):
    _reserved(api, pool_net)
    doc = api.c.get("/api/export").json()
    other, r = _import_as(make_client, doc)
    assert r.status_code == 200, r.text
    [got] = other.get("/api/interfaces").json()
    assert (got["addressing"], got["ip"]) == ("reserved", "10.20.0.110")


@pytest.mark.parametrize("cleared, code", [
    (("ip",), "import_reserved_requires_ip"),
    (("ip", "network_ref"), "import_reserved_requires_network"),
])
def test_import_refuses_a_reservation_without_its_address(api, make_client, pool_net, cleared, code):
    _reserved(api, pool_net)
    doc = api.c.get("/api/export").json()
    for key in cleared:
        doc["interfaces"][0][key] = None
    _, r = _import_as(make_client, doc)
    assert (r.status_code, r.json()["code"]) == (422, code)

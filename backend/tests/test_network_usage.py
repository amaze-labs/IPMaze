"""`/api/networks/usage` and `/api/networks/{id}/addresses` — the split view's
numbers. Both must agree with `next-ip`, which is the allocation oracle."""

from ipaddress import ip_address, ip_network

import pytest


def _enumerated_free(subnet, taken, pool=None):
    """Brute-force oracle: next-ip's own rule, spelled out. Walk every
    candidate (.hosts(), or the whole network on /31 and /32), skip what is
    taken (interfaces, VIPs, appliances, gateway) and what the pool owns."""
    net = ip_network(subnet)
    candidates = net if net.prefixlen >= 31 else net.hosts()
    taken = {int(ip_address(t)) for t in taken}
    lo, hi = (int(ip_address(pool[0])), int(ip_address(pool[1]))) if pool else (1, 0)
    return sum(1 for a in candidates if int(a) not in taken and not lo <= int(a) <= hi)


def _usage(api, network_id):
    r = api.c.get("/api/networks/usage")
    assert r.status_code == 200, r.text
    rows = {row["network_id"]: row for row in r.json()}
    assert network_id in rows
    return rows[network_id]


def _vip(api, network_id, ip, hostname="vip", **kw):
    return api._post("/api/vips", {"hostname": hostname, "ip": ip, "network_id": network_id, **kw})


def _cluster(api, name="k8s"):
    return api._post("/api/clusters", {"name": name})


def test_usage_matches_next_ip_on_a_populated_network(api):
    site = api.site()
    n = api.network(
        site["id"], subnet="10.20.0.0/24", gateway="10.20.0.1",
        dhcp_start="10.20.0.100", dhcp_end="10.20.0.200",
    )
    h = api.host("srv1")
    api.interface(h["id"], "eth0", network_id=n["id"], ip="10.20.0.10")
    api.interface(h["id"], "eth1", network_id=n["id"], ip="10.20.0.11")
    api.interface(h["id"], "wlan0", network_id=n["id"], addressing="dhcp")
    _vip(api, n["id"], "10.20.0.30")
    a = api.appliance(site["id"], name="sw1")
    r = api.c.put(
        f"/api/appliances/{a['id']}",
        json={"management_network_id": n["id"], "management_ip": "10.20.0.2"},
    )
    assert r.status_code == 200, r.text

    u = _usage(api, n["id"])
    assert u["usable"] == 254
    assert u["hosts"] == 2
    assert u["vips"] == 1
    assert u["appliances"] == 1
    assert u["gateway"] == 1
    assert u["reserved"] == 2
    assert u["dhcp_pool"] == 101
    assert u["dhcp_clients"] == 1
    # 254 usable - 2 hosts - 1 vip - 1 appliance - 1 gateway - 101 pool (none allocated)
    assert u["free"] == 148
    assert u["free"] == _enumerated_free(
        "10.20.0.0/24",
        {"10.20.0.10", "10.20.0.11", "10.20.0.30", "10.20.0.2", "10.20.0.1"},
        ("10.20.0.100", "10.20.0.200"),
    )
    nxt = api.c.get(f"/api/networks/{n['id']}/next-ip").json()["ip"]
    assert u["next_ip"] == nxt == "10.20.0.3"


def test_usage_free_is_zero_and_next_ip_null_when_only_the_pool_is_left(api):
    site = api.site()
    n = api.network(
        site["id"], subnet="10.21.0.0/29", gateway="10.21.0.1",
        dhcp_start="10.21.0.2", dhcp_end="10.21.0.6",
    )
    u = _usage(api, n["id"])
    assert u["usable"] == 6
    assert u["free"] == 0
    assert u["next_ip"] is None
    assert api.c.get(f"/api/networks/{n['id']}/next-ip").status_code == 409


def test_usage_pool_overlapping_an_allocated_address_is_not_double_counted(api):
    site = api.site()
    n = api.network(
        site["id"], subnet="10.22.0.0/24",
        dhcp_start="10.22.0.100", dhcp_end="10.22.0.200",
    )
    h = api.host("inpool")
    api.interface(h["id"], "eth0", network_id=n["id"], ip="10.22.0.150")
    u = _usage(api, n["id"])
    # 254 - 1 host - 100 pool addresses that are still free (101 - the host)
    assert u["free"] == 153
    assert u["free"] == _enumerated_free(
        "10.22.0.0/24", {"10.22.0.150"}, ("10.22.0.100", "10.22.0.200")
    )


def test_usage_gateway_owned_by_a_vip_counts_once(api):
    site = api.site()
    n = api.network(site["id"], subnet="10.23.0.0/24", gateway="10.23.0.1")
    h = api.host("router")
    # The gateway address is rejected for interfaces by validate_ip_in_network,
    # so the "router on the LAN" case is a VIP at the gateway address (CARP).
    # If POST /api/vips rejects it too, that is a bug in routers/vips.py to
    # fix in this task: a CARP VIP at the gateway is the normal HA setup.
    _vip(api, n["id"], "10.23.0.1", hostname="carp")
    # The VIP exemption does not leak to interfaces.
    r = api.c.post(
        "/api/interfaces",
        json={"host_id": h["id"], "name": "eth9", "network_id": n["id"], "ip": "10.23.0.1"},
    )
    assert r.status_code == 422, r.text
    api.interface(h["id"], "eth0", network_id=n["id"], ip="10.23.0.2")
    u = _usage(api, n["id"])
    assert u["vips"] == 1
    assert u["gateway"] == 0
    assert u["free"] == 254 - 1 - 1
    assert u["next_ip"] == "10.23.0.3"
    assert api.c.get(f"/api/networks/{n['id']}/next-ip").json()["ip"] == "10.23.0.3"


def test_usage_ignores_used_addresses_that_are_not_candidates(api):
    """An appliance management IP is only checked for containment, so it can
    sit on the network or broadcast address. Those are already out of
    `usable`; subtracting them again made `free` disagree with next-ip."""
    site = api.site()
    n = api.network(site["id"], subnet="10.30.0.0/24")
    for name, ip in (("sw-bcast", "10.30.0.255"), ("sw-net", "10.30.0.0")):
        a = api.appliance(site["id"], name=name)
        r = api.c.put(
            f"/api/appliances/{a['id']}",
            json={"management_network_id": n["id"], "management_ip": ip},
        )
        assert r.status_code == 200, r.text
    h = api.host("srv")
    api.interface(h["id"], "eth0", network_id=n["id"], ip="10.30.0.10")

    u = _usage(api, n["id"])
    assert u["appliances"] == 2
    assert u["free"] == 254 - 1
    assert u["free"] == _enumerated_free("10.30.0.0/24", {"10.30.0.10"})
    nxt = api.c.get(f"/api/networks/{n['id']}/next-ip").json()["ip"]
    assert u["next_ip"] == nxt == "10.30.0.1"


def test_usage_pool_on_the_network_address_is_clipped(api):
    """The DHCP range is only checked for containment: a pool starting on
    the network address must not count that address as leasable."""
    site = api.site()
    n = api.network(
        site["id"], subnet="10.31.0.0/24",
        dhcp_start="10.31.0.0", dhcp_end="10.31.0.99",
    )
    u = _usage(api, n["id"])
    assert u["dhcp_pool"] == 100
    assert u["free"] == _enumerated_free(
        "10.31.0.0/24", set(), ("10.31.0.0", "10.31.0.99")
    ) == 155
    assert u["next_ip"] == "10.31.0.100"


def test_usage_point_to_point(api):
    # Network.subnet is IPv4-only (NetworkBase._validate_subnet), so the
    # point-to-point cases are /31 (RFC 3021) and /32.
    site = api.site()
    p2p = api.network(site["id"], subnet="10.24.0.0/31")
    single = api.network(site["id"], subnet="10.24.1.7/32")
    u = _usage(api, p2p["id"])
    assert u["usable"] == 2 and u["reserved"] == 0 and u["free"] == 2
    assert u["next_ip"] == "10.24.0.0"
    u32 = _usage(api, single["id"])
    assert u32["usable"] == 1 and u32["reserved"] == 0 and u32["dhcp_pool"] == 0
    assert u32["free"] == 1
    assert u32["next_ip"] == "10.24.1.7"
    assert api.c.get(f"/api/networks/{single['id']}/next-ip").json()["ip"] == "10.24.1.7"


def test_usage_is_scoped_to_the_caller(api, make_client):
    site = api.site()
    n = api.network(site["id"], subnet="10.25.0.0/24")
    from tests.conftest import register, login
    other = make_client()
    register(other, "eve")
    login(other, "eve")
    r = other.get("/api/networks/usage")
    assert r.status_code == 200
    assert n["id"] not in {row["network_id"] for row in r.json()}

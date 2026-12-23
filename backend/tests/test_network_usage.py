"""`/api/networks/usage` and `/api/networks/{id}/addresses` — the split view's
numbers. Both must agree with `next-ip`, which is the allocation oracle."""

from ipaddress import ip_address, ip_network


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
    # #163: the pool still has 5 leases and no DHCP client: not full.
    assert u["dhcp_free"] == 5
    assert u["full"] is False


# ---------------------------------------------------------------------
# #163 — the DHCP pool is capacity, not usage
# ---------------------------------------------------------------------

def _pool_net(api, n_static=4):
    """/28 with gateway .1, pool .2-.10 (9 addresses), static range .11-.14
    filled by `n_static` hosts."""
    site = api.site()
    n = api.network(
        site["id"], subnet="10.40.0.0/28", gateway="10.40.0.1",
        dhcp_start="10.40.0.2", dhcp_end="10.40.0.10",
    )
    h = api.host("srv")
    for i in range(n_static):
        api.interface(h["id"], f"eth{i}", network_id=n["id"], ip=f"10.40.0.{11 + i}")
    return n, h


def _dhcp(api, host_id, network_id, count, prefix="wlan"):
    for i in range(count):
        api.interface(host_id, f"{prefix}{i}", network_id=network_id, addressing="dhcp")


def test_usage_pool_only_left_with_no_dhcp_client_is_not_full(api):
    n, _ = _pool_net(api)
    u = _usage(api, n["id"])
    assert u["usable"] == 14
    assert u["free"] == 0
    assert u["next_ip"] is None
    assert u["dhcp_free"] == u["dhcp_pool"] == 9
    assert u["dhcp_leased"] == 0
    assert u["full"] is False
    assert u["used"] == 5  # 4 hosts + gateway; the idle pool is not usage
    assert u["used"] + u["free"] + u["dhcp_free"] == u["usable"]


def test_usage_dhcp_clients_filling_the_pool_make_it_full(api):
    n, h = _pool_net(api)
    _dhcp(api, h["id"], n["id"], 8)
    u = _usage(api, n["id"])
    assert u["full"] is False and u["dhcp_free"] == 1 and u["used"] == 13
    _dhcp(api, h["id"], n["id"], 1, prefix="wwan")
    u = _usage(api, n["id"])
    assert u["dhcp_clients"] == 9
    assert u["dhcp_free"] == 0
    assert u["full"] is True
    assert u["used"] == u["usable"] == 14


def test_usage_more_dhcp_clients_than_the_pool_caps_used(api):
    n, h = _pool_net(api)
    _dhcp(api, h["id"], n["id"], 12)
    u = _usage(api, n["id"])
    assert u["dhcp_clients"] == 12
    assert u["dhcp_leased"] == 9
    assert u["dhcp_free"] == 0
    assert u["used"] == u["usable"] == 14
    assert u["full"] is True


def test_usage_free_static_addresses_with_a_saturated_pool_is_not_full(api):
    n, h = _pool_net(api, n_static=2)
    _dhcp(api, h["id"], n["id"], 20)
    u = _usage(api, n["id"])
    assert u["dhcp_free"] == 0
    assert u["free"] == 2
    assert u["next_ip"] == "10.40.0.13"
    assert u["full"] is False
    assert u["used"] == 2 + 1 + 9


def test_usage_used_counts_static_inside_the_pool_once(api):
    # A static address inside the pool is allocated, not leasable: the pool
    # has 8 addresses left for DHCP clients.
    n, h = _pool_net(api)
    api.interface(h["id"], "eth9", network_id=n["id"], ip="10.40.0.5")
    _dhcp(api, h["id"], n["id"], 3)
    u = _usage(api, n["id"])
    assert u["dhcp_leased"] == 3
    assert u["dhcp_free"] == 9 - 1 - 3
    assert u["used"] == 4 + 1 + 1 + 3  # hosts + in-pool host + gateway + leases
    assert u["used"] + u["free"] + u["dhcp_free"] == u["usable"]
    assert u["full"] is False


def test_usage_network_without_a_pool_is_full_when_next_ip_is_none(api):
    site = api.site()
    n = api.network(site["id"], subnet="10.41.0.0/30", gateway="10.41.0.1")
    h = api.host("p2p")
    api.interface(h["id"], "eth0", network_id=n["id"], ip="10.41.0.2")
    # A DHCP client on a pool-less network has nothing to lease from.
    api.interface(h["id"], "wlan0", network_id=n["id"], addressing="dhcp")
    u = _usage(api, n["id"])
    assert u["next_ip"] is None
    assert u["dhcp_free"] == 0 and u["dhcp_leased"] == 0
    assert u["used"] == 2
    assert u["full"] is True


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
    # A new interface may not take the gateway address (validate_ip_in_network),
    # but a VIP may (`allow_gateway=True`): a CARP VIP at the gateway is the
    # normal HA setup. An interface can still end up owning the gateway the
    # other way round, by the network's gateway being edited onto its address:
    # see test_usage_gateway_owned_by_an_interface_counts_once.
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


def test_usage_gateway_owned_by_an_interface_counts_once(api):
    # PUT /api/networks {gateway} accepts an address an interface already
    # holds (the router's own LAN port): the interface owns it, so it counts
    # as a host and the bare gateway count stays 0.
    site = api.site()
    n = api.network(site["id"], subnet="10.24.0.0/24")
    h = api.host("router")
    api.interface(h["id"], "lan0", network_id=n["id"], ip="10.24.0.1")
    r = api.c.put(f"/api/networks/{n['id']}", json={"gateway": "10.24.0.1"})
    assert r.status_code == 200, r.text
    u = _usage(api, n["id"])
    assert u["hosts"] == 1
    assert u["gateway"] == 0
    assert u["free"] == 254 - 1
    assert u["next_ip"] == "10.24.0.2"
    rows = [row for row in _addresses(api, n["id"]) if row["ip"] == "10.24.0.1"]
    assert len(rows) == 1
    assert rows[0]["kind"] == "host" and rows[0]["gateway"] is True
    assert rows[0]["host_id"] == h["id"]


def test_usage_gateway_on_the_network_address_is_not_counted_twice(api):
    # A gateway typed as the network address is already one of the two
    # reserved endpoints: counting it as the gateway too made
    # allocated + free exceed usable.
    site = api.site()
    n = api.network(site["id"], subnet="10.25.0.0/24", gateway="10.25.0.0")
    u = _usage(api, n["id"])
    assert u["gateway"] == 0
    assert u["reserved"] == 2
    assert u["usable"] == 254
    assert u["free"] == 254
    allocated = u["hosts"] + u["vips"] + u["appliances"] + u["gateway"]
    assert allocated + u["free"] == u["usable"]


def test_usage_next_ip_jumps_a_large_pool(api):
    # A /16 with its pool across almost everything: next-ip lands right
    # after the pool (and agrees with the brute-force oracle's count).
    site = api.site()
    n = api.network(
        site["id"], subnet="10.26.0.0/16", gateway="10.26.0.1",
        dhcp_start="10.26.0.2", dhcp_end="10.26.254.255",
    )
    u = _usage(api, n["id"])
    assert u["next_ip"] == "10.26.255.0"
    assert api.c.get(f"/api/networks/{n['id']}/next-ip").json()["ip"] == "10.26.255.0"
    assert u["free"] == _enumerated_free(
        "10.26.0.0/16", {"10.26.0.1"}, ("10.26.0.2", "10.26.254.255")
    )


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


def _addresses(api, network_id):
    r = api.c.get(f"/api/networks/{network_id}/addresses")
    assert r.status_code == 200, r.text
    return r.json()


def test_addresses_lists_every_kind_joined_and_sorted(api):
    site = api.site()
    n = api.network(site["id"], subnet="10.30.0.0/24", gateway="10.30.0.1",
                    dhcp_start="10.30.0.100", dhcp_end="10.30.0.200")
    c = _cluster(api, "pve")
    h = api.host("pve-01", kind="physical", cluster_id=c["id"])
    i = api.interface(h["id"], "bond0", network_id=n["id"], ip="10.30.0.10", mac="aa:bb:cc:dd:ee:01")
    api.interface(h["id"], "wlan0", network_id=n["id"], addressing="dhcp")
    v = _vip(api, n["id"], "10.30.0.2", hostname="k8s-api", cluster_id=c["id"])
    a = api.appliance(site["id"], name="sw-core")
    r = api.c.put(f"/api/appliances/{a['id']}",
                  json={"management_network_id": n["id"], "management_ip": "10.30.0.3", "model": "USW-24",
                        "management_mac": "aa:bb:cc:dd:ee:03"})
    assert r.status_code == 200, r.text

    rows = _addresses(api, n["id"])
    assert [r["ip"] for r in rows] == [
        "10.30.0.0", "10.30.0.1", "10.30.0.2", "10.30.0.3", "10.30.0.10", "10.30.0.255",
    ]
    by_ip = {r["ip"]: r for r in rows}
    assert by_ip["10.30.0.0"]["kind"] == "reserved" and by_ip["10.30.0.0"]["label"] == "Network address"
    assert by_ip["10.30.0.255"]["label"] == "Broadcast address"
    gw = by_ip["10.30.0.1"]
    assert gw["kind"] == "gateway" and gw["gateway"] is True and gw["hostname"] is None
    vip = by_ip["10.30.0.2"]
    assert vip["kind"] == "vip" and vip["hostname"] == "k8s-api" and vip["cluster"] == {"id": c["id"], "name": "pve"}
    # Each row links to its own owner and to nothing else.
    assert vip["vip_id"] == v["id"] and vip["host_id"] is None
    assert vip["appliance_id"] is None and vip["interface_id"] is None
    app = by_ip["10.30.0.3"]
    assert app["kind"] == "appliance" and app["hostname"] == "sw-core" and app["model"] == "USW-24"
    assert app["appliance_id"] == a["id"] and app["host_id"] is None and app["vip_id"] is None
    assert app["interface"] == "mgmt" and app["mac"] == "AA:BB:CC:DD:EE:03"
    host = by_ip["10.30.0.10"]
    assert host["kind"] == "host" and host["hostname"] == "pve-01" and host["host_kind"] == "physical"
    assert host["host_id"] == h["id"] and host["interface_id"] == i["id"]
    assert host["vip_id"] is None and host["appliance_id"] is None
    # MACs are stored canonical (models._normalize_mac); the row echoes that.
    assert host["interface"] == "bond0" and host["mac"] == "AA:BB:CC:DD:EE:01"
    assert host["cluster"]["name"] == "pve"
    # Only the gateway address carries the flag.
    assert all(r["gateway"] is False for r in rows if r["ip"] != "10.30.0.1")
    # The DHCP interface is a count, never a row.
    assert all(r["interface"] != "wlan0" for r in rows)
    # Every row carries every field.
    for r in rows:
        assert set(r) >= {"ip", "kind", "gateway", "label", "hostname", "host_id", "host_kind",
                          "vip_id", "appliance_id", "interface_id", "interface", "mac", "model", "cluster"}


def test_addresses_gateway_held_by_a_vip_is_one_row_flagged_gateway(api):
    site = api.site()
    n = api.network(site["id"], subnet="10.31.0.0/24", gateway="10.31.0.1")
    _vip(api, n["id"], "10.31.0.1", hostname="opnsense")
    rows = [r for r in _addresses(api, n["id"]) if r["ip"] == "10.31.0.1"]
    assert len(rows) == 1
    assert rows[0]["kind"] == "vip" and rows[0]["gateway"] is True and rows[0]["hostname"] == "opnsense"


def test_addresses_gateway_on_network_address_is_reserved_and_flagged(api):
    # A gateway typed as the network address: the endpoint wins the kind,
    # and the gateway flag survives on that same single row.
    site = api.site()
    n = api.network(site["id"], subnet="10.34.0.0/24", gateway="10.34.0.0")
    rows = [r for r in _addresses(api, n["id"]) if r["ip"] == "10.34.0.0"]
    assert len(rows) == 1
    assert rows[0]["kind"] == "reserved" and rows[0]["gateway"] is True
    assert rows[0]["label"] == "Network address"


def test_addresses_sorts_numerically_not_lexically(api):
    site = api.site()
    n = api.network(site["id"], subnet="10.32.0.0/24")
    h = api.host("a")
    api.interface(h["id"], "e10", network_id=n["id"], ip="10.32.0.10")
    api.interface(h["id"], "e2", network_id=n["id"], ip="10.32.0.2")
    ips = [r["ip"] for r in _addresses(api, n["id"]) if r["kind"] == "host"]
    assert ips == ["10.32.0.2", "10.32.0.10"]


def test_addresses_404_for_another_users_network(api, make_client):
    site = api.site()
    n = api.network(site["id"], subnet="10.33.0.0/24")
    from tests.conftest import register, login
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    assert other.get(f"/api/networks/{n['id']}/addresses").status_code == 404


def test_dhcp_reservations_are_hosts_counted_apart(api):
    """#607: a reserved address is allocated, in the pool or outside it. It
    is one of `hosts`, never a dynamic client."""
    site = api.site()
    n = api.network(
        site["id"], subnet="10.20.0.0/24", gateway="10.20.0.1",
        dhcp_start="10.20.0.100", dhcp_end="10.20.0.200",
    )
    h = api.host("ws-01")
    api.interface(h["id"], "eth0", network_id=n["id"], ip="10.20.0.10")
    api.interface(h["id"], "eth1", network_id=n["id"], ip="10.20.0.110", addressing="reserved")
    api.interface(h["id"], "eth2", network_id=n["id"], ip="10.20.0.2", addressing="reserved")
    api.interface(h["id"], "eth3", network_id=n["id"], addressing="dhcp")
    _vip(api, n["id"], "10.20.0.30")

    u = _usage(api, n["id"])
    assert (u["hosts"], u["dhcp_reserved"], u["dhcp_clients"]) == (3, 2, 1)
    assert u["dhcp_free"] == 101 - 1 - 1  # the reserved one in the pool, the client
    assert u["used"] == 3 + 1 + 1 + 1  # hosts, VIP, gateway, client
    assert u["used"] + u["free"] + u["dhcp_free"] == u["usable"]
    assert u["next_ip"] == "10.20.0.3"

    rows = api.c.get(f"/api/networks/{n['id']}/addresses").json()
    assert {r["ip"]: r["addressing"] for r in rows if r["kind"] != "reserved"} == {
        "10.20.0.1": None, "10.20.0.2": "reserved", "10.20.0.10": "static",
        "10.20.0.30": None, "10.20.0.110": "reserved",
    }


def test_a_reservation_on_a_network_with_no_pool(api):
    n = api.network(api.site()["id"], subnet="10.20.0.0/24", gateway="10.20.0.1")
    api.interface(api.host("ws-01")["id"], "eth0", network_id=n["id"], ip="10.20.0.2", addressing="reserved")
    u = _usage(api, n["id"])
    assert (u["hosts"], u["dhcp_reserved"], u["dhcp_free"]) == (1, 1, 0)
    assert u["used"] + u["free"] == u["usable"]

"""GET /api/sites/overview — one aggregated row per site for the sites cards
and the answer-first site detail. Every number is derived from a rule that
already exists elsewhere (network_allocation, derive_host_sites, the overlay
route-set state), so each test pins the overview against that rule."""

from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

from routers._overlay_state import route_set_state


def _ov(api, **params):
    r = api.c.get("/api/sites/overview", params=params)
    assert r.status_code == 200, r.text
    return {row["site_id"]: row for row in r.json()}


def _vip(api, network_id, ip, hostname="vip"):
    return api._post("/api/vips", {"hostname": hostname, "ip": ip, "network_id": network_id})


def _mgmt(api, appliance_id, network_id, ip):
    r = api.c.put(
        f"/api/appliances/{appliance_id}",
        json={"management_network_id": network_id, "management_ip": ip},
    )
    assert r.status_code == 200, r.text


def _overlay(api, name="mesh", provider="netbird", **kw):
    r = api.c.post("/api/overlays", json={"name": name, "provider": provider, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def _router(api, overlay_id, hostname, connected=False):
    host = api.host(hostname)
    r = api.c.post(
        f"/api/overlays/{overlay_id}/members",
        json={"name": hostname, "kind": "server", "host_id": host["id"],
              "is_router": True, "connected": connected,
              "last_seen": "2026-01-01T00:00:00Z"},
    )
    assert r.status_code == 201, r.text
    return r.json()


def _route(api, overlay_id, site_id, member_id, subnet, **kw):
    r = api.c.post(
        f"/api/overlays/{overlay_id}/routes",
        json={"subnet": subnet, "site_id": site_id, "router_member_id": member_id, **kw},
    )
    assert r.status_code == 201, r.text
    return r.json()


# ---------------------------------------------------------------------
# Route, scope, shape
# ---------------------------------------------------------------------

def test_overview_route_is_not_captured_by_site_id(api):
    r = api.c.get("/api/sites/overview")
    assert r.status_code == 200, r.text
    assert r.json() == []


def test_overview_site_id_filter_and_scope(api, make_client):
    a, b = api.site("A"), api.site("B")
    assert set(_ov(api)) == {a["id"], b["id"]}
    assert list(_ov(api, site_id=a["id"])) == [a["id"]]
    assert api.c.get("/api/sites/overview", params={"site_id": str(uuid4())}).status_code == 404

    from tests.conftest import login, register
    other = make_client()
    register(other, "eve")
    login(other, "eve")
    assert other.get("/api/sites/overview").json() == []
    assert other.get("/api/sites/overview", params={"site_id": a["id"]}).status_code == 404


def test_overview_empty_site_carries_every_key(api):
    s = api.site("empty")
    row = _ov(api)[s["id"]]
    assert row == {
        "site_id": s["id"],
        "networks": 0, "networks_full": 0,
        "usable": 0, "allocated": 0, "dhcp_pool": 0,
        "dhcp_clients": 0, "dhcp_free": 0, "free": 0,
        "hosts": 0, "physical": 0, "virtual": 0,
        "clusters": [],
        "appliances": {"router": 0, "switch": 0, "ap": 0},
        "vpns": [],
        "overlay_routes": [],
        "meshes": [],
        "uplinks": [],
        "subnets": [],
        "main_public_address": None, "more_public_addresses": 0, "public_addresses": [], "detected": None,
    }


def test_overview_nested_objects_carry_every_key(api):
    a, b = api.site("A"), api.site("B")
    net = api.network(a["id"], subnet="10.80.0.0/24")
    cl = api._post("/api/clusters", {"name": "pve"})
    h = api.host("n1", cluster_id=cl["id"])
    api.interface(h["id"], "eth0", network_id=net["id"], ip="10.80.0.2")
    api._post("/api/site-vpns", {"site_a_id": a["id"], "site_b_id": b["id"],
                                 "ip_a": "10.99.0.1", "ip_b": "10.99.0.2"})
    o = _overlay(api)
    m = _router(api, o["id"], "gw")
    _route(api, o["id"], a["id"], m["id"], "10.80.0.0/16")
    row = _ov(api)[a["id"]]
    assert set(row["clusters"][0]) == {"id", "name", "hosts", "guests"}
    assert set(row["vpns"][0]) == {"id", "name", "peer_site_id", "local_ip", "peer_ip"}
    assert row["vpns"][0]["name"] is None
    assert set(row["overlay_routes"][0]) == {"overlay_id", "overlay_name", "provider", "subnet",
                                             "network_id", "state", "redundant", "peer_site_ids"}


# ---------------------------------------------------------------------
# Network aggregates — /api/networks/usage is the oracle
# ---------------------------------------------------------------------

def test_overview_network_aggregates_agree_with_networks_usage(api):
    a, b = api.site("A"), api.site("B")
    n1 = api.network(a["id"], subnet="10.81.0.0/24", gateway="10.81.0.1",
                     dhcp_start="10.81.0.100", dhcp_end="10.81.0.199")
    n2 = api.network(a["id"], subnet="10.82.0.0/28", gateway="10.82.0.1")
    n3 = api.network(b["id"], subnet="10.83.0.0/24",
                     dhcp_start="10.83.0.10", dhcp_end="10.83.0.20")
    h = api.host("srv")
    api.interface(h["id"], "eth0", network_id=n1["id"], ip="10.81.0.10")
    api.interface(h["id"], "eth1", network_id=n1["id"], ip="10.81.0.150")  # inside the pool
    api.interface(h["id"], "eth2", network_id=n2["id"], ip="10.82.0.5")
    api.interface(h["id"], "wlan0", network_id=n1["id"], addressing="dhcp")
    g = api.host("other")
    api.interface(g["id"], "eth0", network_id=n3["id"], ip="10.83.0.4")
    _vip(api, n1["id"], "10.81.0.30")
    _vip(api, n2["id"], "10.82.0.1", hostname="carp")  # a CARP VIP at the gateway
    sw = api.appliance(a["id"], name="sw")
    _mgmt(api, sw["id"], n1["id"], "10.81.0.2")

    usage = {u["network_id"]: u for u in api.c.get("/api/networks/usage").json()}
    rows = _ov(api)
    for site, nets in ((a, [n1, n2]), (b, [n3])):
        us = [usage[n["id"]] for n in nets]
        row = rows[site["id"]]
        assert row["networks"] == len(nets)
        assert row["usable"] == sum(u["usable"] for u in us)
        # #163: `allocated` is Σ used (static + DHCP clients capped at the
        # pool), `networks_full` Σ full — the per-network rule, summed.
        assert row["allocated"] == sum(u["used"] for u in us)
        assert row["dhcp_pool"] == sum(u["dhcp_pool"] for u in us)
        assert row["dhcp_clients"] == sum(u["dhcp_clients"] for u in us)
        assert row["dhcp_free"] == sum(u["dhcp_free"] for u in us)
        assert row["free"] == sum(u["free"] for u in us)
        assert row["networks_full"] == sum(1 for u in us if u["full"])
    assert rows[a["id"]]["networks_full"] == 0
    # n1: 2 hosts + vip + appl + gw + 1 DHCP client; n2: host + carp vip
    assert rows[a["id"]]["allocated"] == 8
    assert rows[a["id"]]["dhcp_clients"] == 1


def test_overview_counts_a_full_network(api):
    s = api.site()
    api.network(s["id"], subnet="10.84.0.0/24")
    full = api.network(s["id"], subnet="10.85.0.0/30", gateway="10.85.0.1")
    h = api.host("p2p")
    api.interface(h["id"], "eth0", network_id=full["id"], ip="10.85.0.2")
    row = _ov(api)[s["id"]]
    assert row["networks"] == 2
    assert row["networks_full"] == 1
    assert row["usable"] == 254 + 2
    assert row["allocated"] == 2
    assert row["free"] == 254


def test_overview_full_follows_dhcp_clients_not_the_pool(api):
    """#163: a network whose static range is exhausted is full only once
    its DHCP clients fill the pool; `allocated` counts them, capped."""
    s = api.site()
    n = api.network(s["id"], subnet="10.86.0.0/29", gateway="10.86.0.1",
                    dhcp_start="10.86.0.2", dhcp_end="10.86.0.4")
    h = api.host("srv")
    for i, ip in enumerate(("10.86.0.5", "10.86.0.6")):
        api.interface(h["id"], f"eth{i}", network_id=n["id"], ip=ip)
    row = _ov(api)[s["id"]]
    assert row["networks_full"] == 0
    assert row["allocated"] == 3  # 2 hosts + gw, the 3-address pool is idle
    assert row["dhcp_free"] == 3
    for i in range(3):
        api.interface(h["id"], f"wlan{i}", network_id=n["id"], addressing="dhcp")
    row = _ov(api)[s["id"]]
    assert row["networks_full"] == 1
    assert row["allocated"] == row["usable"] == 6
    assert row["dhcp_clients"] == 3 and row["dhcp_free"] == 0
    usage = {u["network_id"]: u for u in api.c.get("/api/networks/usage").json()}[n["id"]]
    assert usage["full"] is True and usage["used"] == row["allocated"]


# ---------------------------------------------------------------------
# Hosts — the derived site rule
# ---------------------------------------------------------------------

def test_overview_host_counts_follow_the_derived_site(api):
    a, b = api.site("A"), api.site("B")
    na = api.network(a["id"], subnet="10.86.0.0/24")
    nb = api.network(b["id"], subnet="10.87.0.0/24")
    ovnet = {"id": _overlay(api, name="ov", subnet="100.64.0.0/16")["network_id"]}

    phys = api.host("phys", kind="physical")
    api.interface(phys["id"], "eth0", network_id=na["id"], ip="10.86.0.2")
    vm = api.host("vm", kind="virtual")
    api.interface(vm["id"], "eth0", network_id=na["id"], addressing="dhcp")
    two = api.host("two", kind="physical")                       # ambiguous → nowhere
    api.interface(two["id"], "e0", network_id=na["id"], ip="10.86.0.3")
    api.interface(two["id"], "e1", network_id=nb["id"], ip="10.87.0.3")
    roamer = api.host("roamer", kind="physical")                 # overlay does not vote
    api.interface(roamer["id"], "eth0", network_id=na["id"], ip="10.86.0.4")
    api.interface(roamer["id"], "wt0", network_id=ovnet["id"], ip="100.64.0.4")
    api.host("unplaced")                                          # nowhere

    rows = _ov(api)
    assert (rows[a["id"]]["hosts"], rows[a["id"]]["physical"], rows[a["id"]]["virtual"]) == (3, 2, 1)
    assert (rows[b["id"]]["hosts"], rows[b["id"]]["physical"], rows[b["id"]]["virtual"]) == (0, 0, 0)


def test_overview_cluster_guests_are_derived_from_placement(api):
    a, b = api.site("A"), api.site("B")
    na = api.network(a["id"], subnet="10.88.0.0/24")
    nb = api.network(b["id"], subnet="10.89.0.0/24")
    pve = api._post("/api/clusters", {"name": "pve-a"})
    alpha = api._post("/api/clusters", {"name": "alpha"})
    n1 = api.host("n1", kind="physical", cluster_id=pve["id"])
    n2 = api.host("n2", kind="physical", cluster_id=pve["id"])
    n3 = api.host("n3", kind="physical", cluster_id=pve["id"])   # same cluster, other site
    for i, n in enumerate((n1, n2)):
        api.interface(n["id"], "eth0", network_id=na["id"], ip=f"10.88.0.{i + 2}")
    api.interface(n3["id"], "eth0", network_id=nb["id"], ip="10.89.0.2")
    ha = api.host("ha-vm", kind="virtual", parent_host_ids=[n1["id"], n2["id"]], parent_host_id=None)
    api.host("pinned", kind="virtual", parent_host_ids=[n1["id"]], parent_host_id=n1["id"])
    api.host("far", kind="virtual", parent_host_ids=[n3["id"]], parent_host_id=n3["id"])
    x = api.host("x", kind="physical", cluster_id=alpha["id"])
    api.interface(x["id"], "eth0", network_id=na["id"], ip="10.88.0.9")
    assert ha["parent_host_ids"]

    rows = _ov(api)
    assert rows[a["id"]]["clusters"] == [
        {"id": alpha["id"], "name": "alpha", "hosts": 1, "guests": 0},
        {"id": pve["id"], "name": "pve-a", "hosts": 2, "guests": 2},
    ]
    assert rows[b["id"]]["clusters"] == [
        {"id": pve["id"], "name": "pve-a", "hosts": 1, "guests": 1},
    ]


# ---------------------------------------------------------------------
# Appliances
# ---------------------------------------------------------------------

def test_overview_counts_appliances_by_kind(api):
    a, b = api.site("A"), api.site("B")
    api.appliance(a["id"], name="r1", kind="router", ports=None)
    api.appliance(a["id"], name="s1", kind="switch")
    api.appliance(a["id"], name="s2", kind="switch")
    api.appliance(b["id"], name="ap1", kind="ap", ports=None)
    rows = _ov(api)
    assert rows[a["id"]]["appliances"] == {"router": 1, "switch": 2, "ap": 0}
    assert rows[b["id"]]["appliances"] == {"router": 0, "switch": 0, "ap": 1}


# ---------------------------------------------------------------------
# Site VPNs
# ---------------------------------------------------------------------

def test_overview_vpn_is_oriented_for_both_ends(api):
    a, b, c = api.site("A"), api.site("B"), api.site("C")
    v = api._post("/api/site-vpns", {"site_a_id": a["id"], "site_b_id": b["id"],
                                     "ip_a": "10.99.0.1", "ip_b": "10.99.0.2"})
    rows = _ov(api)
    assert rows[a["id"]]["vpns"] == [
        {"id": v["id"], "name": None, "peer_site_id": b["id"], "local_ip": "10.99.0.1", "peer_ip": "10.99.0.2"}
    ]
    assert rows[b["id"]]["vpns"] == [
        {"id": v["id"], "name": None, "peer_site_id": a["id"], "local_ip": "10.99.0.2", "peer_ip": "10.99.0.1"}
    ]
    assert rows[c["id"]]["vpns"] == []


# ---------------------------------------------------------------------
# Overlay routes
# ---------------------------------------------------------------------

def test_route_set_state_rule():
    seen = datetime(2026, 1, 1)
    up = SimpleNamespace(id=uuid4(), connected=True, last_seen=seen)
    dn = SimpleNamespace(id=uuid4(), connected=False, last_seen=seen)
    members = {up.id: up, dn.id: dn}

    def r(m, enabled=True):
        return SimpleNamespace(router_member_id=m.id, enabled=enabled)

    assert route_set_state([r(up), r(up)], members) == "up"
    assert route_set_state([r(up), r(dn)], members) == "degraded"
    assert route_set_state([r(dn)], members) == "down"
    assert route_set_state([r(up, enabled=False)], members) == "down"


def test_overview_overlay_route_state_redundancy_and_peers(api):
    a, b, c = api.site("A"), api.site("B"), api.site("C")
    lan = api.network(a["id"], subnet="10.90.1.0/24")
    o = _overlay(api, name="netbird", provider="whatever-vendor")
    g1 = _router(api, o["id"], "gw1", connected=True)
    g2 = _router(api, o["id"], "gw2", connected=True)
    g3 = _router(api, o["id"], "gw3", connected=False)
    gb = _router(api, o["id"], "gwb", connected=True)
    # A: one supernet, two connected routers → up + redundant
    _route(api, o["id"], a["id"], g1["id"], "10.90.0.0/16", metric=100)
    _route(api, o["id"], a["id"], g2["id"], "10.90.0.0/16", metric=200)
    # A: an exact /24, one connected + one not → degraded, network_id set
    _route(api, o["id"], a["id"], g1["id"], "10.90.1.0/24", network_id=lan["id"])
    _route(api, o["id"], a["id"], g3["id"], "10.90.1.0/24", network_id=lan["id"])
    # A: nobody connected → down
    _route(api, o["id"], a["id"], g3["id"], "10.91.0.0/16")
    # A: a disabled route is not advertised → not listed
    _route(api, o["id"], a["id"], g1["id"], "10.92.0.0/16", enabled=False)
    # B: peer site in the same overlay
    _route(api, o["id"], b["id"], gb["id"], "10.93.0.0/16")
    # C: only a disabled route → not a peer, no row
    _route(api, o["id"], c["id"], gb["id"], "10.94.0.0/16", enabled=False)

    rows = _ov(api)
    routes = {r["subnet"]: r for r in rows[a["id"]]["overlay_routes"]}
    assert [r["subnet"] for r in rows[a["id"]]["overlay_routes"]] == [
        "10.90.0.0/16", "10.90.1.0/24", "10.91.0.0/16"
    ]
    sup = routes["10.90.0.0/16"]
    assert sup == {
        "overlay_id": o["id"], "overlay_name": "netbird", "provider": "whatever-vendor",
        "subnet": "10.90.0.0/16", "network_id": None,
        "state": "up", "redundant": True, "peer_site_ids": [b["id"]],
    }
    assert routes["10.90.1.0/24"]["state"] == "degraded"
    assert routes["10.90.1.0/24"]["redundant"] is True
    assert routes["10.90.1.0/24"]["network_id"] == lan["id"]
    assert routes["10.91.0.0/16"]["state"] == "down"
    assert routes["10.91.0.0/16"]["redundant"] is False
    bro = rows[b["id"]]["overlay_routes"]
    assert [(r["subnet"], r["state"], r["redundant"], r["peer_site_ids"]) for r in bro] == [
        ("10.93.0.0/16", "up", False, [a["id"]])
    ]
    assert rows[c["id"]]["overlay_routes"] == []


def test_overview_route_state_matches_topology_with_a_disabled_router(api):
    """One rule, two callers: the set handed to the state rule is the same
    set topology builds — a disabled router stays in it (not usable, still
    a router), so the overview cannot say `up` where the graph says
    `degraded`."""
    a = api.site("A")
    lan = api.network(a["id"], subnet="10.97.1.0/24")
    o = _overlay(api)
    on = _router(api, o["id"], "gw-on", connected=True)
    off = _router(api, o["id"], "gw-off", connected=True)
    _route(api, o["id"], a["id"], on["id"], "10.97.1.0/24", network_id=lan["id"], metric=100)
    _route(api, o["id"], a["id"], off["id"], "10.97.1.0/24", network_id=lan["id"], metric=200,
           enabled=False)

    row = _ov(api)[a["id"]]["overlay_routes"]
    assert len(row) == 1
    assert (row[0]["state"], row[0]["redundant"], row[0]["network_id"]) == ("degraded", True, lan["id"])

    r = api.c.get("/api/topology")
    assert r.status_code == 200, r.text
    edges = [e for e in r.json()["edges"]
             if e["kind"] == "overlay-route" and e["data"]["subnet"] == "10.97.1.0/24"]
    assert len(edges) == 1
    assert (row[0]["state"], row[0]["redundant"]) == (edges[0]["data"]["state"], edges[0]["data"]["redundant"])


def test_overview_overlay_routes_of_another_overlay_are_not_peers(api):
    a, b = api.site("A"), api.site("B")
    o1 = _overlay(api, name="one")
    o2 = _overlay(api, name="two")
    m1 = _router(api, o1["id"], "gw1")
    m2 = _router(api, o2["id"], "gw2")
    _route(api, o1["id"], a["id"], m1["id"], "10.95.0.0/16")
    _route(api, o2["id"], b["id"], m2["id"], "10.96.0.0/16")
    rows = _ov(api)
    assert rows[a["id"]]["overlay_routes"][0]["peer_site_ids"] == []
    assert rows[b["id"]]["overlay_routes"][0]["peer_site_ids"] == []


# ---------------------------------------------------------------------
# Query count
# ---------------------------------------------------------------------

def _count_overview_queries(api) -> int:
    from sqlalchemy import event

    from dependencies import engine

    seen = []

    def _on(conn, cursor, statement, *a):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", _on)
    try:
        _ov(api)
    finally:
        event.remove(engine, "before_cursor_execute", _on)
    return len(seen)


def _populated_site(api, n, overlay_id, peer_site_id):
    s = api.site(f"S{n}")
    net = api.network(s["id"], subnet=f"10.{100 + n}.0.0/24", gateway=f"10.{100 + n}.0.1")
    cl = api._post("/api/clusters", {"name": f"c{n}"})
    node = api.host(f"node{n}", kind="physical", cluster_id=cl["id"])
    api.interface(node["id"], "eth0", network_id=net["id"], ip=f"10.{100 + n}.0.2")
    api.host(f"vm{n}", kind="virtual", parent_host_ids=[node["id"]], parent_host_id=node["id"])
    _vip(api, net["id"], f"10.{100 + n}.0.3", hostname=f"vip{n}")
    sw = api.appliance(s["id"], name=f"sw{n}")
    _mgmt(api, sw["id"], net["id"], f"10.{100 + n}.0.4")
    api._post("/api/site-vpns", {"site_a_id": s["id"], "site_b_id": peer_site_id,
                                 "ip_a": f"10.99.{n}.1", "ip_b": f"10.99.{n}.2"})
    m = _router(api, overlay_id, f"gw{n}", connected=True)
    _route(api, overlay_id, s["id"], m["id"], f"10.{100 + n}.0.0/16")


def test_overview_query_count_does_not_grow_with_sites(api):
    hub = api.site("hub")
    o = _overlay(api)
    _populated_site(api, 1, o["id"], hub["id"])
    one = _count_overview_queries(api)
    for n in range(2, 6):
        _populated_site(api, n, o["id"], hub["id"])
    assert _count_overview_queries(api) == one

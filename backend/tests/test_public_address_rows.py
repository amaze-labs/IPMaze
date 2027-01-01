"""The composed list of a site's public addresses (#610): what is recorded,
the registered public networks and the IP the agent reports, one row per
value — and the same facts wherever else the API shows them."""

from __future__ import annotations

from collections import Counter
from uuid import uuid4

import pytest
from sqlmodel import Session

from dependencies import engine
from models import Network, PublicAddress, parse_public_address
from routers import _public_addresses
from routers._ip_validation import load_addresses_in_use
from routers._public_address_rows import compose_site
from routers._public_addresses import Recorded, Subnets, address_sort_key, contains

from tests.test_public_addresses import _addresses, _line, _nic, _put, _record, _used, _vip, net  # noqa: F401


def _report(api, site, ip):
    r = api.c.post(f"/api/sites/{site['id']}/agent/report", json={"public_ip": ip, "download_mbps": 100, "upload_mbps": 50, "latency_ms": 5})
    assert r.status_code in (200, 201), r.text


def _overview(api, site) -> dict:
    r = api.c.get("/api/sites/overview", params={"site_id": site["id"]})
    assert r.status_code == 200, r.text
    whole = next(s for s in api.c.get("/api/sites/overview").json() if s["site_id"] == site["id"])
    assert whole == r.json()[0]  # alone or with the others, the same
    return whole


def _tree(rows) -> list[tuple]:
    return [(r["depth"], r["address"]) for r in rows]


def _host(api, host) -> dict:
    return next(h for h in api.c.get("/api/hosts/overview").json() if h["id"] == host["id"])


def _gw(api, net) -> dict:
    return next(a for a in api.c.get("/api/appliances/overview").json() if a["id"] == net["gw"]["id"])


def test_order_nesting_and_the_sites_address(api, net):
    site = net["site"]["id"]
    _record(api, "192.0.2.9", site_id=site)
    _record(api, "192.0.2.10", site_id=site, interface_id=net["nic"]["id"])
    _line(api, net, 1, role="failover", public_addresses=["203.0.113.8"])
    _line(api, net, 0, public_addresses=["198.51.100.200", "198.51.100.24/29"])
    _nic(api, net, public_addresses=["192.0.2.10", "198.51.100.26", "198.51.100.3"])
    dmz = api.network(site, "198.51.100.24/30", gateway="198.51.100.25")
    api.network(site, "192.0.2.128/25")
    s = _overview(api, net["site"])
    assert _tree(s["public_addresses"]) == [
        (0, "198.51.100.24/29"),
        (1, "198.51.100.24/30"),  # a registered network, inside the line's subnet
        (2, "198.51.100.26"),
        (0, "198.51.100.200"),
        (0, "203.0.113.8"),  # the failover line
        (0, "192.0.2.10"),  # on no line: assigned, the rest by value, then the networks
        (0, "198.51.100.3"),
        (0, "192.0.2.9"),
        (0, "192.0.2.128/25"),
    ]
    assert (s["main_public_address"], s["more_public_addresses"], s["detected"]) == ("198.51.100.24/29", 6, None)
    rows = {r["address"]: r for r in s["public_addresses"]}
    primary = next(u for u in s["uplinks"] if u["role"] == "primary")
    network = rows["198.51.100.24/30"]
    assert (network["id"], network["network_id"], network["network_used"]) == (None, dmz["id"], 2)
    assert (network["uplink_id"], network["listed_uplink_id"]) == (None, primary["id"])
    assert rows["198.51.100.26"]["uplink_id"] == primary["id"]
    assert primary["public_addresses"] == ["198.51.100.24/29", "198.51.100.200", "198.51.100.26"]
    assert primary["public_address"] == "198.51.100.24/29"
    holder = rows["198.51.100.26"]["holder"]
    assert holder == {
        "kind": "interface", "id": net["nic"]["id"], "name": "vm-web", "label": "eth0",
        "ip": net["nic"]["ip"], "host_id": net["host"]["id"],
        "site_id": site, "site_name": "site-a",
        "appliance_id": None, "appliance_name": None, "port_id": None,
        "printed_number": None, "number_prefix": None, "unnumbered_index": None, "media": None,
    }
    # the router's own list, and the machine's, each with its own depths
    assert _tree(_gw(api, net)["public_addresses"]) == _tree(s["public_addresses"])[:5]
    assert _tree(_host(api, net["host"])["public_addresses"]) == [
        (0, "198.51.100.26"), (0, "192.0.2.10"), (0, "198.51.100.3"),
    ]


def test_one_value_is_one_row(api, net):
    """A line's subnet that is also a registered network, with an IP of both."""
    line = _line(api, net, public_addresses=["198.51.100.24/29"])
    dmz = api.network(net["site"]["id"], "198.51.100.24/29")
    _nic(api, net, public_addresses=["198.51.100.26"])
    rows = _overview(api, net["site"])["public_addresses"]
    assert _tree(rows) == [(0, "198.51.100.24/29"), (1, "198.51.100.26")]
    assert (rows[0]["uplink_id"], rows[0]["network_id"], rows[0]["network_used"]) == (line["id"], dmz["id"], 1)
    assert rows[0]["id"] is not None


def test_a_network_of_one_address_is_that_address(api, net):
    """Registered as a /32 and recorded as the IP: the same thing, one row."""
    one = api.network(net["site"]["id"], "203.0.113.10/32")

    def rows():
        return [(r["address"], r["id"], r["network_id"]) for r in _overview(api, net["site"])["public_addresses"]]

    assert rows() == [("203.0.113.10", None, one["id"])]
    recorded = _record(api, "203.0.113.10", site_id=net["site"]["id"])
    assert rows() == [("203.0.113.10", recorded["id"], one["id"])]


@pytest.mark.parametrize("reported,seen,main", [
    ("198.51.100.26", "198.51.100.26", "198.51.100.24/29"),  # the narrowest, not the subnet around it
    ("198.51.100.27", "198.51.100.24/29", "198.51.100.24/29"),
    ("203.0.113.8", None, "198.51.100.24/29"),
])
def test_what_the_agent_sees(api, net, reported, seen, main):
    _line(api, net, public_addresses=["198.51.100.24/29", "198.51.100.26"])
    _report(api, net["site"], reported)
    s = _overview(api, net["site"])
    assert [r["address"] for r in s["public_addresses"] if r["seen"]] == ([seen] if seen else [])
    assert (s["detected"]["address"], s["detected"]["covered"]) == (reported, seen is not None)
    assert s["main_public_address"] == main
    assert s["uplinks"][0]["reported"] is (seen is not None)


def test_with_nothing_recorded_the_agent_says_the_address(api, net):
    assert _overview(api, net["site"])["main_public_address"] is None
    _report(api, net["site"], "2001:DB8:0::1")
    s = _overview(api, net["site"])
    assert (s["main_public_address"], s["more_public_addresses"], s["public_addresses"]) == ("2001:db8::1", 0, [])
    assert s["detected"]["covered"] is False
    api.network(net["site"]["id"], "192.0.2.128/25")
    assert _overview(api, net["site"])["main_public_address"] == "192.0.2.128/25"
    _record(api, "2001:db8::/48", site_id=net["site"]["id"])
    s = _overview(api, net["site"])
    assert (s["main_public_address"], s["more_public_addresses"], s["detected"]["covered"]) == ("2001:db8::/48", 1, True)


def test_a_private_address_says_so(api, net):
    _line(api, net, public_addresses=["100.64.0.7", "198.51.100.25"])
    rows = {r["address"]: r["private"] for r in _overview(api, net["site"])["public_addresses"]}
    assert rows == {"100.64.0.7": True, "198.51.100.25": False}  # and the LAN is no row


def test_a_machine_with_no_site(api, net):
    fw = api.host("fw-a")
    wan = api.interface(fw["id"], "wan0")
    line = _put(api, f"/api/interfaces/{wan['id']}/uplink", kind="fiber", public_addresses=["198.51.100.25"])
    row = _host(api, fw)["public_addresses"][0]
    assert (row["address"], row["uplink_id"], row["derived_site_id"]) == ("198.51.100.25", line["id"], None)
    assert _overview(api, net["site"])["public_addresses"] == []
    # its own list has no site to be compared in: a save, and once per line
    assert _put(
        api, f"/api/interfaces/{wan['id']}/uplink", kind="fiber", public_addresses=["198.51.100.25", "198.51.100.26"]
    )["public_addresses"] == ["198.51.100.25", "198.51.100.26"]
    # an interface of the LAN places the machine, and its addresses with it
    api.interface(fw["id"], "lan0", network_id=net["lan"]["id"])
    assert _tree(_overview(api, net["site"])["public_addresses"]) == [(0, "198.51.100.25"), (0, "198.51.100.26")]


def test_a_machine_at_another_site(api, net):
    """A rented server forwards one of its IPs home: the address stays where
    it comes in, and says where the machine is."""
    a = _record(api, "203.0.113.8", site_id=net["other"]["id"], interface_id=net["nic"]["id"])
    row = _overview(api, net["other"])["public_addresses"][0]
    assert (row["id"], row["derived_site_id"], row["holder"]["site_name"]) == (a["id"], net["other"]["id"], "site-a")
    assert _overview(api, net["site"])["public_addresses"] == []
    assert _tree(_host(api, net["host"])["public_addresses"]) == [(0, "203.0.113.8")]


def test_a_value_that_is_no_address_breaks_no_read(api, net):
    """Kept by the upgrade as it was typed."""
    doc = api.c.get("/api/export").json()
    ref = next(s["_ref"] for s in doc["sites"] if s["name"] == "site-a")
    doc["public_addresses"] = [
        {"address": "behind the modem", "site_ref": ref},
        {"address": "198.51.100.24/29", "site_ref": ref},
    ]
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200 and len(r.json()["warnings"]) == 1, r.text
    site = next(s for s in api.c.get("/api/sites").json() if s["name"] == "site-a")
    lan = api.c.get("/api/networks").json()[0]
    _report(api, site, "198.51.100.26")
    s = _overview(api, site)
    assert {r["address"]: (r["private"], r["seen"]) for r in s["public_addresses"]} == {
        "behind the modem": (False, False), "198.51.100.24/29": (False, True),
    }
    for path in (
        "/api/public-addresses", "/api/hosts/overview", "/api/appliances/overview", "/api/topology", "/api/networks/usage",
        f"/api/networks/{lan['id']}/addresses", f"/api/networks/{lan['id']}/next-ip",
    ):
        assert api.c.get(path).status_code == 200, path
    # an edit of the rest doesn't judge it, a new value is judged
    row = next(a for a in api.c.get("/api/public-addresses").json() if a["address"] == "behind the modem")
    path = f"/api/public-addresses/{row['id']}"
    assert _put(api, path, description="ask the carrier")["address"] == "behind the modem"
    nic = api.interface(api.host("edge")["id"], "eth0")
    assert _put(api, path, interface_id=nic["id"])["interface_id"] == nic["id"]
    gw = api.c.get("/api/appliances/overview").json()[0]
    port = f"/api/appliances/{gw['id']}/ports/{gw['ports'][0]['id']}"
    _put(api, port, role="wan")
    line = _put(api, f"{port}/uplink", kind="fiber")
    assert _put(api, path, site_id=None, uplink_id=line["id"])["address"] == "behind the modem"
    r = api.c.post("/api/import", json=api.c.get("/api/export").json())
    assert r.status_code == 200 and r.json()["imported"]["public_addresses"] == 2, r.text


# ---------------------------------------------------------------------
#  Wherever else it is read
# ---------------------------------------------------------------------

def test_every_count_of_used_addresses_agrees(api, net):
    site = net["site"]["id"]
    dmz = api.network(site, "198.51.100.24/29", gateway="198.51.100.30")
    _line(api, net, public_addresses=["198.51.100.25"])
    nic = api.interface(net["host"]["id"], "eth1", network_id=dmz["id"], ip="198.51.100.26", public_addresses=["198.51.100.26", "198.51.100.27"])
    _vip(api, dmz, "vip-a", "198.51.100.28", public_addresses=["198.51.100.28"])
    _record(api, "198.51.100.29", site_id=site)
    rows = _addresses(api, dmz)
    kinds = {ip: r["kind"] for ip, r in rows.items()}
    assert {ip: kinds[ip] for ip in ("198.51.100.25", "198.51.100.26", "198.51.100.27", "198.51.100.28", "198.51.100.29")} == {
        "198.51.100.25": "appliance", "198.51.100.26": "host", "198.51.100.27": "host",
        "198.51.100.28": "vip", "198.51.100.29": "reservation",
    }
    assert all(rows[ip]["public_address_id"] for ip in ("198.51.100.25", "198.51.100.26", "198.51.100.29"))
    # .25-.29 and the gateway: the /29 is full, in every one of them
    assert _used(api, dmz) == 6
    assert api.c.get(f"/api/networks/{dmz['id']}/next-ip").status_code == 409
    s = _overview(api, net["site"])
    assert s["networks_full"] == 1
    assert next(r for r in s["public_addresses"] if r["network_id"] == dmz["id"])["network_used"] == 6
    usage = {u["network_id"]: u["used"] for u in api.c.get("/api/networks/usage").json()}
    assert s["allocated"] == usage[dmz["id"]] + usage[net["lan"]["id"]]
    r = api.c.put(f"/api/networks/{dmz['id']}", json={"subnet": "198.51.100.24/30", "gateway": None})
    assert r.status_code == 409, r.text  # a used address left outside
    assert nic["public_addresses"] == ["198.51.100.26", "198.51.100.27"]


def test_a_machine_with_nothing_but_its_public_address_has_a_site(api, net):
    """The callers of `derive_host_sites`: the host and site overviews, the
    inventory, the topology and the mesh sites."""
    label = api._post("/api/labels", {"name": "rented", "color": "#112233"})
    vps = api.host("vps-a", role="server", label_ids=[label["id"]])
    nic = api.interface(vps["id"], "eth0")
    _record(api, "203.0.113.8", site_id=net["other"]["id"], interface_id=nic["id"])
    overlay = api._post("/api/overlays", {"name": "mesh-a", "provider": "wireguard", "topology": "mesh"})
    api._post(f"/api/overlays/{overlay['id']}/members", {"name": "vps-a", "kind": "server", "is_router": True, "host_id": vps["id"]})

    assert _host(api, vps)["site_id"] == net["other"]["id"]
    s = _overview(api, net["other"])
    assert s["hosts"] == 1 and len(s["meshes"]) == 1
    # the inventory lists who has a static address: here one of the mesh
    mesh = api._post("/api/overlays", {"name": "mesh-b", "provider": "other", "subnet": "10.99.0.0/24"})
    api.interface(vps["id"], "wg0", network_id=mesh["network_id"], ip="10.99.0.2")
    assert _host(api, vps)["site_id"] == net["other"]["id"]
    topology = api.c.get("/api/topology", params={"site_id": net["other"]["id"]})
    assert topology.status_code == 200 and "vps-a" in topology.text
    sites = api.c.get(f"/api/overlays/{overlay['id']}/sites")
    assert sites.status_code == 200 and net["other"]["id"] in sites.text


# ---------------------------------------------------------------------
#  Many addresses: the work grows with them, not with their square
# ---------------------------------------------------------------------

def _recorded(address, site_id):
    row = PublicAddress(id=uuid4(), address=address, site_id=site_id)
    return Recorded(row, None, site_id)


def _many(site_id):
    recorded = [_recorded(f"198.18.{i >> 8}.{i & 255}", site_id) for i in range(2000)]
    return recorded, [_recorded(f"198.18.{i >> 5}.{(i & 31) * 8}/29", site_id) for i in range(200)]


@pytest.fixture
def parsed(monkeypatch):
    """How many times each value was parsed."""
    count = Counter()

    def parse(v):
        count[v] += 1
        return parse_public_address(v)

    monkeypatch.setattr(_public_addresses, "parse_public_address", parse)
    return count


def test_a_long_list_is_not_compared_pair_by_pair(parsed):
    ips, subnets = _many(uuid4())
    place = compose_site(ips + subnets, [], {}, "198.18.0.17", None)
    assert len(place.rows) == 2200 and place.detected.covered
    assert next(r for r in place.rows if r.address == "198.18.6.55").depth == 1
    assert max(parsed.values()) <= 3


def test_the_used_addresses_of_many_networks_are_not_compared_pair_by_pair(client, parsed):
    site_id = uuid4()
    ips, subnets = _many(site_id)
    networks = [Network(id=uuid4(), subnet=r.row.address, site_id=site_id) for r in subnets]
    with Session(engine) as session:
        in_use = load_addresses_in_use(session, networks, ips)
    # The two ends of a subnet are its own, not somebody's.
    assert {len(in_use[n.id].ips) for n in networks} == {6}
    assert max(parsed.values()) <= 3


def test_what_contains_an_address_is_what_comparing_every_pair_finds():
    values = [
        "0.0.0.0/0", "198.51.100.0/24", "198.51.100.0/25", "198.51.100.128/25", "198.51.100.24/29", "198.51.100.24/30",
        "198.51.100.24", "198.51.100.25", "198.51.100.25", "198.51.100.25/32", "198.51.100.24/29", "203.0.113.0/24",
        "203.0.113.255", "::/0", "2001:db8::/32", "2001:db8::/48", "2001:db8:0:1::/64", "2001:db8::1", "2001:db8:ffff::1",
        "2001:db8::1/128", "::1", "not-an-address", "198.51.100.25/24", "",
    ]
    keys = [address_sort_key(v) for v in values]
    subnets = Subnets(zip(keys, enumerate(values)))
    for value, key in zip(values, keys):
        plain = [(i, v) for i, v in enumerate(values) if contains(v, value)]
        plain.sort(key=lambda found: -int(found[1].split("/")[1]))
        assert list(subnets.around(key)) == plain, value


def test_a_host_reads_only_its_own_rows_with_the_depth_among_them(api, net):
    """Its list leaves out what stands between two of its rows."""
    site = net["site"]["id"]
    for value, holder in (
        ("198.51.100.0/24", {"interface_id": net["nic"]["id"]}), ("198.51.100.0/25", {}),
        ("198.51.100.0/26", {"interface_id": net["nic"]["id"]}), ("198.51.100.7", {"interface_id": net["nic"]["id"]}),
        ("198.51.100.200", {}), ("203.0.113.9", {"interface_id": net["nic"]["id"]}),
    ):
        _record(api, value, site_id=site, **holder)
    host = next(h for h in api.c.get("/api/hosts/overview").json() if h["id"] == net["nic"]["host_id"])
    assert _tree(host["public_addresses"]) == [
        (0, "198.51.100.0/24"), (1, "198.51.100.0/26"), (2, "198.51.100.7"), (0, "203.0.113.9"),
    ]

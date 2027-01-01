"""`docs/demo-workspace.json` is THE complete example (#370, rule 5 of the
root CLAUDE.md): importing it must show everything an export carries, in
every case. Everything here is read from the code — the export's lists, the
row models' fields, the closed sets in `models.py` — so a new table, field or
value fails until the demo has an example of it."""

from __future__ import annotations

import json
import pathlib
import typing

import pytest
from pydantic import BaseModel

import models
from routers.transfer import ImportPayload
from tests import small_demo
from tests.conftest import login, register

DEMO = pathlib.Path(__file__).resolve().parents[2] / "docs" / "demo-workspace.json"

# Fields no demo row needs to set, with the reason. Keep it short: every
# entry is a thing the demo cannot show.
FIELD_EXEMPT: dict[tuple[str, str], str] = {
    ("overlays", "network_ref"): "legacy link to a site network, replaced by `subnet` (#343)",
    ("interfaces", "wifi_ap_ref"): "the one pinned AP of documents before #363, replaced by `wifi_ap_refs`",
    ("networks", "wifi_ref"): "the one Wi-Fi of documents before #576, replaced by `wifi_refs`",
    ("sites", "public_subnet"): "an older document's: an export writes `public_addresses` (#610)",
    ("uplinks", "public_address"): "an older document's: an export writes `public_addresses` (#610)",
}

# Top-level keys that are not a list of rows.
NOT_ROWS = {"schema_id", "exported_at", "exported_by", "wifi_vault"}

# Every closed set in `models.py` (an `ALLOWED_*` constant, plus the tuples
# named here) is either looked for in the demo — (list, field) -> values —
# or exempted with its reason.
CLOSED_SETS: dict[str, tuple[str, str]] = {
    "ALLOWED_HOST_KINDS": ("hosts", "kind"),
    "ALLOWED_HOST_ROLES": ("hosts", "role"),
    "ALLOWED_INTERFACE_ADDRESSING": ("interfaces", "addressing"),
    "NETWORK_KINDS": ("networks", "kind"),
    "ALLOWED_OVERLAY_TOPOLOGIES": ("overlays", "topology"),
    "ALLOWED_OVERLAY_MEMBER_KINDS": ("overlay_members", "kind"),
    "ALLOWED_APPLIANCE_KINDS": ("appliances", "kind"),
    "ALLOWED_PORT_MEDIA": ("appliance_ports", "media"),
    "ALLOWED_PORT_ROLES": ("appliance_ports", "role"),
    "ALLOWED_POE_STANDARDS": ("appliance_ports", "poe_standard"),
    "ALLOWED_BOND_MODES": ("bonds", "mode"),
    "ALLOWED_PANEL_ORDERS": ("panel_blocks", "order"),
    "ALLOWED_PANEL_ALIGNS": ("panel_blocks", "align"),
    "ALLOWED_UPLINK_KINDS": ("uplinks", "kind"),
    "ALLOWED_UPLINK_ROLES": ("uplinks", "role"),
    "ALLOWED_IN_LINE_KINDS": ("in_line_devices", "kind"),
}
CLOSED_SETS_EXEMPT: dict[str, str] = {
    "ALLOWED_BANDS": "a label: nothing behaves differently per band",
    "ALLOWED_SECURITY": "a label within each shape; the shapes are `test_every_wifi_security_shape`",
    "ALLOWED_PORT_SPEEDS": "a label; what a media allows is the media's case",
    "ALLOWED_INTERFACE_MEDIA": "the ports' own; what behaves differently is `test_every_case_of_an_interface_port`",
    "ALLOWED_POE_NEEDS": "the standards plus `unknown`; what behaves differently is `test_every_case_of_poe`",
    "SITE_COLORS": "a colour, picked automatically when unset",
    "ALLOWED_TENANT_ROLES": "workspace membership, not in an export",
    "ALLOWED_TOKEN_ROLES": "service tokens, not in an export",
    "ALLOWED_AUDIT_CATEGORIES": "the audit log, not in an export",
}
NAMED_SETS = ("NETWORK_KINDS", "SITE_COLORS")


@pytest.fixture(scope="module")
def doc() -> dict:
    return json.loads(DEMO.read_text())


@pytest.fixture
def demo_client(make_client):
    c = make_client()
    register(c, "demo")
    login(c, "demo")
    return c


def _row_lists() -> dict[str, type[BaseModel]]:
    """`ImportPayload`'s lists of rows, by key, with their row model."""
    out = {}
    for name, field in ImportPayload.model_fields.items():
        if name in NOT_ROWS:
            continue
        assert typing.get_origin(field.annotation) in (list, typing.List), name
        (row_model,) = typing.get_args(field.annotation)
        out[field.alias or name] = row_model
    return out


def _rows(doc: dict, key: str) -> list[dict]:
    if key == "panel_blocks":
        return [b for a in doc["appliances"] if a.get("panel_layout") for b in a["panel_layout"]["blocks"]]
    return doc[key]


def _assert_imports_cleanly_and_is_a_current_export(client, doc):
    r = client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert r.json()["warnings"] == []
    exported = client.get("/api/export").json()
    assert doc["exported_by"] == "demo", (
        "export the demo from an account named `demo`, not your own (rule 5)"
    )
    exported.pop("exported_at")
    expected = dict(doc)
    expected.pop("exported_at")
    # A direct cable's two ends are stored in UUID order (`_canonical_pair`
    # in routers/host_links.py), fresh on every import: compare the pairs.
    for d in (exported, expected):
        d["host_links"] = sorted(
            min(
                (link["interface_a_ref"], link["interface_b_ref"], [s["device_ref"] for s in link["path"]]),
                (link["interface_b_ref"], link["interface_a_ref"], [s["device_ref"] for s in link["path"]][::-1]),
            )
            for link in d["host_links"]
        )
    # Compared list by list so a failure names the list, not a 2 MB blob.
    assert exported.keys() == expected.keys()
    for key in expected:
        assert exported[key] == expected[key], (
            f"`{key}` is not what an export writes: re-export the demo (rule 5)"
        )


def test_the_demo_imports_cleanly_and_is_a_current_export(demo_client, doc):
    _assert_imports_cleanly_and_is_a_current_export(demo_client, doc)


@pytest.mark.parametrize("key", sorted(_row_lists()))
def test_every_list_has_rows(doc, key):
    assert doc.get(key), f"the demo has no `{key}`: add an example (rule 5)"


def test_every_field_is_shown_by_some_row(doc):
    missing = []
    for key, row_model in _row_lists().items():
        rows = doc.get(key) or []
        for name, field in row_model.model_fields.items():
            alias = field.alias or name
            if field.is_required() or (key, alias) in FIELD_EXEMPT:
                continue
            default = field.get_default(call_default_factory=True)
            if not any(row.get(alias, default) not in (default, None) for row in rows):
                missing.append(f"{key}.{alias}")
    assert not missing, f"no demo row sets: {', '.join(missing)} (rule 5)"


def test_every_closed_set_is_looked_for_or_exempted():
    sets = {n for n in dir(models) if n.startswith("ALLOWED_")} | set(NAMED_SETS)
    unknown = sets - CLOSED_SETS.keys() - CLOSED_SETS_EXEMPT.keys()
    assert not unknown, f"new closed set(s) {sorted(unknown)}: map them in CLOSED_SETS or exempt them"


@pytest.mark.parametrize("const", sorted(CLOSED_SETS))
def test_every_value_of_a_closed_set_is_shown(doc, const):
    key, field = CLOSED_SETS[const]
    seen = {row.get(field) for row in _rows(doc, key)}
    missing = set(getattr(models, const)) - seen
    assert not missing, f"no `{key}` with {field} in {sorted(missing)} (rule 5)"


# The cases no closed set expresses — each one behaves differently from its
# neighbour, so the demo shows both.


def test_wifi_clients_both_pinned_and_roaming(doc):
    on_air = [i for i in doc["interfaces"] if i.get("wifi_ref")]
    assert any(len(i.get("wifi_ap_refs") or []) == 1 for i in on_air), "no client pinned to one AP"
    assert any(len(i.get("wifi_ap_refs") or []) > 1 for i in on_air), "no client joining a set of APs (#363)"
    assert any(not i.get("wifi_ap_refs") for i in on_air), "no roaming client"


def test_every_case_of_a_path(doc):
    """What a cable or a line passes through (#749)."""
    devices = {d["_ref"]: d for d in doc["in_line_devices"]}
    paths = {key: [row["path"] for row in doc[key] if row["path"]] for key in ("appliance_links", "host_links", "uplinks")}
    assert all(paths.values()), "no path on one of the three"
    assert any(len(path) > 1 for path in paths["appliance_links"]), "no cable through several"
    assert any(row["interface_ref"] and row["path"] for row in doc["uplinks"]), "no path on a host's line"
    used = [step["device_ref"] for rows in paths.values() for path in rows for step in path]
    assert any(used.count(ref) > 1 for ref in devices), "no device with several cables"
    assert any(d["positions"] > used.count(ref) for ref, d in devices.items()), "no free position"
    ports = {p["_ref"]: p for p in doc["appliance_ports"]}
    on_poe = {
        (devices[step["device_ref"]]["poe_standard"] is not None, ports[row["port_ref"]]["poe"])
        for row in doc["appliance_links"] for step in row["path"]
        if devices[step["device_ref"]]["kind"] == "poe_injector"
    }
    assert on_poe >= {(True, False), (False, True)}, "an injector after a port with no PoE, one of no known standard after one with it"


def test_networks_with_one_wifi_and_with_several(doc):
    counts = {len(n["wifi_refs"]) for n in doc["networks"]}
    assert {0, 1} <= counts and max(counts) > 1, "no network with several Wi-Fis (#576)"


def test_what_a_scan_leaves_out(doc):
    """#595: a network that leaves out the unknown devices of its DHCP pool,
    and one that doesn't; a device ignored by its MAC and one by its address,
    with a note and without."""
    on = [n for n in doc["networks"] if n["scan_ignores_pool"]]
    assert on and len(on) < len(doc["networks"]) and all(n["dhcp_start"] for n in on)
    ignored = [i for n in doc["networks"] for i in n["scan_ignores"]]
    assert any(i["mac"] for i in ignored) and any(i["ip"] for i in ignored)
    assert any(i["note"] for i in ignored) and any(not i["note"] for i in ignored)


def test_ha_placement_with_and_without_a_known_primary(doc):
    placed = [h for h in doc["hosts"] if h.get("parent_host_refs")]
    assert any(h.get("parent_host_ref") for h in placed), "no VM with a known current node"
    assert any(not h.get("parent_host_ref") for h in placed), "no VM whose current node is unknown"


def test_overlay_routes_matched_exactly_and_by_containment(doc):
    routes = doc["overlay_routes"]
    assert any(r.get("network_ref") for r in routes), "no route on an exact network"
    assert any(not r.get("network_ref") for r in routes), "no supernet route"
    by_subnet: dict[tuple, int] = {}
    for r in routes:
        k = (r["overlay_ref"], r["subnet"])
        by_subnet[k] = by_subnet.get(k, 0) + 1
    assert max(by_subnet.values()) > 1, "no subnet routed by two routers (failover)"


def test_overlay_members_connected_and_not_on_a_host(doc):
    members = doc["overlay_members"]
    assert any(m["connected"] for m in members) and any(not m["connected"] for m in members)
    assert any(not m.get("host_ref") for m in members), "no member outside the inventory"


def test_cables_to_a_port_and_to_an_interface(doc):
    links = doc["appliance_links"]
    assert any(link.get("peer_port_ref") for link in links), "no switch-to-switch cable"
    assert any(link.get("peer_interface_ref") for link in links), "no cable to a host"


def test_bonds_on_a_host_and_on_an_appliance(doc):
    assert any(b.get("host_ref") for b in doc["bonds"])
    assert any(b.get("appliance_ref") for b in doc["bonds"])


def test_vips_with_and_without_a_cluster(doc):
    assert any(v.get("cluster_ref") for v in doc["vips"])
    assert any(not v.get("cluster_ref") for v in doc["vips"])


def test_interfaces_named_and_unnamed(doc):
    assert any(i.get("name") for i in doc["interfaces"])
    assert any(not i.get("name") for i in doc["interfaces"]), "no unnamed interface (#201)"


def test_ports_numbered_unnumbered_and_off_their_place(doc):
    """#519: a port that prints no number, and one printing another than its
    place (fw-colo: SFP+ and USB unnumbered, RJ45 counted from 1)."""
    ports = doc["appliance_ports"]
    assert any(p.get("printed_number") is None and p["number"] != 0 for p in ports)
    assert any(p.get("printed_number") not in (None, p["number"]) for p in ports)


def test_one_number_twice_on_an_appliance_with_two_prefixes(doc):
    """#636: sw-spine counts each group of ports on its own (`1/1/1`, `1/2/1`);
    its management port has no prefix."""
    [spine] = [a["_ref"] for a in doc["appliances"] if a["name"] == "sw-spine"]
    ports = [p for p in doc["appliance_ports"] if p["appliance_ref"] == spine]
    assert len({p["number_prefix"] for p in ports if p["printed_number"] == 1}) > 2
    assert any(p["number_prefix"] == "" and p["printed_number"] is not None for p in ports)


def test_every_case_of_poe(demo_client, doc):
    """#583: a device its port powers, one whose port is not enough, one whose
    port gives nothing; a need and a supply with no standard recorded; every
    kind of device, an access point, a host and a switch (#634), which
    supplies PoE on its other ports."""
    ports = doc["appliance_ports"]
    assert any(p.get("poe") and not p.get("poe_standard") for p in ports), "no PoE port without a standard"
    needs = [a["poe_needed"] for a in doc["appliances"] if a.get("poe_needed")]
    assert "unknown" in needs and any(n != "unknown" for n in needs)
    assert any(i.get("poe_needed") for i in doc["interfaces"]), "no host powered over PoE"
    takes = {p["appliance_ref"] for p in ports if p.get("poe_needed")}
    assert takes & {p["appliance_ref"] for p in ports if p.get("poe")}, "no switch that takes PoE and supplies it"
    assert demo_client.post("/api/import", json=doc).status_code == 200
    overview = demo_client.get("/api/appliances/overview").json()
    assert {p["poe_in"] for a in overview for p in a["ports"]} == {"powered", "short", "none", None}


def test_every_case_of_a_link_speed(doc, demo_client):
    """#726: a cable whose ends run at different speeds, one whose ends agree,
    one with an end not recorded, and a host-host one with both."""
    assert demo_client.post("/api/import", json=doc).status_code == 200
    cabled = [
        i for h in demo_client.get("/api/hosts/overview").json()
        for i in h["interfaces"] if i["cabled_to"]
    ]
    both = [i for i in cabled if i["link_speed"]]
    assert any(i["speed"] != i["cabled_to"]["speed"] for i in both), "no cable with a slower end"
    assert any(i["speed"] == i["cabled_to"]["speed"] for i in both), "no cable whose ends agree"
    assert any(i["link_speed"] is None for i in cabled), "no cable with an end not recorded"
    assert any(i["cabled_to"]["host_id"] for i in both), "no host-host cable with both speeds"


def test_every_case_of_an_interface_port(doc, demo_client):
    """#726: an interface of each plug (copper, SFP cage, QSFP cage, USB), a
    cable between two types that don't take the same plug, and a cabled
    interface whose type is not recorded."""
    assert demo_client.post("/api/import", json=doc).status_code == 200
    ifaces = [i for h in demo_client.get("/api/hosts/overview").json() for i in h["interfaces"]]
    recorded = {i["media"] for i in ifaces}
    for plug in ({"RJ45"}, {"SFP", "SFP+", "SFP28"}, {"QSFP", "QSFP28"}, {"USB"}):
        assert recorded & plug, f"no interface of {sorted(plug)}"
    ends = [(i["media"], i["cabled_to"]["media"]) for i in ifaces if i["cabled_to"]]
    assert any(a and b and (a == "RJ45") != (b == "RJ45") for a, b in ends), "no cable between two plugs"
    assert any(a is None and b for a, b in ends), "no cabled interface with no type recorded"


def test_ports_named_by_media_alone_and_unnumbered(doc):
    """#519, the names past "Port N": an unnumbered port alone of its media
    on its appliance is named by the media ("USB"), one with no media is an
    "Unnumbered port" (sw-colo). Labelled ones count toward "alone"."""
    unnumbered = [
        p for p in doc["appliance_ports"]
        if p.get("printed_number") is None and not (p["number"] == 0 and p.get("role") == "uplink")
    ]
    share: dict[tuple[str, str | None], int] = {}
    for p in unnumbered:
        key = (p["appliance_ref"], p.get("media"))
        share[key] = share.get(key, 0) + 1
    named = [p for p in unnumbered if not p.get("label")]
    assert any(p.get("media") and share[(p["appliance_ref"], p["media"])] == 1 for p in named)
    assert any(not p.get("media") for p in named)


def test_no_wifi_vault(doc):
    """All or nothing per scope (#351): a vault would turn every password
    into an envelope nobody can open without the passphrase."""
    assert doc.get("wifi_vault") is None


def test_every_wifi_security_shape(doc):
    """A pre-shared-key network carries its password or says it isn't
    recorded (#706), an Enterprise one (802.1X, #518) has none: they read,
    join and print differently."""
    wifis = doc["wifis"]
    assert any(w.get("security") in models.PSK_SECURITY and w.get("password") for w in wifis)
    assert any(w.get("security") in models.PSK_SECURITY and not w.get("password") for w in wifis), (
        "no Wi-Fi whose password isn't recorded"
    )
    assert any(w.get("security") in models.ENTERPRISE_SECURITY and not w.get("password") for w in wifis), (
        "no Enterprise Wi-Fi"
    )


def test_a_cloud_site_with_a_vm_on_no_node(doc):
    """#528: at a cloud site a VM has no node to record, and that is not a gap."""
    cloud = {s["_ref"] for s in doc["sites"] if s.get("cloud")}
    assert cloud, "no cloud site"
    nets = {n["_ref"] for n in doc["networks"] if n.get("site_ref") in cloud}
    hosts = {i["host_ref"] for i in doc["interfaces"] if i.get("network_ref") in nets}
    assert any(
        h["_ref"] in hosts and h["kind"] == "virtual" and not h.get("parent_host_refs") and not h.get("parent_host_ref")
        for h in doc["hosts"]
    ), "no VM on no node at a cloud site"


def test_a_site_with_a_position_and_one_without(doc):
    """#572: the Home draws the two apart, and only the mix shows its switch."""
    placed = {s.get("latitude") is not None for s in doc["sites"]}
    assert placed == {True, False}, "the demo needs a site with a position and one without"


def test_an_unmanaged_appliance(doc):
    """#529: an unmanaged switch has no management address, and that is not a gap."""
    assert any(not a.get("managed", True) and not a.get("management_ip") for a in doc["appliances"]), "no unmanaged appliance"


def test_virtual_appliances_with_and_without_a_known_node(demo_client, doc):
    """#584: a router and a switch that run as a VM, one whose current node is
    known and one that may run on several; and a pair behind the gateway's VIP
    (#598), which nothing records: the overview derives it."""
    # A cloud component is virtual too, and never has a node (#717).
    virtual = [a for a in doc["appliances"] if a.get("virtual") and a["kind"] in {"router", "switch"}]
    assert {a["kind"] for a in virtual} == {"router", "switch"}
    assert any(a.get("parent_ref") for a in virtual), "no virtual appliance with a known current node"
    assert any(len(a["parent_refs"]) > 1 and not a.get("parent_ref") for a in virtual), "none whose node is unknown"
    ports = [p for p in doc["appliance_ports"] if p["appliance_ref"] in {a["_ref"] for a in virtual}]
    assert any(p.get("mac") for p in ports) and any(p.get("bridge_refs") for p in ports)
    assert demo_client.post("/api/import", json=doc).status_code == 200
    overview = demo_client.get("/api/appliances/overview").json()
    assert any(a["pair"] for a in overview), "no pair behind a virtual address"


def test_cloud_sites(demo_client, doc):
    """#717: subnets that go out through an Internet and a NAT gateway, one
    with no way out and one not recorded; a tunnel to the provider's VPN
    gateway and a machine that routes the mesh, which only the overviews say;
    and a site placed by its region alone."""
    cloud = {s["_ref"]: s for s in doc["sites"] if s["cloud"]}
    assert any(s["region"] and s["zone"] and s["latitude"] is not None for s in cloud.values())
    assert any(s["region"] and s["latitude"] is None for s in cloud.values()), "no site placed by its region"
    kind = {a["_ref"]: a["kind"] for a in doc["appliances"]}
    subnets = [n for n in doc["networks"] if n["site_ref"] in cloud]
    assert {"igw", "natgw"} <= {kind.get(n["way_out_ref"]) for n in subnets}
    assert any(n["no_way_out"] for n in subnets)
    assert any(not n["no_way_out"] and not n["way_out_ref"] for n in subnets)
    assert any(r["site_ref"] in cloud for r in doc["overlay_routes"]), "no mesh reaches a cloud site"
    assert demo_client.post("/api/import", json=doc).status_code == 200
    overview = demo_client.get("/api/appliances/overview").json()
    assert any(a["tunnels"] for a in overview), "no tunnel ends on a VPN gateway"


def test_internet_lines_on_a_port_and_on_a_host(doc):
    """#597: a line comes in at a router's WAN port, a virtual one's included,
    or straight at a host's interface."""
    lines = doc["uplinks"]
    assert any(u.get("interface_ref") for u in lines), "no host connected directly to the Internet"
    virtual = {a["_ref"] for a in doc["appliances"] if a.get("virtual")}
    on = {p["appliance_ref"] for p in doc["appliance_ports"] if p["_ref"] in {u.get("port_ref") for u in lines}}
    assert on & virtual and on - virtual, "no line on a virtual router, or none on a physical one"


def test_public_addresses_at_every_place_and_on_every_holder(doc):
    """#610: an address comes in on a line or at the site itself, and is on an
    interface, a VIP, an appliance's port or nobody; a subnet as well as an IP."""
    rows = doc["public_addresses"]
    for key in ("site_ref", "uplink_ref", "interface_ref", "vip_ref", "port_ref"):
        assert any(r.get(key) for r in rows), f"no public address with {key}"
    assert any(not (r.get("interface_ref") or r.get("vip_ref") or r.get("port_ref")) for r in rows)
    assert any("/" in r["address"] for r in rows) and any("/" not in r["address"] for r in rows)


def test_an_access_point_with_no_ports_but_its_uplink(doc):
    """#642: its panel is recorded and empty, unlike one never laid out."""
    aps = [a for a in doc["appliances"] if a["kind"] == "ap"]
    empty = [a for a in aps if a.get("panel_layout") == {"blocks": []}]
    assert empty, "no access point with an empty panel"
    for a in empty:
        assert [p["number"] for p in doc["appliance_ports"] if p["appliance_ref"] == a["_ref"]] == [0]


def test_a_host_whose_site_comes_from_where_it_runs(demo_client, doc):
    """A VM with no address stands at the site of the node it runs on, one on
    no node yet at the site of its cluster's other members."""
    addressed = {i["host_ref"] for i in doc["interfaces"] if i.get("network_ref")}
    bare = [h for h in doc["hosts"] if h["_ref"] not in addressed]
    names = {h["hostname"] for h in bare if h.get("parent_host_refs")}, {
        h["hostname"] for h in bare if h.get("cluster_ref") and not h.get("parent_host_refs")}
    assert all(names), "no host without an address on a node, or in a cluster"
    assert demo_client.post("/api/import", json=doc).status_code == 200
    sited = {h["hostname"] for h in demo_client.get("/api/hosts/overview").json() if h["site_id"]}
    assert names[0] & sited and names[1] & sited


def test_a_router_with_an_integrated_access_point(doc):
    """#630: a client joins it by name, one roams on its Wi-Fi, and an access
    point is uplinked to it over the air."""
    routers = {a["_ref"]: a for a in doc["appliances"] if a.get("integrated_ap")}
    assert routers, "no router with an integrated access point"
    ssids = {w for a in routers.values() for w in a["wifi_refs"]}
    clients = [i for i in doc["interfaces"] if i.get("wifi_ref") in ssids]
    assert any(set(i["wifi_ap_refs"]) & set(routers) for i in clients), "no client joining the router by name"
    assert any(not i["wifi_ap_refs"] for i in clients), "no client roaming on its Wi-Fi"
    assert any(a.get("wireless_uplink_ref") in routers for a in doc["appliances"]), "no access point uplinked to it"


def test_a_bridge_and_a_vlan_on_another_interface(doc):
    """One link says both (#649); the VLAN is the tagged one."""
    on_another = {bool(i["tagged"]) for i in doc["interfaces"] if i["bridged_to_ref"]}
    assert on_another == {True, False}


# The small demo (#683): the part of the demo that fits the free plan of the
# hosted IPMaze, cut from it by `small_demo.py`.

# The free plan's limits, by list of the document, as published at
# https://app.ipmaze.net/plan/plans.json, and no documentation pages. Copied:
# a change there comes here.
FREE_PLAN = {
    "sites": 1, "networks": 8, "hosts": 64, "vips": 32,
    "clusters": 4, "labels": 32, "wifis": 2, "appliances": 8,
    "pages": 0,
}


@pytest.fixture(scope="module")
def small_doc() -> dict:
    return json.loads(small_demo.SMALL.read_text())


def test_the_small_demo_is_cut_from_the_demo():
    assert small_demo.SMALL.read_text() == small_demo.render(), (
        "the demo changed: run `uv run python -m tests.small_demo` in backend/ (rule 5)"
    )


def test_the_small_demo_imports_cleanly_and_is_a_current_export(demo_client, small_doc):
    _assert_imports_cleanly_and_is_a_current_export(demo_client, small_doc)


def test_the_small_demo_fits_the_free_plan(small_doc):
    over = {k: f"{len(small_doc[k])}/{limit}" for k, limit in FREE_PLAN.items() if len(small_doc[k]) > limit}
    assert not over, f"over the free plan: {over}; drop some rows in small_demo.py"


def test_the_small_demo_leaves_room_to_add_to_it(small_doc):
    """Whoever tries IPMaze with it wants to add a host or a network too."""
    full = [k for k in ("networks", "hosts", "vips", "clusters", "labels", "appliances")
            if len(small_doc[k]) >= FREE_PLAN[k]]
    assert not full, f"no room left for: {full}; drop some rows in small_demo.py"

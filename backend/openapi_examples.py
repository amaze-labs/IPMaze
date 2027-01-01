"""One request example per create, in `/openapi.json` (#421).

Copied from `docs/demo-workspace.json` — invented data, and coherent: a
gateway inside its subnet, a speed its media runs at, an address in its
network. That is what lets a schema-driven tool get past the cross-field
rules the schema itself can't express. `tests/test_openapi_examples.py`
checks every value against its demo row and every example against its
model, so the two can't drift. (The image carries no `docs/`: the examples
live here, the test reads the demo.)

The demo links rows by refs; a request takes ids, which only a create can
return. An id here is a placeholder, named after what it stands for — the
create's link (`links` on its 201) says where the real one comes from.
"""

from __future__ import annotations

from uuid import NAMESPACE_URL, uuid5


def placeholder_id(of: str) -> str:
    """A stable, recognisably fake id for "the id of `of`"."""
    return str(uuid5(NAMESPACE_URL, f"ipmaze-example:{of}"))


# Schema name -> (demo list, the demo row's `_ref` / identifying key, the
# example body). Keys ending in `_id` / `_ids` are placeholders; every other
# value is the demo row's own.
EXAMPLES: dict[str, tuple[str, dict, dict]] = {
    "SiteCreate": ("sites", {"_ref": "s_0"}, {
        "name": "Home lab",
        "description": "Rack in the basement: Proxmox cluster, NAS, Kubernetes.",
        "latitude": 52.0907, "longitude": 5.1214,
        "download_mbps": 1000.0, "upload_mbps": 500.0,
        "color": "blue",
    }),
    "WifiCreate": ("wifis", {"_ref": "w_0"}, {
        "ssid": "home-wifi", "description": "Family devices",
        "password": "correct-horse-battery-7", "band": "5 Ghz", "security": "WPA3",
    }),
    "LabelCreate": ("labels", {"_ref": "l_0"}, {
        "name": "ssh", "description": "Reachable over SSH, goes in ~/.ssh/config",
    }),
    "ClusterCreate": ("clusters", {"_ref": "c_0"}, {
        "name": "pve", "description": "Proxmox VE, three nodes",
    }),
    "NetworkCreate": ("networks", {"_ref": "n_0"}, {
        "subnet": "10.10.10.0/24", "description": "Servers", "gateway": "10.10.10.1",
        "dhcp_start": "10.10.10.230", "dhcp_end": "10.10.10.250", "dhcp_dns": ["10.10.10.53"],
        "vlan": 10, "kind": "site", "site_id": placeholder_id("site"),
    }),
    "HostCreate": ("hosts", {"_ref": "h_0"}, {
        "hostname": "pve-01", "description": "Proxmox VE node", "kind": "physical", "role": "server",
        "cluster_id": placeholder_id("cluster"), "label_ids": [placeholder_id("label")],
    }),
    "InterfaceCreate": ("interfaces", {"_ref": "if_2"}, {
        "name": "ipmi", "ip": "10.10.99.21", "mac": "02:00:5E:10:00:02", "addressing": "static",
        "host_id": placeholder_id("host"), "network_id": placeholder_id("network"),
    }),
    "VipCreate": ("vips", {"hostname": "k8s-api"}, {
        "hostname": "k8s-api", "description": "kube-vip, API server", "ip": "10.10.10.20",
        "network_id": placeholder_id("network"), "cluster_id": placeholder_id("cluster"),
    }),
    "IpReservationCreate": ("ip_reservations", {"ip": "10.10.10.40"}, {
        "ip": "10.10.10.40", "note": "for the second NAS", "network_id": placeholder_id("network"),
    }),
    "ScanIgnoreCreate": ("networks.scan_ignores", {"note": "Guest phone"}, {
        "mac": "02:00:5E:10:00:D0", "note": "Guest phone",
    }),
    "SiteVpnCreate": ("site_vpns", {"ip_a": "10.255.0.1"}, {
        "ip_a": "10.255.0.1", "ip_b": "10.255.0.2",
        "site_a_id": placeholder_id("site"), "site_b_id": placeholder_id("other site"),
    }),
    "NetworkApplianceCreate": ("appliances", {"_ref": "ap_1"}, {
        "kind": "switch", "name": "sw-core", "model": "24 × 1G RJ45 PoE + 4 × SFP+",
        "management_ip": "10.10.99.2",
        "site_id": placeholder_id("site"), "management_network_id": placeholder_id("network"),
    }),
    "ApplianceDuplicate": ("appliances", {"_ref": "ap_5"}, {
        "name": "sw-office", "site_id": placeholder_id("other site"),
    }),
    "AppliancePortCreate": ("appliance_ports", {"_ref": "port_0"}, {
        "number": 1, "label": "WAN", "speed": "2.5G", "media": "RJ45", "poe": False, "role": "wan",
    }),
    "UplinkWrite": ("uplinks", {"port_ref": "port_0"}, {
        "kind": "fiber", "role": "primary", "carrier": "Fibra Uno",
        "download_mbps": 1000.0, "upload_mbps": 300.0,
    }),
    "PublicAddressCreate": ("public_addresses", {"address": "203.0.113.50"}, {
        "address": "203.0.113.50",
        "site_id": placeholder_id("site"), "interface_id": placeholder_id("interface"),
    }),
    "BondCreate": ("bonds", {"_ref": "b_0"}, {
        "name": "bond0", "mode": "lacp",
        "host_id": placeholder_id("host"), "member_ids": [placeholder_id("interface"), placeholder_id("other interface")],
    }),
    "InLineDeviceCreate": ("in_line_devices", {"_ref": "il_0"}, {
        "kind": "patch_panel", "name": "pp-rack", "model": "24 × RJ45 keystone, 1U",
        "description": "Basement rack, the runs to the rooms", "positions": 24,
        "site_id": placeholder_id("site"),
    }),
    "PageCreate": ("pages", {"_ref": "pg_2"}, {
        "title": "Restore a VM from backup",
    }),
    "OverlayCreate": ("overlays", {"_ref": "o_0"}, {
        "name": "mesh", "provider": "netbird", "topology": "mesh",
        "description": "Mesh VPN between the sites and the laptops", "subnet": "100.92.0.0/16",
    }),
    "OverlayMemberCreate": ("overlay_members", {"_ref": "om_0"}, {
        "name": "pve-01", "kind": "server", "is_router": True, "connected": True,
        "client_version": "0.36.5", "host_id": placeholder_id("host"),
    }),
    "OverlayRouteCreate": ("overlay_routes", {"name": "home", "router_member_ref": "om_0"}, {
        "subnet": "10.10.0.0/16", "name": "home", "metric": 100, "masquerade": True, "enabled": True,
        "site_id": placeholder_id("site"), "router_member_id": placeholder_id("overlay member"),
    }),
}

# What an integration sends: no record, so no demo row to copy. Its `subnet` is
# a network of the demo's first site.
REPORTS: dict[str, dict] = {
    "ScanReport": {
        "subnet": "10.10.10.0/24", "method": "arp", "interval_seconds": 3600, "excluded": ["10.10.10.200/29"],
        "answers": [{
            "ip": "10.10.10.57", "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "Example Devices, Inc."}],
            "name": "printer-02.lan",
        }],
    },
}

SUMMARY = "From the demo workspace"
DESCRIPTION = "A record of `docs/demo-workspace.json`, the demo's invented data."
IDS = (
    " Its ids are placeholders: use the `id` the create of that record answered "
    "(each create's 201 links to the operations that take it)."
)


def _has_ids(body: dict) -> bool:
    return any(k.endswith(("_id", "_ids")) for k in body)


def apply(schema: dict) -> None:
    """Put each example on the request body of every operation that takes
    its schema."""
    for item in schema["paths"].values():
        for op in item.values():
            media = op.get("requestBody", {}).get("content", {}).get("application/json")
            if not media:
                continue
            name = media.get("schema", {}).get("$ref", "").rsplit("/", 1)[-1]
            if name in EXAMPLES:
                body = EXAMPLES[name][2]
                description = DESCRIPTION + (IDS if _has_ids(body) else "")
                media["examples"] = {"demo": {"summary": SUMMARY, "description": description, "value": body}}
            elif name in REPORTS:
                media["examples"] = {"report": {"summary": "What an integration sends", "value": REPORTS[name]}}

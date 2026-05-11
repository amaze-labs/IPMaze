"""Generate a realistic ipmaze-export-v1 JSON document with:
  - 3 sites
  - 10 Wi-Fi networks (some shared across sites)
  - 15 labels
  - 20 networks (8 + 6 + 6 split across the sites)
  - 100 hosts
  - ~118 interfaces (some hosts are multi-homed)
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path


# ============================================================
#  SITES (3)
# ============================================================
sites = [
    {
        "_ref": "s_0",
        "name": "Azzate HQ",
        "description": "Main office and primary on-prem deployment.",
        "latitude": 45.7833,
        "longitude": 8.85,
        "image_base64": None,
        "download_mbps": 1000,
        "upload_mbps": 300,
    },
    {
        "_ref": "s_1",
        "name": "Milano DC",
        "description": "Datacenter colocation (Aruba). 10G uplink, dual ISP.",
        "latitude": 45.4642,
        "longitude": 9.19,
        "image_base64": None,
        "download_mbps": 10000,
        "upload_mbps": 10000,
    },
    {
        "_ref": "s_2",
        "name": "Lugano Lab",
        "description": "Secondary office + R&D lab across the border.",
        "latitude": 46.0033,
        "longitude": 8.96,
        "image_base64": None,
        "download_mbps": 500,
        "upload_mbps": 100,
    },
]


# ============================================================
#  WIFIS (10) — some are shared across networks of different sites
# ============================================================
wifis = [
    {"_ref": "w_0", "ssid": "Azzate-Corp",     "description": "Corporate Wi-Fi", "password": "AzzateCorp2026!", "band": "2.4 Ghz, 5 Ghz", "security": "WPA2"},
    {"_ref": "w_1", "ssid": "Azzate-Guest",    "description": "Guest Wi-Fi (captive portal)", "password": "guest1234", "band": "5 Ghz", "security": "WPA2"},
    {"_ref": "w_2", "ssid": "Azzate-IoT",      "description": "IoT devices only", "password": "iot-secret-2026", "band": "2.4 Ghz", "security": "WPA2"},
    {"_ref": "w_3", "ssid": "Milano-Mgmt",     "description": "DC out-of-band management", "password": "mgmt-secure-pw", "band": "5 Ghz", "security": "WPA3"},
    {"_ref": "w_4", "ssid": "Milano-DMZ",      "description": "DMZ wireless segment", "password": "dmz2026pass", "band": "5 Ghz", "security": "WPA3"},
    {"_ref": "w_5", "ssid": "Lugano-Lab",      "description": "Lab Wi-Fi (5 GHz + fallback)", "password": "labpass!", "band": "2.4 Ghz, 5 Ghz", "security": "WPA2"},
    {"_ref": "w_6", "ssid": "Lugano-Guest",    "description": "Lab guest access",   "password": "lugguest",       "band": "5 Ghz",          "security": "WPA2"},
    {"_ref": "w_7", "ssid": "VoIP",            "description": "VoIP phones — shared across all sites", "password": "voip-shared-pw", "band": "5 Ghz", "security": "WPA2"},
    {"_ref": "w_8", "ssid": "IPMaze-AP-Mgmt",  "description": "AP / switch management — shared",       "password": "ap-mgmt-pw",     "band": "5 Ghz", "security": "WPA3"},
    {"_ref": "w_9", "ssid": "Cameras",         "description": "IP cameras only",     "password": "campass2026",    "band": "5 Ghz",          "security": "WPA2"},
]


# ============================================================
#  LABELS (15)
# ============================================================
label_names = [
    "DNS server", "Web server", "Database", "File server", "Hypervisor",
    "Switch", "Firewall", "Access Point", "Camera", "Printer",
    "IoT", "VoIP phone", "Backup", "Workstation", "Server",
]
labels = [{"_ref": f"l_{i}", "name": n, "description": None} for i, n in enumerate(label_names)]
label_ref = {n: f"l_{i}" for i, n in enumerate(label_names)}


# ============================================================
#  NETWORKS (20)
# ============================================================
networks = [
    # ----- Azzate (8) -----
    {"_ref": "n_0", "subnet": "10.10.0.0/24",  "description": "Mgmt + APs + switches", "gateway": "10.10.0.1",  "dhcp_start": "10.10.0.100",  "dhcp_end": "10.10.0.200",  "dhcp_dns": ["10.10.30.2", "10.10.30.3"], "vlan": 1,   "site_ref": "s_0", "wifi_ref": "w_8"},
    {"_ref": "n_1", "subnet": "10.10.10.0/24", "description": "Corporate clients",     "gateway": "10.10.10.1", "dhcp_start": "10.10.10.100", "dhcp_end": "10.10.10.200", "dhcp_dns": ["10.10.30.2", "10.10.30.3"], "vlan": 10,  "site_ref": "s_0", "wifi_ref": "w_0"},
    {"_ref": "n_2", "subnet": "10.10.20.0/24", "description": "VoIP phones",           "gateway": "10.10.20.1", "dhcp_start": "10.10.20.100", "dhcp_end": "10.10.20.200", "dhcp_dns": ["10.10.30.2"], "vlan": 20,  "site_ref": "s_0", "wifi_ref": "w_7"},
    {"_ref": "n_3", "subnet": "10.10.30.0/24", "description": "Servers (DNS, web…)",   "gateway": "10.10.30.1", "dhcp_start": None,           "dhcp_end": None,           "dhcp_dns": None,            "vlan": 30,  "site_ref": "s_0", "wifi_ref": None},
    {"_ref": "n_4", "subnet": "10.10.40.0/24", "description": "IoT devices",           "gateway": "10.10.40.1", "dhcp_start": "10.10.40.50",  "dhcp_end": "10.10.40.250", "dhcp_dns": ["10.10.30.2"], "vlan": 40,  "site_ref": "s_0", "wifi_ref": "w_2"},
    {"_ref": "n_5", "subnet": "10.10.50.0/24", "description": "Guest Wi-Fi",           "gateway": "10.10.50.1", "dhcp_start": "10.10.50.50",  "dhcp_end": "10.10.50.250", "dhcp_dns": ["1.1.1.1", "8.8.8.8"], "vlan": 50,  "site_ref": "s_0", "wifi_ref": "w_1"},
    {"_ref": "n_6", "subnet": "10.10.60.0/24", "description": "IP cameras",            "gateway": "10.10.60.1", "dhcp_start": "10.10.60.100", "dhcp_end": "10.10.60.200", "dhcp_dns": ["10.10.30.2"], "vlan": 60,  "site_ref": "s_0", "wifi_ref": "w_9"},
    {"_ref": "n_7", "subnet": "10.10.70.0/24", "description": "Storage / NAS",         "gateway": "10.10.70.1", "dhcp_start": None,           "dhcp_end": None,           "dhcp_dns": None,            "vlan": 70,  "site_ref": "s_0", "wifi_ref": None},
    # ----- Milano (6) -----
    {"_ref": "n_8",  "subnet": "10.20.0.0/24",  "description": "DC mgmt",       "gateway": "10.20.0.1",  "dhcp_start": "10.20.0.100",  "dhcp_end": "10.20.0.200",  "dhcp_dns": ["10.20.0.2"], "vlan": 100, "site_ref": "s_1", "wifi_ref": "w_3"},
    {"_ref": "n_9",  "subnet": "10.20.10.0/24", "description": "DMZ",           "gateway": "10.20.10.1", "dhcp_start": None,           "dhcp_end": None,           "dhcp_dns": None,           "vlan": 110, "site_ref": "s_1", "wifi_ref": "w_4"},
    {"_ref": "n_10", "subnet": "10.20.20.0/24", "description": "Web frontends", "gateway": "10.20.20.1", "dhcp_start": None,           "dhcp_end": None,           "dhcp_dns": None,           "vlan": 120, "site_ref": "s_1", "wifi_ref": None},
    {"_ref": "n_11", "subnet": "10.20.30.0/24", "description": "Database tier", "gateway": "10.20.30.1", "dhcp_start": None,           "dhcp_end": None,           "dhcp_dns": None,           "vlan": 130, "site_ref": "s_1", "wifi_ref": None},
    {"_ref": "n_12", "subnet": "10.20.40.0/24", "description": "Backup network","gateway": "10.20.40.1", "dhcp_start": None,           "dhcp_end": None,           "dhcp_dns": None,           "vlan": 140, "site_ref": "s_1", "wifi_ref": None},
    {"_ref": "n_13", "subnet": "10.20.50.0/24", "description": "Internal mgmt", "gateway": "10.20.50.1", "dhcp_start": "10.20.50.100", "dhcp_end": "10.20.50.200", "dhcp_dns": ["10.20.0.2"], "vlan": 150, "site_ref": "s_1", "wifi_ref": None},
    # ----- Lugano (6) -----
    {"_ref": "n_14", "subnet": "10.30.0.0/24",  "description": "Lugano mgmt",    "gateway": "10.30.0.1",  "dhcp_start": "10.30.0.100",  "dhcp_end": "10.30.0.200",  "dhcp_dns": ["10.10.30.2"], "vlan": 200, "site_ref": "s_2", "wifi_ref": "w_8"},
    {"_ref": "n_15", "subnet": "10.30.10.0/24", "description": "Lab clients",    "gateway": "10.30.10.1", "dhcp_start": "10.30.10.100", "dhcp_end": "10.30.10.200", "dhcp_dns": ["10.10.30.2"], "vlan": 210, "site_ref": "s_2", "wifi_ref": "w_5"},
    {"_ref": "n_16", "subnet": "10.30.20.0/24", "description": "Test / dev",     "gateway": "10.30.20.1", "dhcp_start": "10.30.20.100", "dhcp_end": "10.30.20.200", "dhcp_dns": ["10.10.30.2"], "vlan": 220, "site_ref": "s_2", "wifi_ref": None},
    {"_ref": "n_17", "subnet": "10.30.30.0/24", "description": "Lab IoT",        "gateway": "10.30.30.1", "dhcp_start": "10.30.30.50",  "dhcp_end": "10.30.30.250", "dhcp_dns": ["10.10.30.2"], "vlan": 230, "site_ref": "s_2", "wifi_ref": None},
    {"_ref": "n_18", "subnet": "10.30.40.0/24", "description": "Lab guest",      "gateway": "10.30.40.1", "dhcp_start": "10.30.40.50",  "dhcp_end": "10.30.40.250", "dhcp_dns": ["1.1.1.1", "8.8.8.8"], "vlan": 240, "site_ref": "s_2", "wifi_ref": "w_6"},
    {"_ref": "n_19", "subnet": "10.30.50.0/24", "description": "Lab VoIP",       "gateway": "10.30.50.1", "dhcp_start": "10.30.50.100", "dhcp_end": "10.30.50.200", "dhcp_dns": ["10.10.30.2"], "vlan": 250, "site_ref": "s_2", "wifi_ref": "w_7"},
]


# ============================================================
#  HOSTS + INTERFACES (helper-driven)
# ============================================================
ip_counter: dict[str, dict] = {}
for n in networks:
    base = n["subnet"].rsplit(".", 1)[0]
    # Start at .2 (gateway is .1, the DHCP pool starts >= .50)
    ip_counter[n["_ref"]] = {"base": base, "next": 2}


def next_ip(net_ref: str) -> str:
    ic = ip_counter[net_ref]
    ip = f"{ic['base']}.{ic['next']}"
    ic["next"] += 1
    return ip


def gen_mac(idx: int) -> str:
    """AA:BB:CC:XX:YY:ZZ where the last 3 bytes encode the counter."""
    return (
        f"AA:BB:CC:"
        f"{(idx >> 16) & 0xFF:02X}:"
        f"{(idx >> 8) & 0xFF:02X}:"
        f"{idx & 0xFF:02X}"
    )


hosts: list[dict] = []
interfaces: list[dict] = []
mac_counter = [0]


def add_host(
    hostname: str,
    kind: str,  # "physical" | "virtual" | "vip"
    label_names_list: list[str],
    description: str | None,
    ifaces: list[tuple[str, str, bool]],
) -> None:
    """ifaces = list of (interface_name, network_ref, tagged)"""
    h_ref = f"h_{len(hosts)}"
    hosts.append(
        {
            "_ref": h_ref,
            "hostname": hostname,
            "description": description,
            "kind": kind,
            "label_refs": [label_ref[n] for n in label_names_list],
        }
    )
    for ifname, net_ref, tagged in ifaces:
        mac_counter[0] += 1
        interfaces.append(
            {
                "name": ifname,
                "ip": next_ip(net_ref),
                "mac": gen_mac(mac_counter[0]),
                "tagged": tagged,
                "host_ref": h_ref,
                "network_ref": net_ref,
            }
        )


# -------------------- AZZATE (40 hosts) --------------------
add_host("azz-fw01", "physical", ["Firewall"], "Edge firewall (OPNsense, dual ISP).", [
    ("lan", "n_0", False),
    ("voip", "n_2", False),
    ("servers", "n_3", False),
])
add_host("azz-sw01", "physical", ["Switch"], "Core switch (48 port, 10G uplinks).", [("mgmt", "n_0", False)])
add_host("azz-sw02", "physical", ["Switch"], "Distribution switch (24 port).", [("mgmt", "n_0", False)])
for i in range(1, 7):
    add_host(f"azz-ap0{i}", "physical", ["Access Point"], None, [("mgmt", "n_0", False)])

add_host("azz-esx01", "physical", ["Hypervisor", "Server"], "ESXi node 1 (Dell R740).", [("mgmt", "n_0", False), ("storage", "n_7", False)])
add_host("azz-esx02", "physical", ["Hypervisor", "Server"], "ESXi node 2 (Dell R740).", [("mgmt", "n_0", False), ("storage", "n_7", False)])
add_host("azz-esx03", "physical", ["Hypervisor", "Server"], "ESXi node 3 (HP DL380).",  [("mgmt", "n_0", False), ("storage", "n_7", False)])

add_host("azz-nas01", "physical", ["File server", "Server"], "Synology DS1821+ (primary).", [("lan", "n_0", False), ("data", "n_7", False)])
add_host("azz-nas02", "physical", ["File server", "Server", "Backup"], "TrueNAS (backup target).", [("lan", "n_0", False), ("data", "n_7", False)])

add_host("azz-dns01", "virtual", ["DNS server", "Server"], "Primary DNS (PiHole + unbound).", [("eth0", "n_3", False)])
add_host("azz-dns02", "virtual", ["DNS server", "Server"], "Secondary DNS resolver.",         [("eth0", "n_3", False)])
add_host("azz-web01", "virtual", ["Web server", "Server"], "Internal portal (Nextcloud).",    [("eth0", "n_3", False)])
add_host("azz-web02", "virtual", ["Web server", "Server"], "Internal wiki (BookStack).",      [("eth0", "n_3", False)])
add_host("azz-vm01",  True, ["Server"], "Home Assistant.",         [("eth0", "n_3", False)])
add_host("azz-vm02",  True, ["Server"], "Plex media server.",      [("eth0", "n_3", False)])
add_host("azz-vm03",  True, ["Server"], "Grafana + InfluxDB.",     [("eth0", "n_3", False)])
add_host("azz-vm04",  True, ["Server"], "Unifi controller.",       [("eth0", "n_3", False)])
add_host("azz-vm05",  True, ["Server"], None,                      [("eth0", "n_3", False)])
add_host("azz-vm06",  True, ["Server"], None,                      [("eth0", "n_3", False)])

for i in range(1, 6):
    add_host(f"azz-ws0{i}", "physical", ["Workstation"], None, [("eth0", "n_1", False)])

for i in range(1, 5):
    add_host(f"azz-cam0{i}", "physical", ["Camera"], None, [("wlan0", "n_6", False)])

add_host("azz-prn01", "physical", ["Printer"], "HP LaserJet (shared).", [("lan", "n_1", False)])

for i in range(1, 4):
    add_host(f"azz-voip0{i}", "physical", ["VoIP phone"], None, [("eth0", "n_2", False)])

add_host("azz-iot01", "physical", ["IoT"], "Nest thermostat.",        [("wlan0", "n_4", False)])
add_host("azz-iot02", "physical", ["IoT"], "Hue bridge.",             [("eth0",  "n_4", False)])
add_host("azz-iot03", "physical", ["IoT"], "Roborock smart vacuum.",  [("wlan0", "n_4", False)])


# -------------------- MILANO (35 hosts) --------------------
add_host("mil-fw01", "physical", ["Firewall"], "Datacenter firewall (Fortigate 60F).", [
    ("mgmt",     "n_8",  False),
    ("dmz",      "n_9",  False),
    ("internal", "n_13", False),
])
add_host("mil-sw01", "physical", ["Switch"], "Core switch (Cisco Nexus 9k).", [("mgmt", "n_8", False)])
add_host("mil-sw02", "physical", ["Switch"], "Distribution switch.",          [("mgmt", "n_8", False)])

for i in range(1, 7):
    add_host(
        f"mil-esx0{i}", "physical", ["Hypervisor", "Server"],
        f"ESXi compute node {i}.",
        [("mgmt", "n_8", False), ("backup", "n_12", False)],
    )

for i in range(1, 9):
    add_host(f"mil-dmz{i:02d}", "virtual", ["Web server", "Server"], None, [("eth0", "n_9", False)])

for i in range(1, 5):
    add_host(f"mil-www0{i}", "virtual", ["Web server", "Server"], f"Public web frontend (app{i}).", [("eth0", "n_10", False)])

add_host("mil-db01", "virtual", ["Database", "Server"], "PostgreSQL primary.",   [("eth0", "n_11", False)])
add_host("mil-db02", "virtual", ["Database", "Server"], "PostgreSQL replica 1.", [("eth0", "n_11", False)])
add_host("mil-db03", "virtual", ["Database", "Server"], "PostgreSQL replica 2.", [("eth0", "n_11", False)])
add_host("mil-db04", "virtual", ["Database", "Server"], "MariaDB primary.",      [("eth0", "n_11", False)])
add_host("mil-db05", "virtual", ["Database", "Server"], "MariaDB replica.",      [("eth0", "n_11", False)])
add_host("mil-db06", "virtual", ["Database", "Server"], "Redis cluster node.",   [("eth0", "n_11", False)])

for i in range(1, 5):
    add_host(f"mil-bkp0{i}", "physical", ["Backup", "Server"], f"Backup target {i}.", [("eth0", "n_12", False)])

add_host("mil-mon01",    True, ["Server"], "Prometheus + Grafana.",     [("eth0", "n_13", False)])
add_host("mil-mon02",    True, ["Server"], "Loki + Alertmanager.",      [("eth0", "n_13", False)])
add_host("mil-jump01",   True, ["Server"], "Jump host (bastion).",      [("eth0", "n_8",  False)])
add_host("mil-deploy01", "virtual", ["Server"], "Deployment / CI worker.",   [("eth0", "n_13", False)])


# -------------------- LUGANO (25 hosts) --------------------
add_host("lug-fw01", "physical", ["Firewall"], "Lugano edge router (pfSense).", [
    ("mgmt", "n_14", False),
    ("lab",  "n_15", False),
])
add_host("lug-sw01", "physical", ["Switch"], "Lab switch (24 port).", [("mgmt", "n_14", False)])
for i in range(1, 4):
    add_host(f"lug-ap0{i}", "physical", ["Access Point"], None, [("mgmt", "n_14", False)])

add_host("lug-esx01", "physical", ["Hypervisor", "Server"], "Lab ESXi node 1.", [("mgmt", "n_14", False), ("test", "n_16", False)])
add_host("lug-esx02", "physical", ["Hypervisor", "Server"], "Lab ESXi node 2.", [("mgmt", "n_14", False), ("test", "n_16", False)])

for i in range(1, 7):
    add_host(f"lug-vm0{i}", "virtual", ["Server"], f"Test VM {i}.", [("eth0", "n_16", False)])

for i in range(1, 5):
    add_host(f"lug-ws0{i}", "physical", ["Workstation"], None, [("eth0", "n_15", False)])

add_host("lug-srv01", "physical", ["Server"], "Lab Ubuntu server (bare metal).", [("eth0", "n_15", False)])
add_host("lug-srv02", "physical", ["Server"], "Lab Windows server.",             [("eth0", "n_15", False)])
add_host("lug-srv03", "physical", ["Server"], "Lab Proxmox node.",               [("eth0", "n_15", False)])

add_host("lug-iot01", "physical", ["IoT"], "Lab thermometer.",          [("wlan0", "n_17", False)])
add_host("lug-iot02", "physical", ["IoT"], "Lab air-quality sensor.",   [("wlan0", "n_17", False)])

add_host("lug-voip01", "physical", ["VoIP phone"], None, [("eth0", "n_19", False)])
add_host("lug-voip02", "physical", ["VoIP phone"], None, [("eth0", "n_19", False)])

add_host("lug-prn01", "physical", ["Printer"], "Lab printer.", [("eth0", "n_15", False)])


# ============================================================
#  ASSEMBLE
# ============================================================
document = {
    "$schema": "ipmaze-export-v1",
    "exported_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    "exported_by": "sample-generator",
    "sites": sites,
    "wifis": wifis,
    "labels": labels,
    "networks": networks,
    "hosts": hosts,
    "interfaces": interfaces,
}


# ============================================================
#  SANITY CHECKS (raise if anything is off)
# ============================================================
assert len(sites) == 3, len(sites)
assert len(wifis) == 10, len(wifis)
assert len(labels) == 15, len(labels)
assert len(networks) == 20, len(networks)
assert len(hosts) == 100, f"expected 100 hosts, got {len(hosts)}"

# IP unicity per network
seen_ips: dict[str, set[str]] = {}
for iface in interfaces:
    bucket = seen_ips.setdefault(iface["network_ref"], set())
    if iface["ip"] in bucket:
        raise SystemExit(f"Duplicate IP {iface['ip']} in {iface['network_ref']}")
    bucket.add(iface["ip"])

# Ref integrity
site_refs = {s["_ref"] for s in sites}
wifi_refs = {w["_ref"] for w in wifis}
label_refs = {l["_ref"] for l in labels}
network_refs = {n["_ref"] for n in networks}
host_refs = {h["_ref"] for h in hosts}

for n in networks:
    assert n["site_ref"] in site_refs
    assert n["wifi_ref"] is None or n["wifi_ref"] in wifi_refs

for h in hosts:
    for lref in h["label_refs"]:
        assert lref in label_refs

for iface in interfaces:
    assert iface["host_ref"] in host_refs
    assert iface["network_ref"] in network_refs


# ============================================================
#  WRITE OUTPUT
# ============================================================
out_path = Path(__file__).resolve().parents[1] / "ipmaze-sample-export.json"
out_path.write_text(json.dumps(document, indent=2, ensure_ascii=False), encoding="utf-8")

print(f"Wrote {out_path}")
print(
    f"  sites={len(sites)}  wifis={len(wifis)}  labels={len(labels)}  "
    f"networks={len(networks)}  hosts={len(hosts)}  interfaces={len(interfaces)}"
)

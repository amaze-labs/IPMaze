"""Pure mapping: Omada models → the desired IPMaze state.

No I/O here — just translation. Every desired resource carries a stable
`external_id` so reconcile can match it idempotently:

  - Network    external_id = Omada network id
  - Appliance  external_id = device MAC (normalized)
  - Host       external_id = client MAC (normalized)

Children that IPMaze doesn't tag (appliance ports, host interfaces) are
matched by their natural key under their managed parent: ports by number,
interfaces by MAC.

`management_network_id` (appliance) and `network_id` (host interface) are
NOT resolved here — they depend on which IPMaze networks exist after the
network pass — so the desired objects carry the raw IP and reconcile matches
it to a synced network by subnet containment.
"""
from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from .config import Config
from .omada_client import OmadaClient, OmadaDevice, OmadaNetwork

# Omada device type → IPMaze appliance kind. Unknown types are skipped (we
# don't guess a kind for hardware we don't recognize).
_KIND_MAP = {
    "gateway": "router",
    "switch": "switch",
    "ap": "ap",
    "eap": "ap",
}


# ---------------------------------------------------------------------
# Desired-state dataclasses
# ---------------------------------------------------------------------

@dataclass
class DesiredNetwork:
    external_id: str
    subnet: str  # normalized CIDR (network address / prefix)
    vlan: Optional[int] = None
    gateway: Optional[str] = None
    dhcp_start: Optional[str] = None
    dhcp_end: Optional[str] = None
    dhcp_dns: Optional[list[str]] = None
    description: Optional[str] = None


@dataclass
class DesiredPort:
    number: int
    label: Optional[str] = None
    poe: bool = False


@dataclass
class DesiredAppliance:
    external_id: str  # device MAC (normalized)
    kind: str  # router | switch | ap
    name: str
    model: Optional[str] = None
    management_ip: Optional[str] = None
    management_mac: Optional[str] = None
    ports: list[DesiredPort] = field(default_factory=list)


@dataclass
class DesiredInterface:
    ip: str
    mac: str
    name: str = "omada"


@dataclass
class DesiredHost:
    external_id: str  # client MAC (normalized)
    hostname: str
    interface: DesiredInterface


@dataclass
class DesiredLink:
    """Best-effort cable between a switch port and a host interface."""
    appliance_external_id: str  # switch MAC (normalized)
    port_number: int
    host_external_id: str  # client MAC (normalized)


@dataclass
class DesiredState:
    networks: list[DesiredNetwork] = field(default_factory=list)
    appliances: list[DesiredAppliance] = field(default_factory=list)
    hosts: list[DesiredHost] = field(default_factory=list)
    links: list[DesiredLink] = field(default_factory=list)


# ---------------------------------------------------------------------
# Normalization helpers
# ---------------------------------------------------------------------

def normalize_mac(mac: Optional[str]) -> Optional[str]:
    """Canonical lower-case colon form (`aa:bb:cc:dd:ee:ff`).

    Used both for `external_id` stability and for matching child interfaces by
    MAC across runs regardless of the controller's formatting."""
    if not mac:
        return None
    hexes = re.sub(r"[^0-9a-fA-F]", "", mac)
    if len(hexes) != 12:
        return mac.strip().lower() or None
    return ":".join(hexes[i : i + 2] for i in range(0, 12, 2)).lower()


def _valid_ip(ip: Optional[str]) -> Optional[str]:
    if not ip:
        return None
    try:
        return str(ipaddress.ip_address(ip.strip()))
    except ValueError:
        return None


def network_cidr(net: OmadaNetwork) -> Optional[str]:
    """Best CIDR for an Omada LAN/VLAN network, or None if unparseable.

    Prefers an explicit `subnet` string; otherwise builds it from
    gatewayIp + subnetMask. Normalized to the network address (strict=False)
    so it matches what IPMaze stores."""
    candidates: list[str] = []
    if net.subnet:
        candidates.append(net.subnet.strip())
    if net.gateway_ip and net.subnet_mask:
        candidates.append(f"{net.gateway_ip.strip()}/{net.subnet_mask.strip()}")
    for c in candidates:
        try:
            n = ipaddress.ip_network(c, strict=False)
        except ValueError:
            continue
        if n.version == 4:
            return str(n)
    return None


def _dns_list(raw: Any) -> Optional[list[str]]:
    if raw is None:
        return None
    items: list[str]
    if isinstance(raw, list):
        items = [str(x) for x in raw]
    else:
        items = re.split(r"[,\s]+", str(raw))
    out = [ip for ip in (_valid_ip(x) for x in items) if ip]
    return out or None


# ---------------------------------------------------------------------
# Mappers
# ---------------------------------------------------------------------

def map_networks(nets: list[OmadaNetwork]) -> list[DesiredNetwork]:
    out: list[DesiredNetwork] = []
    for n in nets:
        if not n.id:
            continue  # need a stable external_id
        cidr = network_cidr(n)
        if not cidr:
            continue  # nothing usable to mirror
        gateway = _valid_ip(n.gateway_ip)
        if gateway:
            # Only keep the gateway if it actually sits inside the subnet —
            # IPMaze rejects an out-of-subnet gateway.
            try:
                if ipaddress.ip_address(gateway) not in ipaddress.ip_network(cidr):
                    gateway = None
            except ValueError:
                gateway = None
        start = _valid_ip(n.dhcp_start)
        end = _valid_ip(n.dhcp_end)
        # IPMaze requires both ends or neither.
        if not (start and end):
            start = end = None
        out.append(
            DesiredNetwork(
                external_id=str(n.id),
                subnet=cidr,
                vlan=n.vlan,
                gateway=gateway,
                dhcp_start=start,
                dhcp_end=end,
                dhcp_dns=_dns_list(n.dhcp_dns),
                description=n.name,
            )
        )
    return out


def map_appliances(devices: list[OmadaDevice]) -> list[DesiredAppliance]:
    out: list[DesiredAppliance] = []
    for d in devices:
        kind = _KIND_MAP.get((d.type or "").strip().lower())
        mac = normalize_mac(d.mac)
        if not kind or not mac:
            continue
        ports: list[DesiredPort] = []
        if kind == "switch":
            for p in d.ports:
                if p.port is None:
                    continue
                ports.append(
                    DesiredPort(
                        number=int(p.port),
                        label=p.name or None,
                        poe=bool(p.poe),
                    )
                )
        out.append(
            DesiredAppliance(
                external_id=mac,
                kind=kind,
                name=d.name or mac,
                model=d.model,
                management_ip=_valid_ip(d.ip),
                management_mac=mac,
                ports=ports,
            )
        )
    return out


def map_hosts(clients: list[OmadaClient]) -> list[DesiredHost]:
    out: list[DesiredHost] = []
    for c in clients:
        ip = _valid_ip(c.ip)
        mac = normalize_mac(c.mac)
        if not ip or not mac:
            continue  # skip clients without a usable IP + MAC
        hostname = (c.name or c.host_name or mac).strip() or mac
        out.append(
            DesiredHost(
                external_id=mac,
                hostname=hostname,
                interface=DesiredInterface(ip=ip, mac=mac, name="omada"),
            )
        )
    return out


def map_links(clients: list[OmadaClient]) -> list[DesiredLink]:
    """Only emit a link when the controller actually exposes the client's
    switch + port. No topology → no link (never fabricated)."""
    out: list[DesiredLink] = []
    for c in clients:
        sw = normalize_mac(c.switch_mac)
        mac = normalize_mac(c.mac)
        if not sw or not mac or c.switch_port is None or not _valid_ip(c.ip):
            continue
        out.append(
            DesiredLink(
                appliance_external_id=sw,
                port_number=int(c.switch_port),
                host_external_id=mac,
            )
        )
    return out


def build_desired_state(
    cfg: Config,
    networks: list[OmadaNetwork],
    devices: list[OmadaDevice],
    clients: list[OmadaClient],
) -> DesiredState:
    return DesiredState(
        networks=map_networks(networks),
        appliances=map_appliances(devices),
        hosts=map_hosts(clients),
        links=map_links(clients),
    )

"""Builders for the IPMaze read-model shapes the sync consumes (made-up data)."""
from __future__ import annotations

import itertools
import uuid
from typing import Optional

from mazedns_sync.config import Config

LAN = "aaaaaaaa-0000-0000-0000-000000000001"
VPN = "aaaaaaaa-0000-0000-0000-000000000002"

_ids = itertools.count(1)


def cfg(**over) -> Config:
    base = dict(
        ipmaze_url="http://ipmaze", ipmaze_token="ipmz_x",
        mazedns_url="http://dns", mazedns_token="mzd_x",
        domain="lab.example.internal", label="dns",
        ipmaze_tenant_id=None, appliances=True, vips=True, source="ipmaze",
        mazedns_verify_tls=True, sync_interval_seconds=300,
        dry_run=False, run_once=True, log_level="WARNING",
    )
    base.update(over)
    return Config(**base)


def iface(ip: Optional[str] = None, addressing: str = "static",
          network: Optional[str] = LAN) -> dict:
    return {
        "id": str(uuid.uuid4()), "name": None, "label": "NIC",
        "ip": ip, "addressing": addressing,
        "network": {"id": network, "subnet": "10.20.30.0/24"} if network else None,
    }


def host(hostname: str, *ifaces: dict, labels=("dns",), host_id: Optional[str] = None) -> dict:
    return {
        "id": host_id or f"00000000-0000-0000-0000-{next(_ids):012d}",
        "hostname": hostname,
        "labels": [{"id": str(uuid.uuid4()), "name": n} for n in labels],
        "interfaces": list(ifaces),
    }


def vip(hostname: str, ip: str, network: str = LAN,
        vip_id: Optional[str] = None) -> dict:
    return {
        "id": vip_id or f"22222222-0000-0000-0000-{next(_ids):012d}",
        "hostname": hostname, "ip": ip, "network_id": network,
    }


def appliance(name: str, ip: Optional[str], network: Optional[str] = LAN,
              appliance_id: Optional[str] = None) -> dict:
    return {
        "id": appliance_id or f"11111111-0000-0000-0000-{next(_ids):012d}",
        "name": name,
        "management_ip": ip,
        "management_network": {"id": network} if network else None,
    }

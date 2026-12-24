"""IPMaze read models → the records MazeDNS should serve.

Pure (no I/O), so every rule is unit-tested on plain dicts:

- a HOST is published only when it carries the label `MAZEDNS_LABEL`, by its
  FIRST interface — in the host's own order, as the overview returns them —
  that has a static or DHCP-reserved address on a network that is not an
  overlay's;
- an APPLIANCE (with `MAZEDNS_APPLIANCES`) by its management IP;
- a VIP (with `MAZEDNS_VIPS`, #236) by its address;
- the name is `dns_label(name).<domain>`, except a VIP's dotted hostname,
  which is already a full name and is published as it is (`vip_name`); the
  type follows the address (A / AAAA);
- two objects with the same name publish neither.

Every object gives at most ONE record, keyed by its `external_id`
(`host:<uuid>` / `appliance:<uuid>` / `vip:<uuid>`), which MazeDNS stores
next to it.
"""
from __future__ import annotations

import ipaddress
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional

from .config import Config
from .naming import dns_label, fqdn, vip_name


@dataclass(frozen=True)
class Record:
    external_id: str
    domain: str
    rrtype: str
    value: str
    # What it is, for the logs: "host srv-01", "appliance sw-core".
    what: str


@dataclass
class Desired:
    records: dict[str, Record] = field(default_factory=dict)
    # Operator-facing lines: why something was NOT published.
    skipped: list[str] = field(default_factory=list)
    # IPMaze answered no host, no appliance and no VIP at all: an empty or
    # restored database, a token landing in an empty scope — the reconciler
    # deletes nothing on it (#449).
    inventory_empty: bool = False


def _address(ip: Optional[str]) -> Optional[tuple[str, str]]:
    """(rrtype, canonical value) for an address, None when it isn't one."""
    if not ip:
        return None
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return None
    return ("A" if addr.version == 4 else "AAAA", str(addr))


def _network_id(net: Optional[dict]) -> Optional[str]:
    return str(net["id"]) if net and net.get("id") else None


def host_address(host: dict, overlay_networks: set[str]) -> Optional[str]:
    """The address a host is published by: its first static or
    DHCP-reserved, non-overlay interface address. Dynamic DHCP (the lease
    moves) and `none` are passed over."""
    for iface in host.get("interfaces") or []:
        if iface.get("addressing") not in ("static", "reserved") or not iface.get("ip"):
            continue
        if _network_id(iface.get("network")) in overlay_networks:
            continue
        return iface["ip"]
    return None


def _host_name(name: str, domain: str) -> Optional[str]:
    label = dns_label(name)
    return fqdn(label, domain) if label else None


def build_desired(
    cfg: Config,
    hosts: list[dict],
    appliances: list[dict],
    overlay_networks: set[str],
    vips: Iterable[dict] = (),
) -> Desired:
    vips = list(vips)
    out = Desired(inventory_empty=not hosts and not appliances and not vips)
    candidates: list[Record] = []

    def add(kind: str, obj_id: str, name: str, ip: Optional[str],
            naming: Callable[[str, str], Optional[str]] = _host_name) -> None:
        what = f"{kind} {name!r}"
        addr = _address(ip)
        if addr is None:
            # No address is the normal case for most hosts — not worth a line.
            return
        full = naming(name, cfg.domain)
        if full is None:
            out.skipped.append(f"{what}: the name can't be a DNS name")
            return
        rrtype, value = addr
        candidates.append(Record(f"{kind}:{obj_id}", full, rrtype, value, what))

    for h in hosts:
        if not any(lbl.get("name") == cfg.label for lbl in h.get("labels") or []):
            continue
        add("host", str(h["id"]), h.get("hostname") or "",
            host_address(h, overlay_networks))

    if cfg.appliances:
        for a in appliances:
            if _network_id(a.get("management_network")) in overlay_networks:
                continue
            add("appliance", str(a["id"]), a.get("name") or "",
                a.get("management_ip"))

    if cfg.vips:
        for v in vips:
            if v.get("network_id") and str(v["network_id"]) in overlay_networks:
                continue
            add("vip", str(v["id"]), v.get("hostname") or "", v.get("ip"),
                vip_name)

    by_name: dict[str, list[Record]] = {}
    for r in candidates:
        by_name.setdefault(r.domain, []).append(r)
    for name, recs in sorted(by_name.items()):
        if len(recs) > 1:
            whos = ", ".join(sorted(r.what for r in recs))
            out.skipped.append(f"{name}: claimed by {whos} — none published")
            continue
        out.records[recs[0].external_id] = recs[0]
    return out

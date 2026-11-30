"""Reconcile the desired state into IPMaze, idempotently and safely.

Ordering: networks → appliances (+ ports) → hosts (+ interfaces) → links, so
each later pass can reference the rows the earlier pass created.

Idempotency & safety:
  - Existing rows are fetched scoped to `?external_source=EXTERNAL_SOURCE` and
    indexed by `external_id`. Anything WITHOUT that tag is never read here and
    therefore never updated or deleted — manual data is untouchable.
  - Of those, only the rows of IPMAZE_SITE_ID are this container's (#448):
    one container runs per Site, all with the same default tag, and each
    used to delete the other sites' rows as vanished. Networks and
    appliances carry their site; a host is another site's when its
    interfaces are only on other sites' networks.
  - Create missing, PUT changed (by `external_id`), and — only when
    SYNC_DELETE — delete managed rows whose `external_id` left the desired set.
  - An answer with NO networks (or NO devices) while the sync owns some is
    an outage, a lost scope or a restore, never "everything is gone": that
    kind's delete pass is skipped for the cycle (#447).
  - Deleting a Network cascades server-side to every interface, VIP and
    reservation on it, made by hand or not: a mirrored network that still
    holds one the sync doesn't own is left in place, with a warning (#447).
  - Children (ports, interfaces) are matched under their managed parent by
    their natural key (port number / interface MAC).
  - DRY_RUN logs every planned create/update/delete and writes nothing.

Every write is wrapped so a single bad row (e.g. an IP IPMaze rejects) is
logged and skipped rather than aborting the cycle; an auth failure (401/403)
is fatal and propagates.
"""
from __future__ import annotations

import ipaddress
from dataclasses import dataclass, field
from typing import Optional

from .config import Config
from .ipmaze_client import IPMazeAuthError, IPMazeClient, IPMazeError
from .logging_config import get_logger
from .mapping import (
    DesiredAppliance,
    DesiredHost,
    DesiredNetwork,
    DesiredState,
    normalize_mac,
)

log = get_logger("reconcile")


@dataclass
class Counts:
    created: int = 0
    updated: int = 0
    deleted: int = 0
    skipped: int = 0

    def line(self, name: str) -> str:
        return (
            f"{name}: +{self.created} ~{self.updated} -{self.deleted} "
            f"(skipped {self.skipped})"
        )


@dataclass
class SyncSummary:
    networks: Counts = field(default_factory=Counts)
    appliances: Counts = field(default_factory=Counts)
    ports: Counts = field(default_factory=Counts)
    hosts: Counts = field(default_factory=Counts)
    interfaces: Counts = field(default_factory=Counts)
    links: Counts = field(default_factory=Counts)

    def as_lines(self) -> list[str]:
        return [
            self.networks.line("networks"),
            self.appliances.line("appliances"),
            self.ports.line("ports"),
            self.hosts.line("hosts"),
            self.interfaces.line("interfaces"),
            self.links.line("links"),
        ]


# A synced network we can match IPs against: (network object, ipmaze id).
# `ipmaze_id` is None for rows that only exist in the DRY_RUN plan.
@dataclass
class _ResolvedNetwork:
    net: ipaddress.IPv4Network
    ipmaze_id: Optional[str]


class Reconciler:
    def __init__(self, ipmaze: IPMazeClient, cfg: Config) -> None:
        self._ip = ipmaze
        self._cfg = cfg
        self._es = cfg.external_source
        self._dry = cfg.dry_run
        self._delete = cfg.sync_delete
        self.summary = SyncSummary()
        self._resolved_networks: list[_ResolvedNetwork] = []

    # ---- public entry ----

    def run(self, desired: DesiredState) -> SyncSummary:
        self._reconcile_networks(desired.networks)
        appliance_ids = self._reconcile_appliances(desired.appliances)
        host_ids = self._reconcile_hosts(desired.hosts)
        self._reconcile_links(desired, appliance_ids, host_ids)
        return self.summary

    # ---- helpers ----

    def _here(self, row: dict) -> bool:
        """A network or an appliance of this container's site (#448)."""
        return row.get("site_id") == self._cfg.ipmaze_site_id

    def _safe(self, what: str, fn, counts: Counts, bucket: str):
        """Run a single write, accounting it; skip (don't abort) on a
        non-auth IPMaze error."""
        try:
            fn()
            setattr(counts, bucket, getattr(counts, bucket) + 1)
        except IPMazeAuthError:
            raise
        except IPMazeError as exc:
            log.warning("skip %s: %s", what, exc)
            counts.skipped += 1

    def _match_network_id(self, ip: str) -> Optional[str]:
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return None
        for rn in self._resolved_networks:
            if addr in rn.net:
                return rn.ipmaze_id
        return None

    def _has_matching_network(self, ip: str) -> bool:
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return False
        return any(addr in rn.net for rn in self._resolved_networks)

    # ---- networks ----

    def _reconcile_networks(self, desired: list[DesiredNetwork]) -> None:
        existing = {
            r["external_id"]: r
            for r in self._ip.list_networks(external_source=self._es)
            if r.get("external_id") and self._here(r)
        }
        desired_ids = {d.external_id for d in desired}

        for d in desired:
            payload = {
                "subnet": d.subnet,
                "vlan": d.vlan,
                "gateway": d.gateway,
                "dhcp_start": d.dhcp_start,
                "dhcp_end": d.dhcp_end,
                "dhcp_dns": d.dhcp_dns,
                "description": d.description,
                "site_id": self._cfg.ipmaze_site_id,
                "external_source": self._es,
                "external_id": d.external_id,
            }
            row = existing.get(d.external_id)
            ipmaze_id: Optional[str] = None
            if row is None:
                ipmaze_id = self._create(
                    "network", d.subnet, payload, self.summary.networks,
                    self._ip.create_network,
                )
            else:
                ipmaze_id = row["id"]
                if _network_changed(row, d):
                    self._update(
                        "network", d.subnet, row["id"], payload,
                        self.summary.networks, self._ip.update_network,
                    )
            try:
                self._resolved_networks.append(
                    _ResolvedNetwork(ipaddress.ip_network(d.subnet), ipmaze_id)
                )
            except ValueError:
                pass

        if self._upstream_empty("network", desired, existing):
            return
        self._delete_orphans(
            existing, desired_ids, "network", self.summary.networks,
            self._ip.delete_network, keep=self._network_holds_foreign_rows,
        )

    def _upstream_empty(self, kind: str, desired: list, existing: dict) -> bool:
        """True (and the delete pass skipped) when Omada listed none of a
        kind the sync still owns rows of (#447)."""
        if desired or not existing or not self._delete:
            return False
        log.warning(
            "Omada listed no %ss but %d are mirrored: keeping them this cycle "
            "(an outage, a lost API scope or a restore). Delete them by hand "
            "if they are really gone.", kind, len(existing),
        )
        return True

    def _network_holds_foreign_rows(self, row: dict) -> Optional[str]:
        """Why a mirrored network can't be deleted: deleting it would take a
        row the sync doesn't own with it (#447). None when it can go."""
        owned_hosts = {h["id"] for h in self._ip.list_hosts(external_source=self._es)}
        for iface in self._ip.list_interfaces():
            if iface.get("network_id") == row["id"] and iface.get("host_id") not in owned_hosts:
                return "an interface not mirrored from Omada is on it"
        for addr in self._ip.list_network_addresses(row["id"]):
            if addr.get("kind") in ("vip", "reservation", "member"):
                return f"a {addr['kind']} is on it"
        return None

    # ---- appliances + ports ----

    def _reconcile_appliances(
        self, desired: list[DesiredAppliance]
    ) -> dict[str, str]:
        existing = {
            r["external_id"]: r
            for r in self._ip.list_appliances(external_source=self._es)
            if r.get("external_id") and self._here(r)
        }
        desired_ids = {d.external_id for d in desired}
        id_by_external: dict[str, str] = {}

        for d in desired:
            mgmt_net = (
                self._match_network_id(d.management_ip)
                if d.management_ip
                else None
            )
            payload = {
                "kind": d.kind,
                "name": d.name,
                "model": d.model,
                "management_ip": d.management_ip,
                "management_mac": d.management_mac,
                "management_network_id": mgmt_net,
                "site_id": self._cfg.ipmaze_site_id,
                "external_source": self._es,
                "external_id": d.external_id,
            }
            row = existing.get(d.external_id)
            if row is None:
                new_id = self._create(
                    "appliance", d.name, payload, self.summary.appliances,
                    self._ip.create_appliance,
                )
                if new_id:
                    id_by_external[d.external_id] = new_id
                # New appliance: every desired port is a create.
                self._reconcile_ports(new_id, d, existing_ports=[])
            else:
                id_by_external[d.external_id] = row["id"]
                if _appliance_changed(row, d, mgmt_net):
                    self._update(
                        "appliance", d.name, row["id"], payload,
                        self.summary.appliances, self._ip.update_appliance,
                    )
                self._reconcile_ports(
                    row["id"], d, existing_ports=row.get("ports") or []
                )

        if not self._upstream_empty("appliance", desired, existing):
            self._delete_orphans(
                existing, desired_ids, "appliance", self.summary.appliances,
                self._ip.delete_appliance,
            )
        return id_by_external

    def _reconcile_ports(
        self, appliance_id: Optional[str], d: DesiredAppliance,
        existing_ports: list[dict],
    ) -> None:
        existing_by_num = {
            int(p["number"]): p for p in existing_ports if p.get("number") is not None
        }
        desired_by_num = {p.number: p for p in d.ports}

        for num, dp in desired_by_num.items():
            payload = {"number": dp.number, "label": dp.label, "poe": dp.poe}
            ep = existing_by_num.get(num)
            if ep is None:
                # `appliance_id is None` only when the parent itself is a
                # DRY-RUN create — so this is always a plan, never a write.
                if self._dry or appliance_id is None:
                    self._plan_count("create", "port", f"{d.name}#{num}", self.summary.ports)
                else:
                    self._safe(
                        f"port {d.name}#{num} (create)",
                        lambda aid=appliance_id, pl=payload: self._ip.create_port(aid, pl),
                        self.summary.ports, "created",
                    )
            elif _port_changed(ep, dp):
                if self._dry:
                    self._plan_count("update", "port", f"{d.name}#{num}", self.summary.ports)
                else:
                    self._safe(
                        f"port {d.name}#{num} (update)",
                        lambda aid=appliance_id, pid=ep["id"], pl=payload:
                            self._ip.update_port(aid, pid, pl),
                        self.summary.ports, "updated",
                    )

        if self._delete:
            for num, ep in existing_by_num.items():
                if num in desired_by_num:
                    continue
                if num == 0:
                    # An access point's uplink (port 0) is intrinsic in IPMaze:
                    # created with the AP, not deletable. Omada never lists it
                    # as a client port, so leave it alone.
                    continue
                if self._dry:
                    self._plan_count("delete", "port", f"{d.name}#{num}", self.summary.ports)
                else:
                    self._safe(
                        f"port {d.name}#{num} (delete)",
                        lambda aid=appliance_id, pid=ep["id"]: self._ip.delete_port(aid, pid),
                        self.summary.ports, "deleted",
                    )

    # ---- hosts + interfaces ----

    def _reconcile_hosts(self, desired: list[DesiredHost]) -> dict[str, str]:
        # All interfaces in scope, grouped by host — we only ever touch those
        # belonging to a host we manage.
        ifaces_by_host: dict[str, list[dict]] = {}
        for iface in self._ip.list_interfaces():
            ifaces_by_host.setdefault(iface.get("host_id"), []).append(iface)
        # A host has no site of its own: it is another site's when every
        # network its interfaces are on belongs to another site (#448).
        site_of_network = {n["id"]: n.get("site_id") for n in self._ip.list_networks()}

        def elsewhere(host: dict) -> bool:
            sites = {
                site_of_network.get(i.get("network_id"))
                for i in ifaces_by_host.get(host["id"], [])
                if i.get("network_id")
            }
            return bool(sites) and self._cfg.ipmaze_site_id not in sites

        existing = {
            r["external_id"]: r
            for r in self._ip.list_hosts(external_source=self._es)
            if r.get("external_id") and not elsewhere(r)
        }
        desired_ids = {d.external_id for d in desired}
        id_by_external: dict[str, str] = {}

        for d in desired:
            if not self._has_matching_network(d.interface.ip):
                # No synced network contains this IP → can't place the
                # interface; skip the whole host (it needs its one interface).
                log.debug(
                    "skip host %s: no synced network for %s",
                    d.hostname, d.interface.ip,
                )
                self.summary.hosts.skipped += 1
                continue
            payload = {
                "hostname": d.hostname,
                "kind": "physical",
                "external_source": self._es,
                "external_id": d.external_id,
            }
            row = existing.get(d.external_id)
            if row is None:
                new_id = self._create(
                    "host", d.hostname, payload, self.summary.hosts,
                    self._ip.create_host,
                )
                if new_id:
                    id_by_external[d.external_id] = new_id
                self._reconcile_interface(new_id, d, existing_ifaces=[])
            else:
                id_by_external[d.external_id] = row["id"]
                if (row.get("hostname") or "") != d.hostname:
                    self._update(
                        "host", d.hostname, row["id"], payload,
                        self.summary.hosts, self._ip.update_host,
                    )
                self._reconcile_interface(
                    row["id"], d, existing_ifaces=ifaces_by_host.get(row["id"], []),
                )

        self._delete_orphans(
            existing, desired_ids, "host", self.summary.hosts,
            self._ip.delete_host,
        )
        return id_by_external

    def _reconcile_interface(
        self, host_id: Optional[str], d: DesiredHost, existing_ifaces: list[dict]
    ) -> None:
        network_id = self._match_network_id(d.interface.ip)
        di = d.interface
        existing_by_mac = {
            normalize_mac(i.get("mac")): i for i in existing_ifaces if i.get("mac")
        }
        match = existing_by_mac.get(normalize_mac(di.mac))

        if match is None:
            payload = {
                "ip": di.ip,
                "mac": di.mac,
                "name": di.name,
                "network_id": network_id,
                "host_id": host_id,
            }
            if self._dry or host_id is None:
                self._plan_count("create", "interface", f"{d.hostname}/{di.ip}", self.summary.interfaces)
            else:
                self._safe(
                    f"interface {d.hostname}/{di.ip} (create)",
                    lambda pl=payload: self._ip.create_interface(pl),
                    self.summary.interfaces, "created",
                )
        elif _interface_changed(match, di, network_id):
            payload = {"ip": di.ip, "mac": di.mac, "name": di.name,
                       "network_id": network_id}
            if self._dry:
                self._plan_count("update", "interface", f"{d.hostname}/{di.ip}", self.summary.interfaces)
            else:
                self._safe(
                    f"interface {d.hostname}/{di.ip} (update)",
                    lambda iid=match["id"], pl=payload: self._ip.update_interface(iid, pl),
                    self.summary.interfaces, "updated",
                )

        # Remove any stray extra interfaces on this managed host.
        if self._delete:
            for mac, iface in existing_by_mac.items():
                if mac != normalize_mac(di.mac):
                    if self._dry:
                        self._plan_count("delete", "interface", f"{d.hostname}/{iface.get('ip')}", self.summary.interfaces)
                    else:
                        self._safe(
                            f"interface {d.hostname}/{iface.get('ip')} (delete)",
                            lambda iid=iface["id"]: self._ip.delete_interface(iid),
                            self.summary.interfaces, "deleted",
                        )

    # ---- links (best-effort) ----

    def _reconcile_links(
        self, desired: DesiredState,
        appliance_ids: dict[str, str], host_ids: dict[str, str],
    ) -> None:
        if not desired.links:
            return
        # Re-fetch appliances to get their port id-by-number (the create pass
        # already wrote them).
        port_id_by_apnum: dict[tuple[str, int], str] = {}
        ap_rows = [
            r for r in self._ip.list_appliances(external_source=self._es) if self._here(r)
        ]
        ap_by_external = {r.get("external_id"): r for r in ap_rows}
        iface_id_by_hostmac: dict[str, str] = {}
        ifaces = self._ip.list_interfaces()
        host_id_to_external = {v: k for k, v in host_ids.items()}
        for iface in ifaces:
            ext = host_id_to_external.get(iface.get("host_id"))
            if ext:
                iface_id_by_hostmac[ext] = iface["id"]
        for ext, row in ap_by_external.items():
            for p in row.get("ports") or []:
                if p.get("number") is not None:
                    port_id_by_apnum[(ext, int(p["number"]))] = p["id"]

        for link in desired.links:
            ap_row = ap_by_external.get(link.appliance_external_id)
            port_id = port_id_by_apnum.get(
                (link.appliance_external_id, link.port_number)
            )
            iface_id = iface_id_by_hostmac.get(link.host_external_id)
            if not (ap_row and port_id and iface_id):
                self.summary.links.skipped += 1
                continue
            if self._dry:
                self._plan_count(
                    "create", "link",
                    f"{ap_row.get('name')}#{link.port_number}↔{link.host_external_id}",
                    self.summary.links,
                )
                continue
            try:
                created = self._ip.link_port_to_interface(
                    ap_row["id"], port_id, iface_id
                )
                if created:
                    self.summary.links.created += 1
                # 409 (already cabled) is a no-op, not counted.
            except IPMazeAuthError:
                raise
            except IPMazeError as exc:
                log.warning("skip link %s#%s: %s",
                            ap_row.get("name"), link.port_number, exc)
                self.summary.links.skipped += 1

    # ---- generic create/update/delete with dry-run + accounting ----

    def _create(self, kind: str, label: str, payload: dict, counts: Counts,
                fn) -> Optional[str]:
        if self._dry:
            self._plan_count("create", kind, label, counts)
            return None
        try:
            row = fn(payload)
            counts.created += 1
            return row.get("id") if isinstance(row, dict) else None
        except IPMazeAuthError:
            raise
        except IPMazeError as exc:
            log.warning("skip %s %s (create): %s", kind, label, exc)
            counts.skipped += 1
            return None

    def _update(self, kind: str, label: str, row_id: str, payload: dict,
                counts: Counts, fn) -> None:
        if self._dry:
            self._plan_count("update", kind, label, counts)
            return
        try:
            fn(row_id, payload)
            counts.updated += 1
        except IPMazeAuthError:
            raise
        except IPMazeError as exc:
            log.warning("skip %s %s (update): %s", kind, label, exc)
            counts.skipped += 1

    def _delete_orphans(self, existing: dict, desired_ids: set, kind: str,
                        counts: Counts, fn, keep=None) -> None:
        if not self._delete:
            return
        for ext_id, row in existing.items():
            if ext_id in desired_ids:
                continue
            label = row.get("name") or row.get("subnet") or row.get("hostname") or ext_id
            reason = keep(row) if keep is not None else None
            if reason:
                log.warning("keep %s %s (gone from Omada): %s", kind, label, reason)
                counts.skipped += 1
                continue
            if self._dry:
                self._plan_count("delete", kind, label, counts)
                continue
            try:
                fn(row["id"])
                counts.deleted += 1
            except IPMazeAuthError:
                raise
            except IPMazeError as exc:
                log.warning("skip %s %s (delete): %s", kind, label, exc)
                counts.skipped += 1

    def _plan_count(self, op: str, kind: str, label: str, counts: Counts) -> None:
        self._log_plan(op, kind, label)
        setattr(counts, _OP_FIELD[op], getattr(counts, _OP_FIELD[op]) + 1)

    def _log_plan(self, op: str, kind: str, label: str) -> None:
        log.info("DRY-RUN would %s %s: %s", op, kind, label)


_OP_FIELD = {"create": "created", "update": "updated", "delete": "deleted"}


# ---------------------------------------------------------------------
# Change detection
# ---------------------------------------------------------------------

def _norm(v) -> Optional[str]:
    if v is None or v == "":
        return None
    return str(v)


def _network_changed(row: dict, d: DesiredNetwork) -> bool:
    if _norm(row.get("subnet")) != _norm(d.subnet):
        return True
    if (row.get("vlan") or None) != (d.vlan or None):
        return True
    if _norm(row.get("gateway")) != _norm(d.gateway):
        return True
    if _norm(row.get("dhcp_start")) != _norm(d.dhcp_start):
        return True
    if _norm(row.get("dhcp_end")) != _norm(d.dhcp_end):
        return True
    if sorted(row.get("dhcp_dns") or []) != sorted(d.dhcp_dns or []):
        return True
    return False


def _appliance_changed(row: dict, d: DesiredAppliance, mgmt_net: Optional[str]) -> bool:
    if _norm(row.get("kind")) != _norm(d.kind):
        return True
    if _norm(row.get("name")) != _norm(d.name):
        return True
    if _norm(row.get("model")) != _norm(d.model):
        return True
    if _norm(row.get("management_ip")) != _norm(d.management_ip):
        return True
    if normalize_mac(row.get("management_mac")) != normalize_mac(d.management_mac):
        return True
    if _norm(row.get("management_network_id")) != _norm(mgmt_net):
        return True
    return False


def _port_changed(row: dict, dp) -> bool:
    if _norm(row.get("label")) != _norm(dp.label):
        return True
    if bool(row.get("poe")) != bool(dp.poe):
        return True
    return False


def _interface_changed(row: dict, di, network_id: Optional[str]) -> bool:
    if _norm(row.get("ip")) != _norm(di.ip):
        return True
    if normalize_mac(row.get("mac")) != normalize_mac(di.mac):
        return True
    if _norm(row.get("name")) != _norm(di.name):
        return True
    if _norm(row.get("network_id")) != _norm(network_id):
        return True
    return False

"""Apply a desired state to IPMaze, idempotently.

Ownership is the whole discipline here: this sync only ever updates or
deletes rows carrying its own `external_source`. A row with `external_source`
NULL belongs to the operator and is left alone even when it collides by name.

The one deliberate exception is the mesh interface: when a peer matches a Host
the operator already had, the interface this integration adds to that Host is
its own row on someone else's Host, and it is created, updated and removed
with the member.

Order of operations (reverse for deletes):

    overlay → hosts → range move → mesh network → interfaces → members → routes

Routes come last because they reference a member; members reference a host;
hosts and the mesh network must exist before an interface can carry an IP.

The range is the one place core can refuse (409) a cycle that would otherwise
converge, so it is sent with care (#343): a range given to an overlay that had
none first clears the member rows' `overlay_ip` (core refuses it while one is
set), and a range MOVE goes after the hosts, once the wt0 addresses of the old
range — ours, recreated in the new one this same cycle — are out of its way.
A move core still refuses is logged and the rest of the cycle runs on the old
range, with no interface written.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import ip_address, ip_network
from typing import Optional

from .config import Config
from .ipmaze_client import IPMazeClient, IPMazeError
from .logging_config import get_logger
from .mapping import (
    KIND_SERVER,
    DesiredMember,
    DesiredRoute,
    DesiredState,
    network_decision,
)

log = get_logger("reconcile")

# `overlay.provider` for every row this integration writes. Core never
# branches on it; it is a label for grouping and display.
PROVIDER = "netbird"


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
    overlays: Counts = field(default_factory=Counts)
    networks: Counts = field(default_factory=Counts)
    hosts: Counts = field(default_factory=Counts)
    interfaces: Counts = field(default_factory=Counts)
    members: Counts = field(default_factory=Counts)
    routes: Counts = field(default_factory=Counts)

    def as_lines(self) -> list[str]:
        return [
            self.overlays.line("overlays"),
            self.networks.line("networks"),
            self.hosts.line("hosts"),
            self.interfaces.line("interfaces"),
            self.members.line("members"),
            self.routes.line("routes"),
        ]


class Reconciler:
    def __init__(self, ipmaze: IPMazeClient, cfg: Config) -> None:
        self.ip = ipmaze
        self.cfg = cfg
        self.es = cfg.external_source
        self.summary = SyncSummary()

    # -- write helpers ------------------------------------------------

    def _tag(self, payload: dict, external_id: str) -> dict:
        """Stamp ownership on everything this integration creates."""
        return {**payload, "external_source": self.es, "external_id": external_id}

    def _owned(self, rows: list[dict]) -> list[dict]:
        return [r for r in rows if r.get("external_source") == self.es]

    def _plan(self, op: str, kind: str, label: str) -> None:
        log.info("%s %s %s%s", op, kind, label, " (dry-run)" if self.cfg.dry_run else "")

    # -- entry point --------------------------------------------------

    def run(self, desired: DesiredState) -> SyncSummary:
        for reason in desired.skipped:
            log.warning("Skipped: %s", reason)

        sites = {s["name"]: s["id"] for s in (self.ip.list_sites() or [])}
        overlay = self._ensure_overlay()
        if overlay is None:
            # dry-run with nothing to update yet: nothing downstream can be
            # planned against an overlay id that does not exist.
            log.info("Dry-run: overlay %r would be created", self.cfg.overlay_name)
            self.summary.members.skipped += len(desired.members)
            self.summary.routes.skipped += len(desired.routes)
            return self.summary

        host_ids = self._reconcile_hosts(desired.members)
        overlay, range_ok = self._move_range(overlay, desired.members, host_ids)
        mesh_network_id = self._ensure_mesh_network(overlay)
        if range_ok:
            self._reconcile_interfaces(desired.members, host_ids, mesh_network_id)
        member_ids = self._reconcile_members(
            overlay["id"], desired.members, host_ids,
            # Core refuses `overlay_ip` on a member once the overlay owns a
            # network, whether or not this cycle could write the interfaces.
            overlay.get("network_id"),
        )
        self._reconcile_routes(overlay["id"], desired.routes, sites, member_ids)
        return self.summary

    # -- overlay ------------------------------------------------------

    def _ensure_overlay(self) -> Optional[dict]:
        rows = self._owned(self.ip.list_overlays() or [])
        mine = [r for r in rows if r.get("external_id") == self.cfg.overlay_name]
        payload = {
            "name": self.cfg.overlay_name,
            "provider": PROVIDER,
            "topology": "mesh",
            "description": "Mirrored from NetBird",
        }
        if not mine:
            if self.cfg.overlay_subnet:
                # Core makes the mesh network from this.
                payload["subnet"] = self.cfg.overlay_subnet
            self._plan("create", "overlay", self.cfg.overlay_name)
            self.summary.overlays.created += 1
            if self.cfg.dry_run:
                return None
            return self.ip.create_overlay(self._tag(payload, self.cfg.overlay_name))

        row = mine[0]
        # A range for an overlay that owns no network yet — turned on, or
        # recorded by an old install with no network behind it (C: the
        # subnet alone matches, so `_changed` would never see it). A MOVE of
        # an existing range waits for `_move_range`.
        gains_range = bool(self.cfg.overlay_subnet) and row.get("network_id") is None
        if gains_range:
            payload["subnet"] = self.cfg.overlay_subnet
        if not gains_range and not _changed(row, payload):
            self.summary.overlays.skipped += 1
            return row

        self._plan("update", "overlay", self.cfg.overlay_name)
        self.summary.overlays.updated += 1
        if self.cfg.dry_run:
            return row
        if gains_range:
            self._clear_member_addresses(row["id"])
        try:
            return self.ip.update_overlay(row["id"], payload)
        except IPMazeError as exc:
            if exc.code != "overlay_ip_on_members":
                raise
            # A member this sync doesn't own still carries an address.
            log.warning(
                "overlay %r: core refused the range %s (%s) — peer addresses "
                "stay on the member rows this cycle",
                self.cfg.overlay_name, self.cfg.overlay_subnet, exc.code,
            )
            return row

    def _clear_member_addresses(self, overlay_id: str) -> None:
        """Core refuses a range while a member row carries `overlay_ip`: the
        address is about to move to the member's interface."""
        for m in self._owned(self.ip.list_members(overlay_id) or []):
            if m.get("overlay_ip") is None:
                continue
            self._plan("update", "member", m.get("name", ""))
            self.summary.members.updated += 1
            self.ip.update_member(overlay_id, m["id"], {"overlay_ip": None})

    def _move_range(
        self,
        overlay: dict,
        members: list[DesiredMember],
        host_ids: dict[str, str],
    ) -> tuple[dict, bool]:
        """Move the mesh range to the configured one. Returns the overlay and
        whether its network now has the configured range (False = interfaces
        must not be written this cycle)."""
        target = self.cfg.overlay_subnet
        network_id = overlay.get("network_id")
        if not target or network_id is None or overlay.get("subnet") == target:
            return overlay, True

        self._plan("update", "overlay", f"{self.cfg.overlay_name} range → {target}")
        self.summary.overlays.updated += 1
        if self.cfg.dry_run:
            return overlay, True

        # The old range's addresses block the move. Drop the ones this cycle
        # replaces (a peer with a new address) or would delete anyway.
        new = ip_network(target, strict=False)
        replaced = {
            host_ids[m.external_id] for m in members
            if m.mesh_ip and m.external_id in host_ids
        }
        drop, blockers = [], []
        for iface in self.ip.list_interfaces() or []:
            if iface.get("network_id") != network_id or not iface.get("ip"):
                continue
            if ip_address(iface["ip"]) in new:
                continue
            if iface.get("host_id") in replaced or self.cfg.sync_delete:
                drop.append(iface)
            else:
                blockers.append(iface)
        if blockers:
            # Core would refuse: drop nothing, so no peer loses its address
            # for a move that can't happen.
            return overlay, self._move_refused(
                target, f"{blockers[0].get('ip')} stays outside it"
            )
        for iface in drop:
            self._plan("delete", "interface", iface.get("name") or "")
            self.summary.interfaces.deleted += 1
            self.ip.delete_interface(iface["id"])

        try:
            return self.ip.update_overlay(overlay["id"], {"subnet": target}), True
        except IPMazeError as exc:
            if exc.code != "mesh_address_outside":
                raise
            return overlay, self._move_refused(target, f"{exc.code}: {exc}")

    def _move_refused(self, target: str, why: str) -> bool:
        log.warning(
            "overlay %r: the range can't move to %s (mesh_address_outside — "
            "%s); interfaces are left alone this cycle",
            self.cfg.overlay_name, target, why,
        )
        return False

    # -- mesh network -------------------------------------------------

    def _ensure_mesh_network(self, overlay: dict) -> Optional[str]:
        """The Network that carries peer addresses, when configured.

        Core makes it: the overlay's `subnet` (sent by `_ensure_overlay`)
        creates or moves a site-less `kind: "mesh"` network and sets the
        overlay's `network_id`. Here we only read it back. Without a subnet
        there is nowhere to hang an interface (IPMaze refuses an IP with no
        network), so the addresses stay on the member rows instead."""
        if not self.cfg.manages_overlay_network:
            return None

        network_id = overlay.get("network_id")
        if network_id is None:
            # Dry run, or the overlay was only just planned: nothing to read.
            self.summary.networks.skipped += 1
            return None
        known = {n.get("id") for n in (self.ip.list_networks() or [])}
        if network_id not in known:
            log.warning(
                "overlay %r names network %s but it is not visible — peer "
                "addresses stay on the overlay member rows",
                self.cfg.overlay_name, network_id,
            )
            self.summary.networks.skipped += 1
            return None
        return network_id

    # -- hosts --------------------------------------------------------

    def _reconcile_hosts(self, members: list[DesiredMember]) -> dict[str, str]:
        """peer id -> host id, reusing the operator's Hosts wherever possible.

        A peer that corresponds to a machine IPMaze already knows must NOT
        become a second Host. Matching is on hostname, case-insensitively,
        against EVERY in-scope host — not just the ones this sync owns."""
        all_hosts = self.ip.list_hosts() or []
        by_hostname = {
            (h.get("hostname") or "").strip().lower(): h for h in all_hosts
        }
        owned = {h.get("external_id"): h for h in self._owned(all_hosts)}

        host_ids: dict[str, str] = {}
        wanted_ids: set[str] = set()

        for m in members:
            if m.kind != KIND_SERVER or not m.hostname:
                continue
            wanted_ids.add(m.external_id)

            mine = owned.get(m.external_id)
            if mine is not None:
                host_ids[m.external_id] = mine["id"]
                self.summary.hosts.skipped += 1
                continue

            match = by_hostname.get(m.hostname.strip().lower())
            if match is not None:
                # The operator's row. Reuse it and change NOTHING on it —
                # this integration owns only the interface it adds and the
                # member row.
                host_ids[m.external_id] = match["id"]
                self.summary.hosts.skipped += 1
                log.info(
                    "Peer %r matches existing host %r — reusing it, adding "
                    "only the overlay interface",
                    m.name, match.get("hostname"),
                )
                continue

            self._plan("create", "host", m.hostname)
            self.summary.hosts.created += 1
            if self.cfg.dry_run:
                continue
            row = self.ip.create_host(
                self._tag(
                    {"hostname": m.hostname, "description": f"NetBird peer {m.name}"},
                    m.external_id,
                )
            )
            host_ids[m.external_id] = row["id"]

        # Hosts this sync created for peers NetBird no longer has.
        if self.cfg.sync_delete:
            for external_id, row in owned.items():
                if external_id in wanted_ids:
                    continue
                self._plan("delete", "host", row.get("hostname", ""))
                self.summary.hosts.deleted += 1
                if not self.cfg.dry_run:
                    self.ip.delete_host(row["id"])
        return host_ids

    # -- interfaces ---------------------------------------------------

    def _reconcile_interfaces(
        self,
        members: list[DesiredMember],
        host_ids: dict[str, str],
        mesh_network_id: Optional[str],
    ) -> None:
        if mesh_network_id is None:
            return

        existing = [
            i for i in (self.ip.list_interfaces() or [])
            if i.get("network_id") == mesh_network_id
        ]
        by_host = {i.get("host_id"): i for i in existing}
        wanted_hosts: set[str] = set()

        for m in members:
            host_id = host_ids.get(m.external_id)
            if host_id is None or not m.mesh_ip:
                continue
            wanted_hosts.add(host_id)
            row = by_host.get(host_id)
            payload = {
                "host_id": host_id,
                "name": self.cfg.overlay_interface,
                "network_id": mesh_network_id,
                "ip": m.mesh_ip,
            }
            if row is None:
                self._plan("create", "interface", f"{m.name}/{self.cfg.overlay_interface}")
                self.summary.interfaces.created += 1
                if not self.cfg.dry_run:
                    self.ip.create_interface(payload)
            elif row.get("ip") != m.mesh_ip or row.get("name") != self.cfg.overlay_interface:
                self._plan("update", "interface", f"{m.name}/{self.cfg.overlay_interface}")
                self.summary.interfaces.updated += 1
                if not self.cfg.dry_run:
                    self.ip.update_interface(
                        row["id"],
                        {"name": self.cfg.overlay_interface, "ip": m.mesh_ip},
                    )
            else:
                self.summary.interfaces.skipped += 1

        # An interface on the mesh network whose peer is gone. Safe to delete
        # even on a host this sync does not own: the interface itself is ours.
        if self.cfg.sync_delete:
            for host_id, row in by_host.items():
                if host_id in wanted_hosts:
                    continue
                self._plan("delete", "interface", row.get("name", ""))
                self.summary.interfaces.deleted += 1
                if not self.cfg.dry_run:
                    self.ip.delete_interface(row["id"])

    # -- members ------------------------------------------------------

    def _reconcile_members(
        self,
        overlay_id: str,
        members: list[DesiredMember],
        host_ids: dict[str, str],
        mesh_network_id: Optional[str],
    ) -> dict[str, str]:
        existing = self._owned(self.ip.list_members(overlay_id) or [])
        by_external = {r.get("external_id"): r for r in existing}
        member_ids: dict[str, str] = {}

        for m in members:
            payload = {
                "name": m.name,
                "kind": m.kind,
                "host_id": host_ids.get(m.external_id),
                # With a mesh network the address lives on the interface and
                # core rejects it here. WITHOUT one — including the degraded
                # case where NETBIRD_OVERLAY_SITE did not resolve — the member
                # row is the only place left to record it, and leaving it out
                # would lose the address entirely.
                "overlay_ip": None if mesh_network_id else m.mesh_ip,
                "is_router": m.is_router,
                "connected": m.connected,
                "last_seen": m.last_seen,
                "client_version": m.client_version,
            }
            row = by_external.get(m.external_id)
            if row is None:
                self._plan("create", "member", m.name)
                self.summary.members.created += 1
                if self.cfg.dry_run:
                    continue
                created = self.ip.create_member(
                    overlay_id, self._tag(payload, m.external_id)
                )
                member_ids[m.external_id] = created["id"]
                continue

            member_ids[m.external_id] = row["id"]
            if _changed(row, payload):
                self._plan("update", "member", m.name)
                self.summary.members.updated += 1
                if not self.cfg.dry_run:
                    self.ip.update_member(overlay_id, row["id"], payload)
            else:
                self.summary.members.skipped += 1

        if self.cfg.sync_delete:
            wanted = {m.external_id for m in members}
            for external_id, row in by_external.items():
                if external_id in wanted:
                    continue
                self._plan("delete", "member", row.get("name", ""))
                self.summary.members.deleted += 1
                if not self.cfg.dry_run:
                    self.ip.delete_member(overlay_id, row["id"])
        return member_ids

    # -- routes -------------------------------------------------------

    def _reconcile_routes(
        self,
        overlay_id: str,
        routes: list[DesiredRoute],
        sites: dict[str, str],
        member_ids: dict[str, str],
    ) -> None:
        existing = self._owned(self.ip.list_routes(overlay_id) or [])
        by_external = {r.get("external_id"): r for r in existing}
        all_networks = self.ip.list_networks() or []
        applied: set[str] = set()

        for r in routes:
            site_id = _site_id(sites, r.site_name)
            member_id = member_ids.get(r.router_peer_id)
            if site_id is None or member_id is None:
                # A dry run has no member ids yet; a missing site was already
                # reported by mapping.
                self.summary.routes.skipped += 1
                continue

            site_subnets = {
                n["id"]: n["subnet"]
                for n in all_networks
                if n.get("site_id") == site_id and n.get("subnet")
                and n.get("kind") != "mesh"
            }
            decision, network_id = network_decision(r.subnet, site_subnets)
            if decision == "create":
                self._plan("create", "network", r.subnet)
                self.summary.networks.created += 1
                if not self.cfg.dry_run:
                    created = self.ip.create_network(
                        self._tag(
                            {
                                "site_id": site_id,
                                "subnet": r.subnet,
                                "description": "Advertised over NetBird",
                            },
                            f"route:{r.external_id}",
                        )
                    )
                    network_id = created["id"]
                    all_networks.append(created)
            elif decision == "summary":
                # A summary route: the advertised CIDR contains networks
                # IPMaze already holds. Store it with no network link and
                # create nothing — core matches it by containment on read.
                network_id = None

            payload = {
                "subnet": r.subnet,
                "site_id": site_id,
                "network_id": network_id,
                "router_member_id": member_id,
                "metric": r.metric,
                "masquerade": r.masquerade,
                "enabled": r.enabled,
            }
            applied.add(r.external_id)
            row = by_external.get(r.external_id)
            if row is None:
                self._plan("create", "route", f"{r.subnet}@{r.site_name}")
                self.summary.routes.created += 1
                if not self.cfg.dry_run:
                    self.ip.create_route(
                        overlay_id, self._tag(payload, r.external_id)
                    )
            elif _changed(row, payload):
                self._plan("update", "route", f"{r.subnet}@{r.site_name}")
                self.summary.routes.updated += 1
                if not self.cfg.dry_run:
                    self.ip.update_route(overlay_id, row["id"], payload)
            else:
                self.summary.routes.skipped += 1

        if self.cfg.sync_delete:
            for external_id, row in by_external.items():
                if external_id in applied:
                    continue
                self._plan("delete", "route", row.get("subnet", ""))
                self.summary.routes.deleted += 1
                if not self.cfg.dry_run:
                    self.ip.delete_route(overlay_id, row["id"])


def _site_id(sites: dict[str, str], name: Optional[str]) -> Optional[str]:
    """Site name -> id, case-insensitively (mapping resolved the NAME)."""
    if not name:
        return None
    if name in sites:
        return sites[name]
    lowered = name.strip().lower()
    for site_name, site_id in sites.items():
        if site_name.strip().lower() == lowered:
            return site_id
    return None


def _changed(row: dict, payload: dict) -> bool:
    """True when any field in `payload` differs from the stored row.

    Only the keys we send are compared, so server-side extras (ids, audit
    columns, derived fields) never trigger a spurious update."""
    for key, value in payload.items():
        current = row.get(key)
        if isinstance(value, str) and isinstance(current, str):
            if current != value:
                return True
        elif current != value:
            return True
    return False

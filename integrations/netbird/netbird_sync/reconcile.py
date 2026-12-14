"""Apply a desired state to IPMaze, idempotently.

Ownership is the whole discipline here: this sync only ever updates or
deletes rows carrying its own `external_source`. A row with `external_source`
NULL belongs to the operator and is left alone even when it collides by name.

The one deliberate exception is the mesh interface: when a peer matches a Host
the operator already had, the interface this integration adds to that Host is
its own row on someone else's Host, and it is created, updated and removed
with the member.

A peer can also be a gateway the operator recorded as an APPLIANCE (#401: a
router running the NetBird client). Matched by name, it becomes that
appliance's member — no Host is created for it, it gets no interface, and its
NetBird address stays on the member row (`overlay_ip`), which core accepts on
a mesh with a range for a member without a host. The appliance itself is the
operator's and is never written.

Order of operations (reverse for deletes):

    overlay → hosts → range move → mesh network → interfaces → members → routes

Routes come last because they reference a member; members reference a host;
hosts and the mesh network must exist before an interface can carry an IP.

The range is the one place core can refuse (409) a cycle that would otherwise
converge, so it is sent with care (#343), and NOTHING recorded is ever lost
for it. A range given to an overlay that had none first clears our member
rows' `overlay_ip` (core refuses it while one is set) — unless a member we
don't own carries one too, and then the range waits. A range MOVE goes after
the hosts and is only tried when core can't refuse it for an address: every
peer's new address is a usable one of the new range, and every interface on
the mesh network that stays outside it (or on its network / broadcast
address) is our own wt0 on a peer's host, about to get its new address. Those
rows lose their address just for the move and get it back if core refuses
anyway. A move that can't happen is one warning; the cycle then runs on the
old range, and an interface is only ever written with an address of the range
its network has.
"""
from __future__ import annotations

import logging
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
        self._no_peers = False

    # -- write helpers ------------------------------------------------

    def _tag(self, payload: dict, external_id: str) -> dict:
        """Stamp ownership on everything this integration creates."""
        return {**payload, "external_source": self.es, "external_id": external_id}

    def _owned(self, rows: list[dict]) -> list[dict]:
        return [r for r in rows if r.get("external_source") == self.es]

    def _plan(self, op: str, kind: str, label: str) -> None:
        log.info("%s %s %s%s", op, kind, label, " (dry-run)" if self.cfg.dry_run else "")

    # -- entry point --------------------------------------------------

    def _deletes_allowed(self) -> bool:
        return self.cfg.sync_delete and not self._no_peers

    def run(self, desired: DesiredState) -> SyncSummary:
        for reason in desired.skipped:
            log.warning("Skipped: %s", reason)
        # No peers at all is an outage, a token that lost its access or an
        # emptied account — never a reason to delete the mesh (#449). The
        # cycle still creates and updates; it deletes nothing.
        self._no_peers = not desired.members
        if self._no_peers and self.cfg.sync_delete:
            log.warning(
                "NetBird listed no peers: deleting nothing this cycle. Remove "
                "the overlay's rows by hand if the account is really empty."
            )

        sites = {s["name"]: s["id"] for s in (self.ip.list_sites() or [])}
        overlay = self._ensure_overlay()
        if overlay is None:
            # dry-run with nothing to update yet: nothing downstream can be
            # planned against an overlay id that does not exist.
            log.info("Dry-run: overlay %r would be created", self.cfg.overlay_name)
            self.summary.members.skipped += len(desired.members)
            self.summary.routes.skipped += len(desired.routes)
            return self.summary

        host_ids, appliance_ids = self._reconcile_hosts(desired.members)
        overlay = self._move_range(overlay, desired.members, host_ids, appliance_ids)
        mesh_network_id = self._ensure_mesh_network(overlay)
        self._reconcile_interfaces(
            desired.members, host_ids, mesh_network_id, overlay.get("subnet")
        )
        member_ids = self._reconcile_members(
            overlay["id"], desired.members, host_ids, appliance_ids,
            # Core refuses `overlay_ip` on a host member once the overlay owns
            # a network, whether or not this cycle could write the interfaces.
            overlay.get("network_id"), overlay.get("subnet"),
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
        if gains_range and self._unowned_member_addresses(row["id"]):
            # Core refuses the range while ANY member carries `overlay_ip`,
            # and one we don't own can't be cleared: clearing ours would only
            # see `_reconcile_members` write them back, every cycle.
            gains_range = False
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
            self._clear_member_addresses(row["id"], self.cfg.overlay_subnet)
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

    def _unowned_member_addresses(self, overlay_id: str) -> bool:
        theirs = [
            m for m in self.ip.list_members(overlay_id) or []
            if m.get("external_source") != self.es and m.get("overlay_ip")
        ]
        if theirs:
            log.warning(
                "overlay %r: the range %s waits — member(s) %s not owned by "
                "this sync still carry an overlay_ip, so core would refuse it",
                self.cfg.overlay_name, self.cfg.overlay_subnet,
                ", ".join(f"{m.get('name')} ({m.get('overlay_ip')})" for m in theirs),
            )
        return bool(theirs)

    def _clear_member_addresses(self, overlay_id: str, subnet: str) -> None:
        """Core refuses a range while a host member's row carries
        `overlay_ip` — the address is about to move to its interface — and
        one of a member without a host the range can't hold. An appliance's
        address that fits stays: it is where that address lives (#401)."""
        target = ip_network(subnet, strict=False)
        for m in self._owned(self.ip.list_members(overlay_id) or []):
            if m.get("overlay_ip") is None:
                continue
            if m.get("appliance_id") and _usable(m["overlay_ip"], target):
                continue
            self._plan("update", "member", m.get("name", ""))
            self.summary.members.updated += 1
            self.ip.update_member(overlay_id, m["id"], {"overlay_ip": None})

    def _move_range(
        self,
        overlay: dict,
        members: list[DesiredMember],
        host_ids: dict[str, str],
        appliance_ids: Optional[dict[str, str]] = None,
    ) -> dict:
        """Move the mesh range to the configured one when core can't refuse
        it for an address. Returns the overlay, moved or not; nothing
        recorded is lost either way."""
        target = self.cfg.overlay_subnet
        network_id = overlay.get("network_id")
        if not target or network_id is None or overlay.get("subnet") == target:
            return overlay
        new = ip_network(target, strict=False)

        # (a) Every peer's new address must be one the new range can hold.
        appliance_ids = appliance_ids or {}
        misfits = [
            m.mesh_ip for m in members
            if m.mesh_ip
            and (m.external_id in host_ids or m.external_id in appliance_ids)
            and not _usable(m.mesh_ip, new)
        ]
        if misfits:
            return self._move_refused(
                overlay, target,
                f"peer address(es) {', '.join(misfits)} are not usable in it",
            )

        # (b) What would stay in the way: only our own wt0 on a peer's host —
        # about to get its new address — may step aside. Anything else (a
        # hand-made interface, a bond's device row, a gone peer's) blocks it.
        peer_hosts = {
            host_ids[m.external_id] for m in members
            if m.mesh_ip and m.external_id in host_ids
        }
        aside, blockers = [], []
        for iface in self.ip.list_interfaces() or []:
            if iface.get("network_id") != network_id or not iface.get("ip"):
                continue
            if _usable(iface["ip"], new):
                continue
            if _is_ours(iface, self.cfg.overlay_interface) and iface.get("host_id") in peer_hosts:
                aside.append(iface)
            else:
                blockers.append(iface)
        if blockers:
            return self._move_refused(
                overlay, target,
                f"mesh_address_outside — {', '.join(i['ip'] for i in blockers)} "
                "would not be usable in it",
            )

        self._plan("update", "overlay", f"{self.cfg.overlay_name} range → {target}")
        self.summary.overlays.updated += 1
        if self.cfg.dry_run:
            return overlay

        # An appliance member's old address (#401) outside the new range
        # steps aside the same way; `_reconcile_members` writes the new one.
        members_aside = [
            r for r in self._owned(self.ip.list_members(overlay["id"]) or [])
            if r.get("appliance_id") and r.get("overlay_ip") and not _usable(r["overlay_ip"], new)
        ]

        # (c) Our old addresses step aside — the rows stay — and the range
        # moves; `_reconcile_interfaces` then writes the new addresses.
        for iface in aside:
            self.ip.update_interface(iface["id"], {"ip": None})
        for r in members_aside:
            self.ip.update_member(overlay["id"], r["id"], {"overlay_ip": None})
        try:
            return self.ip.update_overlay(overlay["id"], {"subnet": target})
        except Exception as exc:
            # (d) Refused anyway (or failed): every address goes back.
            for iface in aside:
                self.ip.update_interface(iface["id"], {"ip": iface["ip"]})
            for r in members_aside:
                self.ip.update_member(overlay["id"], r["id"], {"overlay_ip": r["overlay_ip"]})
            if not (isinstance(exc, IPMazeError) and exc.status == 409):
                raise
            return self._move_refused(
                overlay, target, f"core refused it, {exc.code}: {exc}"
            )

    def _move_refused(self, overlay: dict, target: str, why: str) -> dict:
        log.warning(
            "overlay %r: the range stays %s, it can't move to %s (%s); "
            "nothing was dropped",
            self.cfg.overlay_name, overlay.get("subnet"), target, why,
        )
        return overlay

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

    def _reconcile_hosts(
        self, members: list[DesiredMember]
    ) -> tuple[dict[str, str], dict[str, str]]:
        """peer id -> host id, and peer id -> appliance id, reusing what the
        operator recorded wherever possible.

        A peer that corresponds to a machine IPMaze already knows must NOT
        become a second Host. Matching is on hostname, case-insensitively,
        against EVERY in-scope host — not just the ones this sync owns. A
        peer that is none of the operator's hosts but carries the name of
        one of their appliances (#401: a gateway running NetBird, matched on
        its hostname or its NetBird name) is that appliance; a Host this sync
        made for it earlier is then retired like a gone peer's."""
        all_hosts = self.ip.list_hosts() or []
        by_hostname = {
            (h.get("hostname") or "").strip().lower(): h for h in all_hosts
        }
        owned = {h.get("external_id"): h for h in self._owned(all_hosts)}
        appliances = self._appliances_by_name()

        host_ids: dict[str, str] = {}
        appliance_ids: dict[str, str] = {}
        wanted_ids: set[str] = set()

        for m in members:
            if m.kind != KIND_SERVER or not m.hostname:
                continue

            theirs = by_hostname.get(m.hostname.strip().lower())
            if theirs is None or theirs.get("external_source") == self.es:
                gateway = next(
                    (
                        appliances[n.strip().lower()]
                        for n in (m.hostname, m.name)
                        if n and n.strip().lower() in appliances
                    ),
                    None,
                )
                if gateway is not None:
                    appliance_ids[m.external_id] = gateway["id"]
                    self.summary.hosts.skipped += 1
                    log.info(
                        "Peer %r matches appliance %r — recording it as that "
                        "appliance's member, with no host of its own",
                        m.name, gateway.get("name"),
                    )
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
        if self._deletes_allowed():
            for external_id, row in owned.items():
                if external_id in wanted_ids:
                    continue
                self._plan("delete", "host", row.get("hostname", ""))
                self.summary.hosts.deleted += 1
                if not self.cfg.dry_run:
                    self.ip.delete_host(row["id"])
        return host_ids, appliance_ids

    def _appliances_by_name(self) -> dict[str, dict]:
        """The operator's appliances by lower-cased name. Read only; an
        older core without them, or a token that can't list them, just means
        no gateway is matched."""
        try:
            rows = self.ip.list_appliances() or []
        except IPMazeError as exc:
            log.warning("appliances not readable (%s) — no peer is matched to one", exc)
            return {}
        by_name: dict[str, dict] = {}
        for a in rows:
            name = (a.get("name") or "").strip().lower()
            if name:
                by_name.setdefault(name, a)
        return by_name

    # -- interfaces ---------------------------------------------------

    def _reconcile_interfaces(
        self,
        members: list[DesiredMember],
        host_ids: dict[str, str],
        mesh_network_id: Optional[str],
        subnet: Optional[str],
    ) -> None:
        if mesh_network_id is None:
            return
        current = ip_network(subnet, strict=False) if subnet else None

        # Ours only: never a bond's device row; our own named row first.
        existing = [
            i for i in (self.ip.list_interfaces() or [])
            if i.get("network_id") == mesh_network_id
            and not i.get("represents_bond_id")
        ]
        by_host: dict[str, dict] = {}
        for i in existing:
            if i.get("host_id") not in by_host or _is_ours(i, self.cfg.overlay_interface):
                by_host[i.get("host_id")] = i
        wanted_hosts: set[str] = set()

        for m in members:
            host_id = host_ids.get(m.external_id)
            if host_id is None or not m.mesh_ip:
                continue
            wanted_hosts.add(host_id)
            row = by_host.get(host_id)
            if current is not None and not _usable(m.mesh_ip, current):
                # A range that couldn't move (already one warning) or a peer
                # NetBird numbered outside it: core would refuse the
                # address, so whatever the row holds stays.
                pending = subnet != self.cfg.overlay_subnet
                log.log(
                    logging.INFO if pending else logging.WARNING,
                    "peer %r: %s is not an address of the mesh range %s — "
                    "its interface is left as it is",
                    m.name, m.mesh_ip, subnet,
                )
                self.summary.interfaces.skipped += 1
                continue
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
        if self._deletes_allowed():
            for host_id, row in by_host.items():
                if host_id in wanted_hosts or not _is_ours(row, self.cfg.overlay_interface):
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
        appliance_ids: dict[str, str],
        mesh_network_id: Optional[str],
        subnet: Optional[str] = None,
    ) -> dict[str, str]:
        existing = self._owned(self.ip.list_members(overlay_id) or [])
        current = ip_network(subnet, strict=False) if subnet else None
        by_external = {r.get("external_id"): r for r in existing}
        member_ids: dict[str, str] = {}

        for m in members:
            appliance_id = appliance_ids.get(m.external_id)
            if not mesh_network_id:
                # WITHOUT a mesh network — including the degraded case where
                # NETBIRD_OVERLAY_SITE did not resolve — the member row is the
                # only place left to record the address, and leaving it out
                # would lose it entirely.
                overlay_ip = m.mesh_ip
            elif appliance_id and m.mesh_ip and current is not None and _usable(m.mesh_ip, current):
                # An appliance has no interface: its address on the range IS
                # the member row's (#401).
                overlay_ip = m.mesh_ip
            else:
                # With a mesh network a host's address lives on its interface
                # and core rejects it here.
                overlay_ip = None
            payload = {
                "name": m.name,
                "kind": m.kind,
                "host_id": host_ids.get(m.external_id),
                "appliance_id": appliance_id,
                "overlay_ip": overlay_ip,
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

        if self._deletes_allowed():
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

        if self._deletes_allowed():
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


def _usable(ip: str, net) -> bool:
    """An address core lets an interface hold in `net`: inside it, and not
    its network or broadcast address (both usable on an IPv4 /31-/32 and an
    IPv6 /127-/128), like core's `_reserved_endpoints`."""
    try:
        addr = ip_address(ip)
    except ValueError:
        return False
    if addr.version != net.version or addr not in net:
        return False
    if net.prefixlen >= (31 if net.version == 4 else 127):
        return True
    return addr not in (net.network_address, net.broadcast_address)


def _is_ours(iface: dict, name: str) -> bool:
    """The mesh interface this sync writes: named like it, never a bond's
    device row."""
    return iface.get("name") == name and not iface.get("represents_bond_id")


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

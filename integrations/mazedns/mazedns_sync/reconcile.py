"""Desired records → MazeDNS, touching only the rows this sync owns.

One cycle:
  1. read EVERY rewrite (one GET, MazeDNS doesn't page): ours are the rows
     whose `source` is ours, keyed by (`external_id`, `rrtype`); the others
     only tell which names are already taken;
  2. delete our rows nothing wants any more (host gone, label removed,
     address gone, renamed, a name collision) — first, so a name freed this
     cycle can be taken by another object in the same cycle;
  3. update our rows whose address changed, passing `enabled` back as found
     (a row switched off in the console stays off);
  4. create the missing ones. A name another owner already serves with
     scope `all` is a conflict: logged and skipped, never written. A 409
     from MazeDNS (a race with the console) is the same conflict.

A rename is delete + create: MazeDNS can't change a rewrite's domain in place.
"""
from __future__ import annotations

import ipaddress
from dataclasses import dataclass, field

from .config import Config
from .logging_config import get_logger
from .mapping import Desired, Record
from .mazedns_client import MazeDNSClient, MazeDNSConflict

log = get_logger("reconcile")


@dataclass
class Summary:
    created: int = 0
    updated: int = 0
    deleted: int = 0
    unchanged: int = 0
    conflicts: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)

    def as_lines(self) -> list[str]:
        return [
            f"created {self.created}",
            f"updated {self.updated}",
            f"deleted {self.deleted}",
            f"unchanged {self.unchanged}",
            f"conflicts {len(self.conflicts)}",
            f"skipped {len(self.skipped)}",
        ]


def _same_ip(a: str, b: str) -> bool:
    try:
        return ipaddress.ip_address(a) == ipaddress.ip_address(b)
    except ValueError:
        return a == b


def _scope_all(row: dict) -> bool:
    return (row.get("scope_type") or "all") == "all"


class Reconciler:
    def __init__(self, dns: MazeDNSClient, cfg: Config) -> None:
        self.dns = dns
        self.cfg = cfg

    def run(self, desired: Desired) -> Summary:
        summary = Summary(skipped=list(desired.skipped))
        for line in desired.skipped:
            log.warning("Not published: %s", line)

        rows = self.dns.list_rewrites()
        mine = [r for r in rows if r.get("source") == self.cfg.source]
        # Names served to everyone by another owner (manual or another sync).
        taken = {
            (r["domain"], r["rrtype"]): r for r in rows
            if r.get("source") != self.cfg.source and _scope_all(r)
        }

        current: dict[tuple[str, str], dict] = {}
        to_delete: list[dict] = []
        for r in mine:
            key = (r.get("external_id") or "", r["rrtype"])
            want = desired.records.get(key[0])
            if want is None or want.rrtype != key[1] or key in current:
                to_delete.append(r)
            else:
                current[key] = r

        to_update: list[tuple[dict, Record]] = []
        to_create: list[Record] = []
        for eid, want in sorted(desired.records.items()):
            row = current.get((eid, want.rrtype))
            if row is not None and row["domain"] != want.domain:
                to_delete.append(row)
                row = None
            if row is None:
                to_create.append(want)
            elif not _same_ip(row["value"], want.value) or not _scope_all(row):
                to_update.append((row, want))
            else:
                summary.unchanged += 1

        if desired.inventory_empty and to_delete:
            log.warning(
                "IPMaze answered no host, appliance or VIP: keeping the %d "
                "published records this cycle. Delete them in MazeDNS if the "
                "inventory is really empty.", len(to_delete),
            )
            to_delete = []
        for row in to_delete:
            self._delete(row, summary)
        for row, want in to_update:
            self._update(row, want, summary)
        for want in to_create:
            other = taken.get((want.domain, want.rrtype))
            if other is not None:
                owner = f"source {other['source']!r}" if other.get("source") else "a manual rewrite"
                self._conflict(want, f"{owner} already serves it", summary)
                continue
            self._create(want, summary)
        return summary

    # ---- writes ----

    def _delete(self, row: dict, summary: Summary) -> None:
        what = f"{row['domain']} {row['rrtype']} {row['value']}"
        if self.cfg.dry_run:
            log.info("[dry-run] would delete %s", what)
        else:
            self.dns.delete_rewrite(row["id"], self.cfg.source)
            log.info("Deleted %s", what)
        summary.deleted += 1

    def _update(self, row: dict, want: Record, summary: Summary) -> None:
        what = f"{want.domain} {want.rrtype} {row['value']} → {want.value} ({want.what})"
        if self.cfg.dry_run:
            log.info("[dry-run] would update %s", what)
        else:
            try:
                self.dns.update_rewrite(row["id"], want.value,
                                        bool(row.get("enabled", True)),
                                        self.cfg.source)
            except MazeDNSConflict as exc:
                self._conflict(want, str(exc), summary)
                return
            log.info("Updated %s", what)
        summary.updated += 1

    def _create(self, want: Record, summary: Summary) -> None:
        what = f"{want.domain} {want.rrtype} {want.value} ({want.what})"
        if self.cfg.dry_run:
            log.info("[dry-run] would create %s", what)
        else:
            try:
                self.dns.create_rewrite(want.domain, want.rrtype, want.value,
                                        self.cfg.source, want.external_id)
            except MazeDNSConflict as exc:
                self._conflict(want, str(exc), summary)
                return
            log.info("Created %s", what)
        summary.created += 1

    def _conflict(self, want: Record, why: str, summary: Summary) -> None:
        line = f"{want.domain} {want.rrtype} ({want.what}): {why}"
        log.warning("Conflict, left alone: %s", line)
        summary.conflicts.append(line)

"""In-memory MazeDNS with the rewrite-ownership contract of MazeDNS#38.

Same interface as MazeDNSClient. It enforces what the real server does, so a
reconcile that forgets an owner fails here the way it would there:

- POST upserts only over a row of the SAME source, otherwise 409;
- PUT changing the value needs the row's source, DELETE needs `?source=`;
- `writes` records every mutating call, so a test can assert "no write".
"""
from __future__ import annotations

from typing import Optional

from mazedns_sync.mazedns_client import MazeDNSConflict, MazeDNSTooOld


class FakeMazeDNS:
    def __init__(self, *, owned: bool = True) -> None:
        self.rows: dict[int, dict] = {}
        self.writes: list[tuple] = []
        self.owned = owned  # False = a MazeDNS without #38
        self._next = 1
        # Raised by the next create, to simulate a race with the console.
        self.race: Optional[str] = None

    # ---- seeding ----

    def seed(self, domain: str, rrtype: str, value: str, *, source: str = "",
             external_id: str = "", enabled: bool = True,
             scope_type: str = "all") -> int:
        rid = self._next
        self._next += 1
        self.rows[rid] = {
            "id": rid, "domain": domain, "rrtype": rrtype, "value": value,
            "enabled": enabled, "updated_at": 0, "scope_type": scope_type,
            "source": source, "external_id": external_id,
        }
        return rid

    def find(self, domain: str, rrtype: str = "A") -> list[dict]:
        return [r for r in self.rows.values()
                if r["domain"] == domain and r["rrtype"] == rrtype]

    # ---- client interface ----

    def me(self) -> dict:
        return {"username": "token:ipam-sync", "role": "admin"}

    def list_rewrites(self) -> list[dict]:
        rows = [dict(r) for r in self.rows.values()]
        if not self.owned:
            for r in rows:
                r.pop("source"), r.pop("external_id")
        if any("source" not in r for r in rows):
            raise MazeDNSTooOld("no ownership")
        return rows

    def create_rewrite(self, domain, rrtype, value, source, external_id):
        self.writes.append(("create", domain, rrtype, value))
        if self.race:
            msg, self.race = self.race, None
            raise MazeDNSConflict(msg)
        for r in self.rows.values():
            if r["domain"] == domain and r["rrtype"] == rrtype and r["scope_type"] == "all":
                if r["source"] != source:
                    raise MazeDNSConflict(f"another owner already serves {domain} {rrtype}")
                r.update(value=value, external_id=external_id)
                return dict(r)
            if external_id and (r["source"], r["external_id"], r["rrtype"]) == (source, external_id, rrtype):
                raise MazeDNSConflict("external_id already used for another name")
        return self.rows[self.seed(domain, rrtype, value, source=source,
                                   external_id=external_id)]

    def update_rewrite(self, rewrite_id, value, enabled, source):
        self.writes.append(("update", rewrite_id, value, enabled))
        r = self.rows[rewrite_id]
        if r["source"] != source:
            raise MazeDNSConflict("owner mismatch")
        r.update(value=value, enabled=enabled, scope_type="all")
        return dict(r)

    def delete_rewrite(self, rewrite_id, source):
        self.writes.append(("delete", rewrite_id))
        if self.rows[rewrite_id]["source"] != source:
            raise MazeDNSConflict("owner mismatch")
        del self.rows[rewrite_id]

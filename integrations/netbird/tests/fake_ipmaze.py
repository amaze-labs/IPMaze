"""An in-memory stand-in for IPMazeClient used by the reconcile tests.

Implements the surface the Reconciler calls, with enough server-side
behaviour to make the assertions meaningful:

  - rows get a generated id on create,
  - `list_hosts` / `list_networks` filter by external_source when asked (so
    ownership logic is exercised, exactly like the real API),
  - deleting a host cascades its interfaces and members, and deleting a
    member cascades its routes, like the real FKs.

It records every mutating call so tests can assert "DRY_RUN wrote nothing".
"""
from __future__ import annotations

import itertools
from typing import Optional

_ids = itertools.count(1)


def _new_id(prefix: str) -> str:
    return f"{prefix}-{next(_ids)}"


class FakeIPMaze:
    def __init__(self, sites: Optional[dict[str, str]] = None) -> None:
        # name -> id, pre-seeded: this integration never creates a Site.
        self.sites = sites or {}
        self.networks: dict[str, dict] = {}
        self.hosts: dict[str, dict] = {}
        self.interfaces: dict[str, dict] = {}
        self.overlays: dict[str, dict] = {}
        self.members: dict[str, dict] = {}
        self.routes: dict[str, dict] = {}
        self.writes: list[str] = []

    # -- sites (read only) --
    def list_sites(self) -> list[dict]:
        return [{"id": sid, "name": name} for name, sid in self.sites.items()]

    def seed_site(self, name: str) -> str:
        self.sites[name] = self.sites.get(name) or _new_id("site")
        return self.sites[name]

    # -- networks --
    def list_networks(self, external_source: Optional[str] = None) -> list[dict]:
        return _filt(self.networks, external_source)

    def create_network(self, payload: dict) -> dict:
        self.writes.append("create_network")
        if payload.get("kind") == "mesh":
            # Core: a mesh network is only ever made through its overlay.
            raise AssertionError("POST /api/networks with kind mesh is a 422")
        row = {**payload, "id": _new_id("net")}
        self.networks[row["id"]] = row
        return row

    def delete_network(self, nid: str) -> None:
        self.writes.append("delete_network")
        self.networks.pop(nid, None)

    # -- hosts --
    def list_hosts(self, external_source: Optional[str] = None) -> list[dict]:
        return _filt(self.hosts, external_source)

    def create_host(self, payload: dict) -> dict:
        self.writes.append("create_host")
        row = {**payload, "id": _new_id("host")}
        self.hosts[row["id"]] = row
        return row

    def update_host(self, hid: str, payload: dict) -> dict:
        self.writes.append("update_host")
        self.hosts[hid].update(payload)
        return self.hosts[hid]

    def delete_host(self, hid: str) -> None:
        self.writes.append("delete_host")
        self.hosts.pop(hid, None)
        for iid in [i for i, v in self.interfaces.items() if v.get("host_id") == hid]:
            self.interfaces.pop(iid)
        for mid in [m for m, v in self.members.items() if v.get("host_id") == hid]:
            self._drop_member(mid)

    # -- interfaces --
    def list_interfaces(self) -> list[dict]:
        return [dict(r) for r in self.interfaces.values()]

    def create_interface(self, payload: dict) -> dict:
        self.writes.append("create_interface")
        row = {**payload, "id": _new_id("if")}
        self.interfaces[row["id"]] = row
        return row

    def update_interface(self, iid: str, payload: dict) -> dict:
        self.writes.append("update_interface")
        self.interfaces[iid].update(payload)
        return self.interfaces[iid]

    def delete_interface(self, iid: str) -> None:
        self.writes.append("delete_interface")
        self.interfaces.pop(iid, None)

    # -- overlays --
    def list_overlays(self, provider: Optional[str] = None) -> list[dict]:
        rows = [dict(r) for r in self.overlays.values()]
        if provider:
            rows = [r for r in rows if r.get("provider") == provider]
        return rows

    def _ensure_mesh(self, overlay: dict, subnet: str) -> None:
        """Core's ensure_mesh_network: a subnet on an overlay creates (or
        moves) a site-less kind "mesh" network and links it."""
        nid = overlay.get("network_id")
        if nid is None:
            nid = _new_id("net")
            self.networks[nid] = {"id": nid, "kind": "mesh", "site_id": None}
            overlay["network_id"] = nid
        self.networks[nid]["subnet"] = subnet

    def create_overlay(self, payload: dict) -> dict:
        self.writes.append("create_overlay")
        row = {**payload, "id": _new_id("ov"), "network_id": payload.get("network_id")}
        self.overlays[row["id"]] = row
        if row.get("subnet"):
            self._ensure_mesh(row, row["subnet"])
        return row

    def update_overlay(self, oid: str, payload: dict) -> dict:
        self.writes.append("update_overlay")
        row = self.overlays[oid]
        row.update(payload)
        if payload.get("subnet"):
            self._ensure_mesh(row, payload["subnet"])
        return row

    def delete_overlay(self, oid: str) -> None:
        self.writes.append("delete_overlay")
        self.overlays.pop(oid, None)

    # -- members --
    def list_members(self, overlay_id: str) -> list[dict]:
        return [
            dict(r) for r in self.members.values() if r["overlay_id"] == overlay_id
        ]

    def create_member(self, overlay_id: str, payload: dict) -> dict:
        self.writes.append("create_member")
        row = {**payload, "id": _new_id("mem"), "overlay_id": overlay_id}
        self.members[row["id"]] = row
        return row

    def update_member(self, overlay_id: str, mid: str, payload: dict) -> dict:
        self.writes.append("update_member")
        self.members[mid].update(payload)
        return self.members[mid]

    def delete_member(self, overlay_id: str, mid: str) -> None:
        self.writes.append("delete_member")
        self._drop_member(mid)

    def _drop_member(self, mid: str) -> None:
        self.members.pop(mid, None)
        for rid in [
            r for r, v in self.routes.items() if v.get("router_member_id") == mid
        ]:
            self.routes.pop(rid)

    # -- routes --
    def list_routes(self, overlay_id: str) -> list[dict]:
        return [
            dict(r) for r in self.routes.values() if r["overlay_id"] == overlay_id
        ]

    def create_route(self, overlay_id: str, payload: dict) -> dict:
        self.writes.append("create_route")
        row = {**payload, "id": _new_id("rt"), "overlay_id": overlay_id}
        self.routes[row["id"]] = row
        return row

    def update_route(self, overlay_id: str, rid: str, payload: dict) -> dict:
        self.writes.append("update_route")
        self.routes[rid].update(payload)
        return self.routes[rid]

    def delete_route(self, overlay_id: str, rid: str) -> None:
        self.writes.append("delete_route")
        self.routes.pop(rid, None)


def _filt(table: dict, external_source: Optional[str]) -> list[dict]:
    rows = list(table.values())
    if external_source is None:
        return [dict(r) for r in rows]
    return [dict(r) for r in rows if r.get("external_source") == external_source]

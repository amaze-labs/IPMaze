"""An in-memory stand-in for IPMazeClient used by the reconcile tests.

Implements the same surface the Reconciler calls, with just enough server-side
behaviour to make the assertions meaningful:

  - rows get a generated id on create,
  - list endpoints filter by external_source (so untagged/manual rows are
    invisible to the sync, exactly like the real API), and
  - appliance reads embed their ports; deletes cascade ports/interfaces.

It records every write so tests can assert "DRY_RUN wrote nothing".
"""
from __future__ import annotations

import itertools
from typing import Optional

_ids = itertools.count(1)


def _new_id(prefix: str) -> str:
    return f"{prefix}-{next(_ids)}"


class FakeIPMaze:
    def __init__(self) -> None:
        self.networks: dict[str, dict] = {}
        self.appliances: dict[str, dict] = {}
        self.ports: dict[str, dict] = {}  # port_id -> port (has appliance_id)
        self.hosts: dict[str, dict] = {}
        self.interfaces: dict[str, dict] = {}
        self.links: list[dict] = []
        # Rows the sync never lists, made by hand on a network: deleting the
        # network cascades them, like the real API (#447).
        self.vips: dict[str, dict] = {}
        self.reservations: dict[str, dict] = {}
        self.writes: list[str] = []  # audit trail of mutating calls

    # -- networks --
    def list_networks(self, external_source: Optional[str] = None) -> list[dict]:
        return _filt(self.networks, external_source)

    def create_network(self, payload: dict) -> dict:
        self.writes.append("create_network")
        row = {**payload, "id": _new_id("net")}
        self.networks[row["id"]] = row
        return row

    def update_network(self, nid: str, payload: dict) -> dict:
        self.writes.append("update_network")
        self.networks[nid].update(payload)
        return self.networks[nid]

    def delete_network(self, nid: str) -> None:
        self.writes.append("delete_network")
        self.networks.pop(nid, None)
        for table in (self.interfaces, self.vips, self.reservations):
            for rid in [r for r, v in table.items() if v.get("network_id") == nid]:
                table.pop(rid)

    def list_network_addresses(self, nid: str) -> list[dict]:
        rows = [{"ip": i.get("ip"), "kind": "host", "interface_id": i["id"]}
                for i in self.interfaces.values() if i.get("network_id") == nid and i.get("ip")]
        rows += [{"ip": v["ip"], "kind": "vip", "vip_id": v["id"]}
                 for v in self.vips.values() if v["network_id"] == nid]
        rows += [{"ip": r["ip"], "kind": "reservation", "reservation_id": r["id"]}
                 for r in self.reservations.values() if r["network_id"] == nid]
        return rows

    # -- appliances --
    def list_appliances(self, external_source: Optional[str] = None) -> list[dict]:
        out = []
        for a in _filt(self.appliances, external_source):
            a = dict(a)
            a["ports"] = [p for p in self.ports.values() if p["appliance_id"] == a["id"]]
            out.append(a)
        return out

    def create_appliance(self, payload: dict) -> dict:
        self.writes.append("create_appliance")
        row = {**payload, "id": _new_id("app")}
        self.appliances[row["id"]] = row
        return row

    def update_appliance(self, aid: str, payload: dict) -> dict:
        self.writes.append("update_appliance")
        self.appliances[aid].update(payload)
        return self.appliances[aid]

    def delete_appliance(self, aid: str) -> None:
        self.writes.append("delete_appliance")
        self.appliances.pop(aid, None)
        for pid in [p for p, v in self.ports.items() if v["appliance_id"] == aid]:
            self.ports.pop(pid)

    # -- ports --
    def create_port(self, aid: str, payload: dict) -> dict:
        self.writes.append("create_port")
        row = {**payload, "id": _new_id("port"), "appliance_id": aid}
        self.ports[row["id"]] = row
        return row

    def update_port(self, aid: str, pid: str, payload: dict) -> dict:
        self.writes.append("update_port")
        self.ports[pid].update(payload)
        return self.ports[pid]

    def delete_port(self, aid: str, pid: str) -> None:
        self.writes.append("delete_port")
        self.ports.pop(pid, None)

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
        for iid in [i for i, v in self.interfaces.items() if v["host_id"] == hid]:
            self.interfaces.pop(iid)

    # -- interfaces --
    def list_interfaces(self) -> list[dict]:
        return list(self.interfaces.values())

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

    # -- links --
    def link_port_to_interface(self, aid: str, pid: str, iid: str) -> bool:
        for l in self.links:
            if l["port_id"] == pid or l["peer_interface_id"] == iid:
                return False  # already cabled (mimics 409)
        self.writes.append("create_link")
        self.links.append({"appliance_id": aid, "port_id": pid, "peer_interface_id": iid})
        return True


def _filt(table: dict, external_source: Optional[str]) -> list[dict]:
    rows = list(table.values())
    if external_source is None:
        return [dict(r) for r in rows]
    return [dict(r) for r in rows if r.get("external_source") == external_source]

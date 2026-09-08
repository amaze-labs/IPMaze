"""Read-only topology graph for the caller's scope.

A single GET assembles the whole network graph — sites, networks,
appliances, hosts and VIPs as *nodes*, with the relationships between
them as *edges* (logical membership, physical cabling, site containment
and site-to-site VPNs). It is intended to back a topology / map view in
the SPA; it creates nothing and owns no tables.

Scope follows the same rules as every other router (routers/_scope.py):
all reads go through `scope_list`, so personal callers see only their own
rows and tenant callers (including `ipmzt_` service tokens) see the whole
tenant. Three focus modes, selected by query params:

  - none           → the entire in-scope graph.
  - ?site_id=…     → one site and everything attached to it.
  - ?network_id=…  → one network and its directly-connected members.

`site_id` and `network_id` are mutually exclusive (both → 422).

Bonds are not a node or edge type: link-aggregation membership is surfaced
as a denormalised `bond_id` (+ `bond_name`) on each port / interface (in
node `data`) and as `source_bond_id` / `target_bond_id` (+ matching
`*_bond_name`) on cable edges. There is therefore
no separate bonds collection in the response — the `bond_id` references
carry the same information without an extra round of joins.

All SELECTs are batched (one per table); membership is computed in memory,
so there is no N+1. It is a scoped GET, so the Phase 7 audit middleware
(which only records mutating requests) never touches it.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import Session, select

from dependencies import get_session, get_context, RequestContext
from models import (
    ApplianceLink,
    AppliancePort,
    Bond,
    Host,
    HostLink,
    Interface,
    InterfaceBridge,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
    SiteVpn,
    Vip,
)
from routers._scope import scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
# Response models (read-only)
# ---------------------------------------------------------------------

class TopoMeta(BaseModel):
    scope: str  # "all" | "site" | "network"
    site_id: Optional[str] = None
    network_id: Optional[str] = None


class TopoNode(BaseModel):
    id: str  # "<type>:<uuid>" — globally unique across tables
    type: str  # "site" | "network" | "appliance" | "host" | "vip"
    label: str
    # Grouping hint: the site this node belongs to (raw UUID as string).
    # For a host it is derived from the networks of its (in-scope)
    # interfaces and may be null (no/ambiguous site).
    site_id: Optional[str] = None
    data: dict = {}


class TopoEdge(BaseModel):
    id: str
    source: str  # a TopoNode.id
    target: str  # a TopoNode.id
    layer: str  # "physical" | "logical" | "site"
    kind: str  # "cable" | "membership" | "containment" | "vpn"
    data: dict = {}


class TopoResponse(BaseModel):
    meta: TopoMeta
    nodes: list[TopoNode]
    edges: list[TopoEdge]


# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------

def _nid(node_type: str, obj_id) -> str:
    return f"{node_type}:{obj_id}"


def _all(session: Session, model, ctx: RequestContext) -> list:
    """Every in-scope row of `model` (one batched SELECT)."""
    return list(session.exec(scope_list(select(model), model, ctx)).all())


# ---------------------------------------------------------------------
# Route
# ---------------------------------------------------------------------

@router.get("/api/topology", tags=["topology"], response_model=TopoResponse)
def get_topology(
    site_id: Optional[UUID] = Query(default=None),
    network_id: Optional[UUID] = Query(default=None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
) -> TopoResponse:
    if site_id is not None and network_id is not None:
        raise HTTPException(
            status_code=422,
            detail="site_id and network_id are mutually exclusive",
        )

    # ---- batched, scope-filtered reads (no N+1) ----
    sites = _all(session, Site, ctx)
    networks = _all(session, Network, ctx)
    appliances = _all(session, NetworkAppliance, ctx)
    hosts = _all(session, Host, ctx)
    vips = _all(session, Vip, ctx)
    interfaces = _all(session, Interface, ctx)
    ports = _all(session, AppliancePort, ctx)
    links = _all(session, ApplianceLink, ctx)
    host_links = _all(session, HostLink, ctx)
    interface_bridges = _all(session, InterfaceBridge, ctx)
    vpns = _all(session, SiteVpn, ctx)
    bonds = _all(session, Bond, ctx)
    overlays = _all(session, Overlay, ctx)
    overlay_members = _all(session, OverlayMember, ctx)
    overlay_routes = _all(session, OverlayRoute, ctx)

    # Networks that ARE an overlay's address range. They are a virtual
    # address space, not a location, so they must not vote on where a
    # host is (see _host_site below).
    overlay_network_ids = {
        o.network_id for o in overlays if o.network_id is not None
    }

    sites_by_id = {s.id: s for s in sites}
    networks_by_id = {n.id: n for n in networks}
    hosts_by_id = {h.id: h for h in hosts}
    ports_by_id = {p.id: p for p in ports}
    ifaces_by_id = {i.id: i for i in interfaces}
    # Bonds are not nodes/edges; we only surface their name alongside each
    # denormalised bond_id so the UI can label aggregated (LAG) links.
    bond_name_by_id = {b.id: b.name for b in bonds}

    def _bond_name(bid) -> Optional[str]:
        return bond_name_by_id.get(bid) if bid is not None else None

    # ---- decide which entities are in focus for the requested scope ----
    if site_id is not None:
        scope = "site"
        focus_site = scoped_get(session, Site, site_id, ctx, "Site not found")

        inc_sites = {focus_site.id}
        inc_networks = {n.id for n in networks if n.site_id == focus_site.id}
        inc_appliances = {
            a.id for a in appliances if a.site_id == focus_site.id
        }
        inc_interfaces = {
            i.id for i in interfaces if i.network_id in inc_networks
        }
        inc_vips = {v.id for v in vips if v.network_id in inc_networks}
        inc_hosts = {
            ifaces_by_id[i].host_id
            for i in inc_interfaces
            if ifaces_by_id[i].host_id in hosts_by_id
        }
        inc_vpns = {
            vp.id
            for vp in vpns
            if focus_site.id in (vp.site_a_id, vp.site_b_id)
        }
        # A VPN edge needs both endpoint sites to be nodes. Pull in the peer
        # site(s) referenced by the included VPNs so those edges aren't left
        # dangling — the only addition beyond the focus site itself.
        for vp in vpns:
            if vp.id in inc_vpns:
                for peer in (vp.site_a_id, vp.site_b_id):
                    if peer in sites_by_id:
                        inc_sites.add(peer)

    elif network_id is not None:
        scope = "network"
        focus_net = scoped_get(
            session, Network, network_id, ctx, "Network not found"
        )

        inc_networks = {focus_net.id}
        inc_sites = (
            {focus_net.site_id} if focus_net.site_id in sites_by_id else set()
        )
        inc_interfaces = {
            i.id for i in interfaces if i.network_id == focus_net.id
        }
        inc_vips = {v.id for v in vips if v.network_id == focus_net.id}
        inc_hosts = {
            ifaces_by_id[i].host_id
            for i in inc_interfaces
            if ifaces_by_id[i].host_id in hosts_by_id
        }
        # Appliances either managed on this network OR cabled to one of its
        # interfaces.
        inc_appliances = {
            a.id
            for a in appliances
            if a.management_network_id == focus_net.id
        }
        for ln in links:
            if (
                ln.peer_interface_id in inc_interfaces
                and ln.port_id in ports_by_id
            ):
                inc_appliances.add(ports_by_id[ln.port_id].appliance_id)
        # Network scope does not surface site-to-site VPNs.
        inc_vpns = set()

    else:
        scope = "all"
        inc_sites = set(sites_by_id)
        inc_networks = set(networks_by_id)
        inc_appliances = {a.id for a in appliances}
        inc_interfaces = set(ifaces_by_id)
        inc_vips = {v.id for v in vips}
        inc_hosts = set(hosts_by_id)
        inc_vpns = {vp.id for vp in vpns}

    # ---- ports / links restricted to the included appliances & interfaces -
    inc_port_ids = {p.id for p in ports if p.appliance_id in inc_appliances}
    ports_by_appliance: dict[UUID, list[AppliancePort]] = {}
    for p in ports:
        if p.appliance_id in inc_appliances:
            ports_by_appliance.setdefault(p.appliance_id, []).append(p)

    inc_links = [
        ln
        for ln in links
        if ln.port_id in inc_port_ids
        and (
            (ln.peer_port_id is not None and ln.peer_port_id in inc_port_ids)
            or (
                ln.peer_interface_id is not None
                and ln.peer_interface_id in inc_interfaces
            )
        )
    ]

    # Host-to-host links: only when BOTH interfaces are in focus.
    inc_host_links = [
        hl
        for hl in host_links
        if hl.interface_a_id in inc_interfaces
        and hl.interface_b_id in inc_interfaces
    ]

    # Interface→bridge attachments (#75): only when BOTH interfaces are in focus.
    inc_interface_bridges = [
        ib
        for ib in interface_bridges
        if ib.vm_interface_id in inc_interfaces
        and ib.bridge_interface_id in inc_interfaces
    ]

    # Host → site grouping: derived from the host's *included* interfaces'
    # networks. A single distinct site → that site; none / multiple → null.
    ifaces_by_host: dict[UUID, list[Interface]] = {}
    for i in interfaces:
        if i.id in inc_interfaces and i.host_id in inc_hosts:
            ifaces_by_host.setdefault(i.host_id, []).append(i)

    def _host_site(host_id: UUID) -> Optional[str]:
        """The host's Site, when its interfaces agree on exactly one.

        Interfaces on an overlay's own network are skipped: that network
        exists at one arbitrary Site for schema reasons, and letting it
        count would make EVERY host that joins an overlay ambiguous and
        so site-less."""
        site_ids = {
            networks_by_id[i.network_id].site_id
            for i in ifaces_by_host.get(host_id, [])
            if i.network_id in networks_by_id
            and i.network_id not in overlay_network_ids
        }
        return str(next(iter(site_ids))) if len(site_ids) == 1 else None

    # ---- build nodes ----
    nodes: dict[str, TopoNode] = {}

    for sid in inc_sites:
        s = sites_by_id[sid]
        nid = _nid("site", s.id)
        nodes[nid] = TopoNode(
            id=nid, type="site", label=s.name, site_id=str(s.id),
            data={"name": s.name},
        )

    for nid_ in inc_networks:
        n = networks_by_id[nid_]
        nid = _nid("network", n.id)
        nodes[nid] = TopoNode(
            id=nid, type="network", label=n.subnet,
            site_id=str(n.site_id),
            data={
                "subnet": n.subnet,
                "vlan": n.vlan,
                "overlay": n.id in overlay_network_ids,
            },
        )

    appliances_by_id = {a.id: a for a in appliances}
    for aid in inc_appliances:
        a = appliances_by_id[aid]
        nid = _nid("appliance", a.id)
        nodes[nid] = TopoNode(
            id=nid, type="appliance", label=a.name, site_id=str(a.site_id),
            data={
                "kind": a.kind,
                "management_ip": a.management_ip,
                "ports": [
                    {
                        "id": str(p.id),
                        "number": p.number,
                        "label": p.label,
                        "speed": p.speed,
                        "media": p.media,
                        "role": p.role,
                        "bond_id": str(p.bond_id) if p.bond_id else None,
                        "bond_name": _bond_name(p.bond_id),
                    }
                    for p in sorted(
                        ports_by_appliance.get(a.id, []),
                        key=lambda p: p.number,
                    )
                ],
            },
        )

    for hid in inc_hosts:
        h = hosts_by_id[hid]
        nid = _nid("host", h.id)
        nodes[nid] = TopoNode(
            id=nid, type="host", label=h.hostname, site_id=_host_site(h.id),
            data={
                "kind": h.kind,
                "interfaces": [
                    {
                        "id": str(i.id),
                        "name": i.name,
                        "ip": i.ip,
                        "network_id": str(i.network_id),
                        "bond_id": str(i.bond_id) if i.bond_id else None,
                        "bond_name": _bond_name(i.bond_id),
                    }
                    for i in ifaces_by_host.get(h.id, [])
                ],
            },
        )

    vips_by_id = {v.id: v for v in vips}
    for vid in inc_vips:
        v = vips_by_id[vid]
        nid = _nid("vip", v.id)
        net = networks_by_id.get(v.network_id)
        nodes[nid] = TopoNode(
            id=nid, type="vip", label=v.hostname,
            site_id=str(net.site_id) if net else None,
            data={"ip": v.ip, "network_id": str(v.network_id)},
        )

    # ---- build edges (only when both endpoints are present nodes) ----
    edges: dict[str, TopoEdge] = {}

    def _add_edge(edge: TopoEdge) -> None:
        if edge.source in nodes and edge.target in nodes:
            edges[edge.id] = edge

    # Logical: host ↔ network (one per host/network pair, deduped across
    # multiple interfaces on the same network).
    for i in interfaces:
        if i.id not in inc_interfaces or i.host_id not in inc_hosts:
            continue
        src = _nid("host", i.host_id)
        tgt = _nid("network", i.network_id)
        _add_edge(
            TopoEdge(
                id=f"member:{src}-{tgt}",
                source=src, target=tgt,
                layer="logical", kind="membership",
                data={"network_id": str(i.network_id)},
            )
        )

    # Logical: vip ↔ network.
    for vid in inc_vips:
        v = vips_by_id[vid]
        src = _nid("vip", v.id)
        tgt = _nid("network", v.network_id)
        _add_edge(
            TopoEdge(
                id=f"member:{src}-{tgt}",
                source=src, target=tgt,
                layer="logical", kind="membership",
                data={"network_id": str(v.network_id)},
            )
        )

    # Logical: appliance ↔ network (management network).
    for aid in inc_appliances:
        a = appliances_by_id[aid]
        if a.management_network_id is None:
            continue
        src = _nid("appliance", a.id)
        tgt = _nid("network", a.management_network_id)
        _add_edge(
            TopoEdge(
                id=f"member:{src}-{tgt}",
                source=src, target=tgt,
                layer="logical", kind="membership",
                data={"network_id": str(a.management_network_id)},
            )
        )

    # Physical: one cable per appliance_link.
    for ln in inc_links:
        src_port = ports_by_id[ln.port_id]
        src = _nid("appliance", src_port.appliance_id)
        data: dict = {
            "source_port_id": str(ln.port_id),
            "source_bond_id": (
                str(src_port.bond_id) if src_port.bond_id else None
            ),
            "source_bond_name": _bond_name(src_port.bond_id),
        }
        if ln.peer_port_id is not None:
            peer_port = ports_by_id[ln.peer_port_id]
            tgt = _nid("appliance", peer_port.appliance_id)
            data["target_port_id"] = str(ln.peer_port_id)
            data["target_bond_id"] = (
                str(peer_port.bond_id) if peer_port.bond_id else None
            )
            data["target_bond_name"] = _bond_name(peer_port.bond_id)
        else:
            peer_iface = ifaces_by_id[ln.peer_interface_id]
            tgt = _nid("host", peer_iface.host_id)
            data["target_interface_id"] = str(ln.peer_interface_id)
            data["target_bond_id"] = (
                str(peer_iface.bond_id) if peer_iface.bond_id else None
            )
            data["target_bond_name"] = _bond_name(peer_iface.bond_id)
        _add_edge(
            TopoEdge(
                id=f"cable:{ln.id}",
                source=src, target=tgt,
                layer="physical", kind="cable",
                data=data,
            )
        )

    # Physical: one cable per host_link (host interface ↔ host interface).
    # Both endpoints are interfaces, so the cable carries source_interface_id
    # AND target_interface_id (appliance cables only set source_port_id).
    for hl in inc_host_links:
        iface_a = ifaces_by_id[hl.interface_a_id]
        iface_b = ifaces_by_id[hl.interface_b_id]
        src = _nid("host", iface_a.host_id)
        tgt = _nid("host", iface_b.host_id)
        _add_edge(
            TopoEdge(
                id=f"hcable:{hl.id}",
                source=src, target=tgt,
                layer="physical", kind="cable",
                data={
                    "source_interface_id": str(hl.interface_a_id),
                    "target_interface_id": str(hl.interface_b_id),
                    "source_bond_id": (
                        str(iface_a.bond_id) if iface_a.bond_id else None
                    ),
                    "source_bond_name": _bond_name(iface_a.bond_id),
                    "target_bond_id": (
                        str(iface_b.bond_id) if iface_b.bond_id else None
                    ),
                    "target_bond_name": _bond_name(iface_b.bond_id),
                },
            )
        )

    # Interface→bridge attachments (#75): a logical edge from the VM host to the
    # bridge's (parent) host, carrying both interface ids so the frontend can
    # anchor it to the right interface rows / host copies.
    for ib in inc_interface_bridges:
        vm_iface = ifaces_by_id[ib.vm_interface_id]
        bridge_iface = ifaces_by_id[ib.bridge_interface_id]
        _add_edge(
            TopoEdge(
                id=f"bridge:{ib.id}",
                source=_nid("host", vm_iface.host_id),
                target=_nid("host", bridge_iface.host_id),
                layer="logical", kind="bridge",
                data={
                    "source_interface_id": str(ib.vm_interface_id),
                    "target_interface_id": str(ib.bridge_interface_id),
                },
            )
        )

    # Site containment: network → site, appliance → site.
    for nid_ in inc_networks:
        n = networks_by_id[nid_]
        src = _nid("network", n.id)
        tgt = _nid("site", n.site_id)
        _add_edge(
            TopoEdge(
                id=f"contain:{src}-{tgt}",
                source=src, target=tgt,
                layer="site", kind="containment", data={},
            )
        )
    for aid in inc_appliances:
        a = appliances_by_id[aid]
        src = _nid("appliance", a.id)
        tgt = _nid("site", a.site_id)
        _add_edge(
            TopoEdge(
                id=f"contain:{src}-{tgt}",
                source=src, target=tgt,
                layer="site", kind="containment", data={},
            )
        )

    # Site-to-site VPNs.
    for vp in vpns:
        if vp.id not in inc_vpns:
            continue
        src = _nid("site", vp.site_a_id)
        tgt = _nid("site", vp.site_b_id)
        _add_edge(
            TopoEdge(
                id=f"vpn:{vp.id}",
                source=src, target=tgt,
                layer="site", kind="vpn",
                data={"ip_a": vp.ip_a, "ip_b": vp.ip_b},
            )
        )

    meta = TopoMeta(
        scope=scope,
        site_id=str(site_id) if site_id is not None else None,
        network_id=str(network_id) if network_id is not None else None,
    )
    return TopoResponse(
        meta=meta, nodes=list(nodes.values()), edges=list(edges.values())
    )

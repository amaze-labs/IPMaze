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

from ipaddress import ip_network
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlmodel import Session

from api_errors import api_error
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
    OVERLAY_TOPOLOGY_HUB_SPOKE,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
    SiteVpn,
    Vip,
)
from routers._appliance_addresses import load_appliance_addresses
from routers._iface_label import interface_label
from routers._in_line import load_paths, read_path
from routers._link_speed import link_speed
from routers._port_name import unnumbered_indexes
from routers._topology_rows import load_rows
from routers._host_site import derive_host_sites, public_address_sites, settle_host_sites
from routers._mesh import site_excluded_network_ids
from routers._overlay_state import (
    active_router_member_id,
    ordered_route_set,
    route_set_redundant,
    route_set_state,
)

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
    type: str  # "site" | "network" | "appliance" | "host" | "vip" | "overlay"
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
    kind: str  # "cable" | "wireless" | "membership" | "containment" | "vpn"
               # | "overlay-member" | "overlay-route" | "overlay"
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
    """The workspace as a graph: `nodes` (site, network, appliance, host, vip,
    overlay — ids are `<type>:<uuid>`) and `edges` (cable, membership,
    containment, vpn). Filter by `site_id` OR `network_id`, not both (422)."""
    if site_id is not None and network_id is not None:
        raise api_error("topology_scope_exclusive")

    # ---- batched, scope-filtered reads (no N+1): everything, or with a
    # filter what its graph can touch (#754) ----
    rows = load_rows(session, ctx, site_id, network_id)
    sites = rows.listed("sites")
    networks = rows.listed("networks")
    appliances = rows.listed("appliances")
    appliance_addresses = load_appliance_addresses(session, [a.id for a in appliances])
    hosts = rows.listed("hosts")
    vips = rows.listed("vips")
    interfaces = rows.listed("interfaces")
    ports = rows.listed("ports")
    links = rows.listed("links")
    host_links = rows.listed("host_links")
    interface_bridges = rows.listed("interface_bridges")
    vpns = rows.listed("vpns")
    bonds = rows.listed("bonds")
    overlays = rows.listed("overlays")
    overlay_members = rows.listed("overlay_members")
    overlay_routes = rows.listed("overlay_routes")

    # Networks that ARE an overlay's address range. They are a virtual
    # address space, not a location, so they must not vote on where a
    # host is (see _host_site below).
    overlay_network_ids = site_excluded_network_ids(networks, overlays)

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

    # Where the interfaces with no network stand (#610).
    address_sites = public_address_sites(session, interfaces)

    # ---- decide which entities are in focus for the requested scope ----
    # Being in a filtered graph says the link that brought it there: only for
    # who reads it, as in the node's data.
    reads = ctx.limits.has if ctx.limits is not None else lambda _: True
    if site_id is not None or network_id is not None:
        overlay_members = overlay_members if reads("overlays.members") else []
        overlay_routes = overlay_routes if reads("overlays.routes") else []
        vpns = vpns if reads("overlays.site_vpns") else []

    focus_overlay_ids: set[UUID] = set()
    if site_id is not None:
        scope = "site"
        focus_site = sites_by_id[site_id]

        inc_sites = {focus_site.id}
        inc_networks = {n.id for n in networks if n.site_id == focus_site.id}
        inc_appliances = {
            a.id for a in appliances if a.site_id == focus_site.id
        }
        inc_interfaces = {
            i.id for i in interfaces
            if i.network_id in inc_networks or focus_site.id in address_sites.get(i.id, ())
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

        # Same reasoning for overlays: a site edge needs BOTH endpoint
        # sites present as nodes, so pull in the peers of every overlay
        # that touches the focused site.
        focus_overlay_ids = {
            m.overlay_id for m in overlay_members
            if m.host_id in inc_hosts or m.appliance_id in inc_appliances
        } | {
            r.overlay_id for r in overlay_routes if r.site_id == focus_site.id
        }
        for r in overlay_routes:
            if r.overlay_id in focus_overlay_ids and r.site_id in sites_by_id:
                inc_sites.add(r.site_id)
        appliance_site = {a.id: a.site_id for a in appliances}
        for m in overlay_members:
            if m.overlay_id in focus_overlay_ids and m.appliance_id in appliance_site:
                inc_appliances.add(m.appliance_id)
                inc_sites.add(appliance_site[m.appliance_id])
            if m.overlay_id in focus_overlay_ids and m.host_id is not None:
                if m.host_id not in hosts_by_id:
                    continue
                inc_hosts.add(m.host_id)
                for i in interfaces:
                    if i.host_id != m.host_id:
                        continue
                    if i.network_id is None:
                        if i.id in address_sites:
                            inc_interfaces.add(i.id)
                            inc_sites |= address_sites[i.id] & sites_by_id.keys()
                        continue
                    net = networks_by_id.get(i.network_id)
                    if net is None:
                        continue
                    inc_interfaces.add(i.id)
                    inc_networks.add(i.network_id)
                    if net.site_id is not None:
                        inc_sites.add(net.site_id)

    elif network_id is not None:
        scope = "network"
        focus_net = networks_by_id[network_id]

        inc_networks = {focus_net.id}
        inc_sites = (
            {focus_net.site_id} if focus_net.site_id in sites_by_id and reads("networks.site_id") else set()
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
        # Appliances with an address on this network OR cabled to one of its
        # interfaces.
        inc_appliances = {
            a.id
            for a in appliances
            if a.management_network_id == focus_net.id
            or any(x.network_id == focus_net.id for x in appliance_addresses.get(a.id, ()))
        }
        for ln in links:
            if (
                ln.peer_interface_id in inc_interfaces
                and ln.port_id in ports_by_id
            ):
                inc_appliances.add(ports_by_id[ln.port_id].appliance_id)
        # At a cloud site (#717): the virtual network it is in and its way out.
        linked = {focus_net.way_out_id} if reads("networks.way_out_id") else set()
        if reads("networks.cloud_network_id"):
            linked.add(focus_net.cloud_network_id)
        known = {a.id for a in appliances}
        inc_appliances |= {i for i in linked if i in known}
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
    port_rank = unnumbered_indexes(ports, {a.id: a.kind for a in appliances})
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

    # What the cables pass through (#749), from `source` to `target`.
    paths = {
        **load_paths(session, ApplianceLink, [ln.id for ln in inc_links]),
        **load_paths(session, HostLink, [hl.id for hl in inc_host_links]),
    }

    def _path(cable_id: UUID) -> list[dict]:
        return [step.model_dump(mode="json") for step in read_path(paths.get(cable_id, []))]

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

    _sites_by_host = settle_host_sites(
        session,
        derive_host_sites(
            (i for lst in ifaces_by_host.values() for i in lst),
            networks_by_id,
            overlay_network_ids,
            address_sites,
        ),
        inc_hosts,
    )

    def _host_site(host_id: UUID) -> Optional[str]:
        """The host's Site (see routers/_host_site.py for the rule)."""
        sid = _sites_by_host.get(host_id)
        return str(sid) if sid is not None else None

    # An overlay is in focus when any of its members or routes is. In the
    # unfocused ("all") mode every in-scope overlay is included.
    if site_id is not None or network_id is not None:
        inc_overlays = {
            m.overlay_id for m in overlay_members if m.host_id in inc_hosts
        } | focus_overlay_ids | {
            r.overlay_id for r in overlay_routes
            if r.site_id in inc_sites or r.network_id in inc_networks
        }
    else:
        inc_overlays = {o.id for o in overlays}

    # The rows were not read in one go: one that another names may have been
    # deleted in between. Taken out in place: the nodes follow these sets' order.
    inc_sites -= inc_sites - sites_by_id.keys()
    inc_appliances -= inc_appliances - {a.id for a in appliances}
    inc_overlays -= inc_overlays - {o.id for o in overlays}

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
            site_id=str(n.site_id) if n.site_id is not None else None,
            data={
                "subnet": n.subnet,
                "vlan": n.vlan,
                "overlay": n.id in overlay_network_ids,
                # At a cloud site (#717): the virtual network it is in, and
                # what it goes out through.
                "cloud_network_id": str(n.cloud_network_id) if n.cloud_network_id else None,
                "way_out_id": str(n.way_out_id) if n.way_out_id else None,
                "no_way_out": n.no_way_out,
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
                "ranges": a.ranges,
                "cloud_network_id": str(a.cloud_network_id) if a.cloud_network_id else None,
                "addresses": [
                    {"network_id": str(x.network_id), "ip": x.ip, "port_id": str(x.port_id) if x.port_id else None}
                    for x in appliance_addresses.get(a.id, ())
                ],
                "ports": [
                    {
                        "id": str(p.id),
                        "number": p.number,
                        "printed_number": p.printed_number,
                        "number_prefix": p.number_prefix,
                        "unnumbered_index": port_rank.get(p.id),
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
                        "name": interface_label(i, networks_by_id.get(i.network_id)),
                        "ip": i.ip,
                        "network_id": str(i.network_id) if i.network_id else None,
                        "speed": i.speed,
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

    overlays_by_id = {o.id: o for o in overlays}
    members_by_id = {m.id: m for m in overlay_members}
    inc_members = [m for m in overlay_members if m.overlay_id in inc_overlays]
    inc_routes = [r for r in overlay_routes if r.overlay_id in inc_overlays]

    member_counts: dict[UUID, int] = {}
    for m in inc_members:
        member_counts[m.overlay_id] = member_counts.get(m.overlay_id, 0) + 1
    route_counts: dict[UUID, int] = {}
    for r in inc_routes:
        route_counts[r.overlay_id] = route_counts.get(r.overlay_id, 0) + 1

    for oid in inc_overlays:
        o = overlays_by_id[oid]
        nid = _nid("overlay", o.id)
        nodes[nid] = TopoNode(
            id=nid,
            type="overlay",
            label=o.name,
            # An overlay spans sites by definition; it is at none of them.
            site_id=None,
            data={
                "name": o.name,
                "provider": o.provider,
                "topology": o.topology,
                "subnet": o.subnet,
                "member_count": member_counts.get(o.id, 0),
                "route_count": route_counts.get(o.id, 0),
            },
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

    # Logical: appliance ↔ every network it has an address on (or is managed
    # on), one edge each.
    for aid in inc_appliances:
        a = appliances_by_id[aid]
        on = {a.management_network_id, *(x.network_id for x in appliance_addresses.get(a.id, ()))}
        src = _nid("appliance", a.id)
        for on_id in sorted(on - {None}):
            tgt = _nid("network", on_id)
            _add_edge(
                TopoEdge(
                    id=f"member:{src}-{tgt}",
                    source=src, target=tgt,
                    layer="logical", kind="membership",
                    data={"network_id": str(on_id)},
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
        # The speed to expect (#726), null while an end's is not recorded.
        far = ports_by_id[ln.peer_port_id] if ln.peer_port_id is not None else ifaces_by_id[ln.peer_interface_id]
        data["link_speed"] = link_speed(src_port.speed, far.speed)
        data["path"] = _path(ln.id)
        _add_edge(
            TopoEdge(
                id=f"cable:{ln.id}",
                source=src, target=tgt,
                layer="physical", kind="cable",
                data=data,
            )
        )

    # Physical, with no cable: an access point's uplink over the air (#580).
    for aid in inc_appliances:
        up = appliances_by_id[aid].wireless_uplink_id
        if up is not None:
            _add_edge(
                TopoEdge(
                    id=f"wireless:{aid}",
                    source=_nid("appliance", aid), target=_nid("appliance", up),
                    layer="physical", kind="wireless",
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
                    "link_speed": link_speed(iface_a.speed, iface_b.speed),
                    "path": _path(hl.id),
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
        if n.site_id is None:
            continue  # a mesh network sits at no site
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

    # ---- overlay membership ----
    # A member's address: from its interface on the overlay's own network
    # when the overlay has one, else from the member row. Exactly one of
    # the two is ever populated (the router refuses the overlap), so this
    # is a lookup, not a precedence rule with a tie to break.
    def _member_address(m: OverlayMember) -> Optional[str]:
        if m.overlay_ip is not None:
            return m.overlay_ip
        o = overlays_by_id.get(m.overlay_id)
        if o is None or o.network_id is None or m.host_id is None:
            return None
        for i in ifaces_by_host.get(m.host_id, []):
            if i.network_id == o.network_id and i.ip:
                return i.ip
        return None

    for m in inc_members:
        onid = _nid("overlay", m.overlay_id)
        # A member with no host has no node of its own — it rides on the
        # edge, so a phone shows in the overlay's member list without
        # becoming a phantom host in the graph.
        # An appliance member (#401) hangs off its appliance node the same way.
        src = onid
        if m.host_id is not None and _nid("host", m.host_id) in nodes:
            src = _nid("host", m.host_id)
        elif m.appliance_id is not None and _nid("appliance", m.appliance_id) in nodes:
            src = _nid("appliance", m.appliance_id)
        _add_edge(
            TopoEdge(
                id=f"overlay-member:{m.id}",
                source=src,
                target=onid,
                layer="logical",
                kind="overlay-member",
                data={
                    "member_id": str(m.id),
                    "appliance_id": str(m.appliance_id) if m.appliance_id else None,
                    "name": m.name,
                    "kind": m.kind,
                    "overlay_ip": _member_address(m),
                    "is_router": m.is_router,
                    "connected": m.connected,
                    "last_seen": m.last_seen.isoformat() if m.last_seen else None,
                    "client_version": m.client_version,
                },
            )
        )

    # ---- overlay routes ----
    # Rows are grouped by (overlay, subnet, site): several members
    # advertising the same subnet at the same site is redundancy, and the
    # group is what the operator thinks of as "the route". Nothing about
    # the group is stored — a failover only moves a member's `connected`
    # flag, and every answer below follows from that.
    route_sets: dict[tuple, list] = {}
    for r in inc_routes:
        route_sets.setdefault((r.overlay_id, r.subnet, r.site_id), []).append(r)

    def _set_payload(rows: list) -> dict:
        ordered = ordered_route_set(rows)
        active = active_router_member_id(rows, members_by_id)

        def _host_of(r):
            m = members_by_id.get(r.router_member_id)
            return str(m.host_id) if m is not None and m.host_id else None

        def _appliance_of(r):
            m = members_by_id.get(r.router_member_id)
            return str(m.appliance_id) if m is not None and m.appliance_id else None

        return {
            "redundant": route_set_redundant(rows),
            "state": route_set_state(rows, members_by_id),
            "active_router_member_id": str(active) if active else None,
            "routers": [
                {
                    "member_id": str(r.router_member_id),
                    "host_id": _host_of(r),
                    "appliance_id": _appliance_of(r),
                    "metric": r.metric,
                    "masquerade": r.masquerade,
                    "enabled": r.enabled,
                    "connected": bool(
                        members_by_id.get(r.router_member_id)
                        and members_by_id[r.router_member_id].connected
                    ),
                }
                for r in ordered
            ],
        }

    for (oid, subnet, rsite_id), rows in route_sets.items():
        onid = _nid("overlay", oid)
        payload = _set_payload(rows)
        advertised = ip_network(subnet, strict=False)

        # An exactly-matched Network when one of the rows names it, plus
        # every in-scope Network at this Site that falls INSIDE the
        # advertised range. Containment is recomputed here rather than
        # stored, so a /24 added tomorrow appears under its /16 with no
        # resync.
        exact_ids = {r.network_id for r in rows if r.network_id is not None}
        targets: dict[UUID, bool] = {nid_: True for nid_ in exact_ids}
        for nid_ in inc_networks:
            net = networks_by_id[nid_]
            if net.site_id is None or net.site_id != rsite_id or nid_ in targets:
                continue
            if ip_network(net.subnet, strict=False).subnet_of(advertised):
                targets[nid_] = False

        for target_id, is_exact in targets.items():
            _add_edge(
                TopoEdge(
                    id=f"overlay-route:{oid}:{subnet}:{rsite_id}:{target_id}",
                    source=onid,
                    target=_nid("network", target_id),
                    layer="logical",
                    kind="overlay-route",
                    data={
                        "subnet": subnet,
                        "site_id": str(rsite_id),
                        "exact": is_exact,
                        **payload,
                    },
                )
            )

    # ---- overlay site-to-site flow ----
    # The deliverable: which sites an overlay actually joins. Derived, so
    # it can never disagree with the members and routes it comes from. A
    # member with neither a host nor an appliance contributes no site — a
    # roaming laptop is not a location.
    for oid in inc_overlays:
        o = overlays_by_id[oid]

        member_sites: dict[str, bool] = {}   # site id -> holds a router
        for m in inc_members:
            if m.overlay_id != oid:
                continue
            if m.host_id is not None:
                msite = _host_site(m.host_id)
            elif m.appliance_id is not None and m.appliance_id in appliances_by_id:
                # An appliance member (#401) stands at its appliance's Site.
                msite = str(appliances_by_id[m.appliance_id].site_id)
            else:
                continue
            if msite is None:
                continue
            member_sites[msite] = member_sites.get(msite, False) or m.is_router

        # A route places a subnet at a site even when the advertising
        # member's own host has no resolvable site.
        subnets_by_site: dict[str, list] = {}
        for (roid, subnet, rsite_id), rows in route_sets.items():
            if roid != oid:
                continue
            rsite = str(rsite_id)
            member_sites.setdefault(rsite, False)
            subnets_by_site.setdefault(rsite, []).append(
                {
                    "subnet": subnet,
                    "redundant": route_set_redundant(rows),
                    "state": route_set_state(rows, members_by_id),
                    "router_count": len(rows),
                }
            )

        participating = sorted(member_sites)
        if o.topology == OVERLAY_TOPOLOGY_HUB_SPOKE:
            hubs = [x for x in participating if member_sites[x]]
            spokes = [x for x in participating if not member_sites[x]]
            pairs = [(h, sp) for h in hubs for sp in spokes] + [
                (hubs[i], hubs[j])
                for i in range(len(hubs))
                for j in range(i + 1, len(hubs))
            ]
        else:
            pairs = [
                (participating[i], participating[j])
                for i in range(len(participating))
                for j in range(i + 1, len(participating))
            ]

        for a_site, b_site in pairs:
            _add_edge(
                TopoEdge(
                    id=f"overlay:{oid}:{a_site}:{b_site}",
                    source=_nid("site", a_site),
                    target=_nid("site", b_site),
                    layer="site",
                    kind="overlay",
                    data={
                        "overlay_id": str(oid),
                        "overlay_name": o.name,
                        "provider": o.provider,
                        "topology": o.topology,
                        "subnets_at_source": subnets_by_site.get(a_site, []),
                        "subnets_at_target": subnets_by_site.get(b_site, []),
                    },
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

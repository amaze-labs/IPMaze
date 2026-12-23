"""GET /api/sites/overview — one aggregated row per site for the sites cards
and the answer-first site detail.

Nothing here is a new rule: network numbers come from `network_allocation()`
exactly as `/api/networks/usage` computes them, a host's site from
`derive_host_sites()`, an overlay route set's state from `_overlay_state`.
Built from a FIXED number of bulk queries whatever the site count — never
one query per row.

Every key of every object is always present (`null` / `[]` / `0` when not
applicable): the frontend schema is nullable-not-optional. Never serialize
with `exclude_none`. Provider-agnostic: nothing branches on
`Overlay.provider`, it is only echoed.

Mounted in main.py BEFORE the sites router: `/api/sites/{site_id}` is
UUID-typed and would otherwise answer 422 for "overview".
"""

from collections import defaultdict
from ipaddress import ip_address, ip_network
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlmodel import Session, select

from api_errors import api_error
from dependencies import RequestContext, get_context, get_session
from models import (
    HOST_ROLE_ROUTER,
    AppliancePort,
    Cluster,
    Host,
    HostParent,
    Interface,
    IpReservation,
    Network,
    NetworkAppliance,
    Uplink,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
    SiteVpn,
    Vip,
)
from routers._host_site import derive_host_sites
from routers._iface_label import interface_label
from routers._port_name import load_unnumbered_indexes
from routers._mesh import (
    MeshSiteOut,
    build_mesh_sites,
    mesh_appliance_sites,
    mesh_interfaces,
    site_excluded_network_ids,
)
from routers._ip_validation import network_allocation
from routers._overlay_state import route_set_redundant, route_set_state
from routers._scope import scope_list

router = APIRouter(dependencies=[Depends(get_context)])


class SiteCluster(BaseModel):
    id: UUID
    name: str
    hosts: int
    guests: int


class SiteApplianceCounts(BaseModel):
    router: int
    switch: int
    ap: int


class SiteVpnRef(BaseModel):
    id: UUID
    # SiteVpn has no name today; the key exists so the card can label a VPN
    # the day the model grows one, without a schema change on the SPA side.
    name: Optional[str]
    peer_site_id: UUID
    local_ip: str
    peer_ip: str


class SiteOverlayRoute(BaseModel):
    overlay_id: UUID
    overlay_name: str
    provider: str
    subnet: str
    network_id: Optional[UUID]
    state: Optional[Literal["up", "degraded", "down"]]
    redundant: bool
    peer_site_ids: list[UUID]


class SiteMesh(MeshSiteOut):
    """The site's part of one mesh (#343): `mesh_sites`' row plus what the
    Links section shows of the overlay itself."""
    name: str
    provider: str
    subnet: Optional[str]
    network_id: Optional[UUID]
    external_source: Optional[str]


class SiteUplinkHost(BaseModel):
    host_id: UUID
    hostname: str


class SiteUplink(BaseModel):
    """An Internet line of the site: a WAN port of one of its routers (#361)
    or an interface of a router host standing there (#597) — the appliance
    and port fields are null on the second, the host and interface ones on
    the first. `shared_with` is derived: the other router hosts of the same
    cluster with an interface on the line's network (a CARP pair uses one
    line, recorded once). `reported` is true when the address the agent last
    reported (`Site.current_public_ip`) is this line's public address (or
    inside its subnet); false when it isn't, null when nothing can tell
    (no reported address, or no public address on the line). Never guessed."""

    appliance_id: Optional[UUID]
    appliance_name: Optional[str]
    port_id: Optional[UUID]
    port_number: Optional[int]
    port_label: Optional[str]
    port_media: Optional[str]
    # #519: the WAN port's printed number, and its rank among the unnumbered
    # ports of its media ("SFP+ 2").
    printed_number: Optional[int]
    unnumbered_index: Optional[int]
    host_id: Optional[UUID]
    hostname: Optional[str]
    interface_id: Optional[UUID]
    interface_label: Optional[str]
    shared_with: list[SiteUplinkHost]
    kind: str
    role: str
    carrier: Optional[str]
    public_address: Optional[str]
    download_mbps: Optional[float]
    upload_mbps: Optional[float]
    reported: Optional[bool]


def _reported(current: Optional[str], address: Optional[str]) -> Optional[bool]:
    if not current or not address:
        return None
    try:
        ip = ip_address(current)
        return ip in ip_network(address, strict=False)
    except ValueError:
        return None


_UPLINK_ROLE_ORDER = {"primary": 0, "balanced": 1, "failover": 2}


class SiteOverview(BaseModel):
    site_id: UUID
    networks: int
    networks_full: int
    usable: int
    # Σ NetworkAllocation.used() (#163): static allocations + DHCP clients
    # capped at each pool. The pool itself is capacity, not usage.
    allocated: int
    dhcp_pool: int
    dhcp_clients: int
    dhcp_free: int
    free: int
    hosts: int
    physical: int
    virtual: int
    clusters: list[SiteCluster]
    appliances: SiteApplianceCounts
    vpns: list[SiteVpnRef]
    # Kept for API callers; the SPA's Links section draws `meshes`.
    overlay_routes: list[SiteOverlayRoute]
    meshes: list[SiteMesh]
    # Its Internet lines (#361), primary first.
    uplinks: list[SiteUplink]


def _subnet_key(subnet: str):
    n = ip_network(subnet, strict=False)
    return (n.version, int(n.network_address), n.prefixlen)


@router.get("/api/sites/overview", response_model=list[SiteOverview], tags=["sites"])
def read_sites_overview(
    site_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Per site: networks (and how many are full), usable / allocated / free
    addresses with the DHCP pool counted apart, hosts physical and virtual,
    clusters, appliances, VPNs, overlay routes and the meshes the site is in
    (its routing peers, its exposed entries and their state; `state` null =
    not tracked). `site_id` narrows it to one."""
    sites = {s.id: s for s in session.exec(scope_list(select(Site), Site, ctx)).all()}
    if site_id is not None:
        if site_id not in sites:
            raise api_error("site_not_found")
        targets = [sites[site_id]]
    else:
        targets = sorted(sites.values(), key=lambda s: (s.name, str(s.id)))
    if not targets:
        return []

    # ---- networks: the same three bulk loads as /api/networks/usage ----
    networks = session.exec(scope_list(select(Network), Network, ctx)).all()
    networks_by_id = {n.id: n for n in networks}
    net_ids = list(networks_by_id)
    host_ips: dict[UUID, set[str]] = {i: set() for i in net_ids}
    vip_ips: dict[UUID, set[str]] = {i: set() for i in net_ids}
    appliance_ips: dict[UUID, set[str]] = {i: set() for i in net_ids}
    dhcp_clients: dict[UUID, int] = {i: 0 for i in net_ids}
    # The interface rows double as the site votes (host_id + network_id):
    # an interface with no network never votes, so loading by network loses
    # nothing `derive_host_sites` would use.
    iface_rows = []
    if net_ids:
        iface_rows = session.exec(
            select(Interface.host_id, Interface.network_id, Interface.ip, Interface.addressing).where(
                Interface.network_id.in_(net_ids)
            )
        ).all()
        for row in iface_rows:
            if row.addressing == "dhcp":
                dhcp_clients[row.network_id] += 1
            elif row.ip:
                host_ips[row.network_id].add(str(ip_address(row.ip)))
        for nid, ip in session.exec(
            select(Vip.network_id, Vip.ip).where(Vip.network_id.in_(net_ids))
        ).all():
            if ip:
                vip_ips[nid].add(str(ip_address(ip)))
        for nid, ip in session.exec(
            select(NetworkAppliance.management_network_id, NetworkAppliance.management_ip).where(
                NetworkAppliance.management_network_id.in_(net_ids),
                NetworkAppliance.management_ip.is_not(None),
            )
        ).all():
            if ip:
                appliance_ips[nid].add(str(ip_address(ip)))

    # Reservations (#246) are used space, like an owner's address.
    reserved_ips: dict[UUID, set[str]] = defaultdict(set)
    if net_ids:
        for nid, ip in session.exec(
            select(IpReservation.network_id, IpReservation.ip).where(IpReservation.network_id.in_(net_ids))
        ).all():
            reserved_ips[nid].add(str(ip_address(ip)))

    net_totals: dict[UUID, dict[str, int]] = defaultdict(
        lambda: dict(
            networks=0, networks_full=0, usable=0, allocated=0,
            dhcp_pool=0, dhcp_clients=0, dhcp_free=0, free=0,
        )
    )
    for net in networks:
        if net.site_id is None:
            continue  # a mesh range belongs to no site's totals
        used = host_ips[net.id] | vip_ips[net.id] | appliance_ips[net.id] | reserved_ips[net.id]
        alloc = network_allocation(net, used)
        t = net_totals[net.site_id]
        t["networks"] += 1
        clients = dhcp_clients[net.id]
        t["networks_full"] += 1 if alloc.is_full(clients) else 0
        t["usable"] += alloc.usable()
        t["allocated"] += alloc.used(clients)
        t["dhcp_pool"] += alloc.pool_size()
        t["dhcp_clients"] += clients
        t["dhcp_free"] += alloc.dhcp_free(clients)
        t["free"] += alloc.free()

    # ---- hosts, their derived site, clusters and placement ----
    hosts = {h.id: h for h in session.exec(scope_list(select(Host), Host, ctx)).all()}
    overlays = {o.id: o for o in session.exec(scope_list(select(Overlay), Overlay, ctx)).all()}
    overlay_network_ids = site_excluded_network_ids(networks, overlays.values())
    host_site = derive_host_sites(
        [r for r in iface_rows if r.host_id in hosts], networks_by_id, overlay_network_ids
    )
    hosts_by_site: dict[UUID, list[Host]] = defaultdict(list)
    for hid, sid in host_site.items():
        if sid is not None:
            hosts_by_site[sid].append(hosts[hid])

    clusters = {c.id: c for c in session.exec(scope_list(select(Cluster), Cluster, ctx)).all()}
    guests_by_node: dict[UUID, set[UUID]] = defaultdict(set)
    if hosts:
        for vm_id, parent_id in session.exec(
            select(HostParent.vm_host_id, HostParent.parent_host_id).where(
                HostParent.parent_host_id.in_(list(hosts))
            )
        ).all():
            if vm_id in hosts:
                guests_by_node[parent_id].add(vm_id)

    appliance_counts: dict[UUID, dict[str, int]] = defaultdict(lambda: dict(router=0, switch=0, ap=0))
    for sid, kind in session.exec(
        scope_list(select(NetworkAppliance.site_id, NetworkAppliance.kind), NetworkAppliance, ctx)
    ).all():
        if kind in appliance_counts[sid]:
            appliance_counts[sid][kind] += 1

    # ---- links to other sites ----
    vpns = session.exec(scope_list(select(SiteVpn), SiteVpn, ctx)).all()

    # Every row, disabled ones included: the state rule must see the SAME
    # set topology builds (a disabled router is a router that is not usable,
    # so it degrades the set and counts toward redundancy). A set is LISTED
    # only when at least one of its rows is enabled — an all-disabled set is
    # not advertised. The router member comes along in the same statement
    # (FK, never NULL).
    route_sets: dict[tuple[UUID, UUID, str], list[OverlayRoute]] = defaultdict(list)
    members_by_id: dict[UUID, OverlayMember] = {}
    for route, member in session.exec(
        scope_list(
            scope_list(
                select(OverlayRoute, OverlayMember).join(
                    OverlayMember, OverlayMember.id == OverlayRoute.router_member_id
                ),
                OverlayRoute,
                ctx,
            ),
            OverlayMember,
            ctx,
        )
    ).all():
        if route.overlay_id not in overlays or route.site_id not in sites:
            continue
        members_by_id[member.id] = member
        route_sets[(route.site_id, route.overlay_id, route.subnet)].append(route)
    listed_sets = {k: rows for k, rows in route_sets.items() if any(r.enabled for r in rows)}
    sites_by_overlay: dict[UUID, set[UUID]] = defaultdict(set)
    for sid, oid, _subnet in listed_sets:
        sites_by_overlay[oid].add(sid)

    # ---- meshes: `build_mesh_sites` per overlay over ONE set of loads ----
    # `host_site` above already holds every host's derived site with mesh
    # ranges kept out of the vote, which is what `mesh_router_sites` gives.
    mesh_members: dict[UUID, list[OverlayMember]] = defaultdict(list)
    for m in session.exec(scope_list(select(OverlayMember), OverlayMember, ctx)).all():
        mesh_members[m.overlay_id].append(m)
    mesh_routes: dict[UUID, list[OverlayRoute]] = defaultdict(list)
    for r in session.exec(scope_list(select(OverlayRoute), OverlayRoute, ctx)).all():
        mesh_routes[r.overlay_id].append(r)
    mesh_ifaces = mesh_interfaces(
        session,
        {o.network_id for o in overlays.values() if o.network_id is not None},
        {m.host_id for ms in mesh_members.values() for m in ms if m.host_id is not None},
    )
    mesh_appliances = mesh_appliance_sites(
        session, ctx,
        {m.appliance_id for ms in mesh_members.values() for m in ms if m.appliance_id is not None},
    )
    target_ids = {s.id for s in targets}
    meshes_by_site: dict[UUID, list[SiteMesh]] = defaultdict(list)
    for o in overlays.values():
        if not mesh_members[o.id] and not mesh_routes[o.id]:
            continue
        for row in build_mesh_sites(
            o, mesh_members[o.id], mesh_routes[o.id], host_site, sites, hosts,
            networks_by_id.get(o.network_id) if o.network_id is not None else None,
            mesh_ifaces, target_ids, mesh_appliances,
        ):
            meshes_by_site[row.site_id].append(SiteMesh(
                **row.model_dump(),
                name=o.name,
                provider=o.provider,
                subnet=o.subnet,
                network_id=o.network_id,
                external_source=o.external_source,
            ))
    for rows in meshes_by_site.values():
        rows.sort(key=lambda m: (m.name, str(m.overlay_id)))

    out: list[SiteOverview] = []
    # Internet lines (#361): every uplink of a router's WAN port, by site.
    uplinks_by_site: dict[UUID, list[SiteUplink]] = defaultdict(list)
    uplink_rows = session.exec(
        scope_list(
            select(Uplink, AppliancePort, NetworkAppliance)
            .join(AppliancePort, AppliancePort.id == Uplink.port_id)
            .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id),
            Uplink,
            ctx,
        )
    ).all()
    uplink_rank = load_unnumbered_indexes(session, {appl.id for _, _, appl in uplink_rows})
    for u, port, appl in uplink_rows:
        uplinks_by_site[appl.site_id].append(
            SiteUplink(
                appliance_id=appl.id, appliance_name=appl.name, port_id=port.id, port_number=port.number,
                port_label=port.label, port_media=port.media,
                printed_number=port.printed_number, unnumbered_index=uplink_rank.get(port.id),
                host_id=None, hostname=None, interface_id=None, interface_label=None, shared_with=[],
                kind=u.kind, role=u.role, carrier=u.carrier,
                public_address=u.public_address, download_mbps=u.download_mbps, upload_mbps=u.upload_mbps,
                reported=_reported(sites[appl.site_id].current_public_ip, u.public_address) if appl.site_id in sites else None,
            )
        )
    # The ones on a router host's interface (#597): at the site of the
    # interface's network, else (none, or a mesh range) at the host's own; a
    # host that stands nowhere has no site to list its line at.
    routers_on: dict[tuple[UUID, UUID], set[UUID]] = defaultdict(set)
    for r in iface_rows:
        h = hosts.get(r.host_id)
        if h is not None and h.role == HOST_ROLE_ROUTER and h.cluster_id is not None and r.network_id is not None:
            routers_on[(h.cluster_id, r.network_id)].add(h.id)
    for u, iface in session.exec(
        scope_list(select(Uplink, Interface).join(Interface, Interface.id == Uplink.interface_id), Uplink, ctx)
    ).all():
        h = hosts.get(iface.host_id)
        if h is None:
            continue
        net = networks_by_id.get(iface.network_id) if iface.network_id is not None else None
        sid = net.site_id if net is not None and net.id not in overlay_network_ids else None
        sid = sid or host_site.get(h.id)
        if sid is None:
            continue
        peers = routers_on.get((h.cluster_id, net.id), set()) - {h.id} if net is not None and h.cluster_id else set()
        uplinks_by_site[sid].append(
            SiteUplink(
                appliance_id=None, appliance_name=None, port_id=None, port_number=None,
                port_label=None, port_media=None, printed_number=None, unnumbered_index=None,
                host_id=h.id, hostname=h.hostname, interface_id=iface.id,
                interface_label=interface_label(iface, net),
                shared_with=sorted(
                    (SiteUplinkHost(host_id=p, hostname=hosts[p].hostname) for p in peers),
                    key=lambda p: (p.hostname, str(p.host_id)),
                ),
                kind=u.kind, role=u.role, carrier=u.carrier,
                public_address=u.public_address, download_mbps=u.download_mbps, upload_mbps=u.upload_mbps,
                reported=_reported(sites[sid].current_public_ip, u.public_address) if sid in sites else None,
            )
        )
    for lst in uplinks_by_site.values():
        lst.sort(
            key=lambda x: (
                _UPLINK_ROLE_ORDER.get(x.role, 9), x.appliance_name or x.hostname or "",
                x.port_number or 0, x.interface_label or "",
            )
        )

    for site in targets:
        sid = site.id
        t = net_totals[sid]
        here = hosts_by_site.get(sid, [])

        members_by_cluster: dict[UUID, list[UUID]] = defaultdict(list)
        for h in here:
            if h.cluster_id is not None and h.cluster_id in clusters:
                members_by_cluster[h.cluster_id].append(h.id)
        site_clusters = sorted(
            (
                SiteCluster(
                    id=cid,
                    name=clusters[cid].name,
                    hosts=len(mids),
                    guests=len(set().union(*(guests_by_node[m] for m in mids))),
                )
                for cid, mids in members_by_cluster.items()
            ),
            key=lambda c: (c.name, str(c.id)),
        )

        site_vpns: list[SiteVpnRef] = []
        for v in vpns:
            if v.site_a_id == sid:
                site_vpns.append(
                    SiteVpnRef(id=v.id, name=None, peer_site_id=v.site_b_id, local_ip=v.ip_a, peer_ip=v.ip_b)
                )
            elif v.site_b_id == sid:
                site_vpns.append(
                    SiteVpnRef(id=v.id, name=None, peer_site_id=v.site_a_id, local_ip=v.ip_b, peer_ip=v.ip_a)
                )
        site_vpns.sort(
            key=lambda r: (sites[r.peer_site_id].name if r.peer_site_id in sites else "", str(r.id))
        )

        routes: list[SiteOverlayRoute] = []
        for (rsid, oid, subnet), rows in listed_sets.items():
            if rsid != sid:
                continue
            o = overlays[oid]
            # Every row of a (site, subnet) set points at the same exact network
            # (network_id is set only on an exact CIDR match), so any row will do.
            exact = next((r.network_id for r in rows if r.network_id is not None), None)
            routes.append(
                SiteOverlayRoute(
                    overlay_id=oid,
                    overlay_name=o.name,
                    provider=o.provider,
                    subnet=subnet,
                    network_id=exact,
                    state=route_set_state(rows, members_by_id),
                    redundant=route_set_redundant(rows),
                    peer_site_ids=sorted(sites_by_overlay[oid] - {sid}, key=str),
                )
            )
        routes.sort(key=lambda r: (r.overlay_name, str(r.overlay_id), _subnet_key(r.subnet)))

        out.append(
            SiteOverview(
                site_id=sid,
                networks=t["networks"],
                networks_full=t["networks_full"],
                usable=t["usable"],
                allocated=t["allocated"],
                dhcp_pool=t["dhcp_pool"],
                dhcp_clients=t["dhcp_clients"],
                dhcp_free=t["dhcp_free"],
                free=t["free"],
                hosts=len(here),
                physical=sum(1 for h in here if h.kind == "physical"),
                virtual=sum(1 for h in here if h.kind == "virtual"),
                clusters=site_clusters,
                appliances=SiteApplianceCounts(**appliance_counts[sid]),
                vpns=site_vpns,
                overlay_routes=routes,
                meshes=meshes_by_site.get(sid, []),
                uplinks=uplinks_by_site.get(sid, []),
            )
        )
    return out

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
from ipaddress import ip_network
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import or_
from sqlmodel import Session, select

from api_errors import api_error
from db_types import ids_in
from dependencies import RequestContext, get_context, get_session
from models import (
    AppliancePort,
    Cluster,
    Host,
    HostParent,
    Interface,
    Network,
    NetworkAppliance,
    Uplink,
    Overlay,
    OverlayMember,
    OverlayRoute,
    PathStep,
    Site,
    SiteVpn,
)
from routers._around import ById
from routers._cloud import CloudSubnet, cloud_subnets
from routers._host_site import derive_host_sites, hosts_maybe_at, public_address_sites, router_line_site, settle_host_sites
from routers._iface_label import interface_label
from routers._in_line import load_paths, read_path
from routers._port_name import load_unnumbered_indexes
from routers._mesh import (
    MeshSiteOut,
    build_mesh_sites,
    mesh_appliance_sites,
    mesh_interfaces,
    site_excluded_network_ids,
)
from routers._ip_validation import load_addresses_in_use, network_allocation
from routers._overlay_state import route_set_redundant, route_set_state
from routers._public_address_rows import Around, DetectedAddress, PublicAddressLists, PublicAddressRow
from routers._public_addresses import UPLINK_ROLE_ORDER, contains
from routers._router_pair import load_router_pairs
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


class SiteUplinkRouter(BaseModel):
    appliance_id: UUID
    name: str


class SiteUplink(BaseModel):
    """An Internet line of the site: a WAN port of one of its routers (#361)
    or an interface of a host standing there (#597) — the appliance and port
    fields are null on the second, the host and interface ones on the first.
    `shared_with`: the other routers recorded on the same VIP as the line's
    (`routers/_router_pair.py`: a CARP pair uses one line, recorded once); always empty for a host's line. `reported` is true when the address the agent last
    reported (`Site.current_public_ip`) is one of this line's public addresses
    (or inside one of its subnets); false when it isn't, null when nothing can
    tell (no reported address, or no public address on the line). Never
    guessed."""

    id: UUID
    appliance_id: Optional[UUID]
    appliance_name: Optional[str]
    port_id: Optional[UUID]
    port_number: Optional[int]
    port_label: Optional[str]
    port_media: Optional[str]
    # #519: the WAN port's printed number, and its rank among the unnumbered
    # ports of its media ("SFP+ 2").
    printed_number: Optional[int]
    number_prefix: Optional[str]
    unnumbered_index: Optional[int]
    host_id: Optional[UUID]
    hostname: Optional[str]
    interface_id: Optional[UUID]
    interface_label: Optional[str]
    shared_with: list[SiteUplinkRouter]
    kind: str
    role: str
    carrier: Optional[str]
    public_addresses: list[str]
    # Deprecated (#610): the first of `public_addresses`.
    public_address: Optional[str]
    # What it passes through (#749), from our end towards the provider.
    path: list[PathStep]
    download_mbps: Optional[float]
    upload_mbps: Optional[float]
    reported: Optional[bool]


def _reported(current: Optional[str], addresses: list[str]) -> Optional[bool]:
    if not current or not addresses:
        return None
    return any(address == current or contains(address, current) for address in addresses)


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
    # What comes in at the site (#610): the address that stands for it, how
    # many others there are, all of them, and what the agent last reported.
    main_public_address: Optional[str]
    more_public_addresses: int
    public_addresses: list[PublicAddressRow]
    detected: Optional[DetectedAddress]
    # A cloud site's networks (#717), each with its virtual network and its
    # way out; empty at any other site, where neither exists.
    subnets: list[CloudSubnet]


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
    not tracked). A cloud site also lists its `subnets`, each with the virtual
    network it is in and what it goes out through. `site_id` narrows it to one."""
    # Without a filter everything in scope is read; with one, what is around
    # the site (#754), and the same code works on it.
    whole = site_id is None
    sites = ById(session, ctx, Site, whole=whole)
    if site_id is not None:
        sites.need([site_id])
        if site_id not in sites:
            raise api_error("site_not_found")
        targets = [sites[site_id]]
    else:
        targets = sorted(sites.values(), key=lambda s: (s.name, str(s.id)))
    if not targets:
        return []

    target_ids = {s.id for s in targets}

    networks = ById(session, ctx, Network, whole=whole)
    hosts = ById(session, ctx, Host, whole=whole)
    appliances = ById(session, ctx, NetworkAppliance, whole=whole)
    overlays = ById(session, ctx, Overlay, whole=whole)
    members = ById(session, ctx, OverlayMember, whole=whole)
    overlay_routes = ById(session, ctx, OverlayRoute, whole=whole)
    if not whole:
        networks.find(Network.site_id == site_id)
        appliances.find(NetworkAppliance.site_id == site_id)
        appliances.need(i for n in networks.values() for i in (n.cloud_network_id, n.way_out_id))
        # Who may be here, in every way a host's Site is derived: decided
        # below, on all their votes.
        maybe_here = hosts_maybe_at(session, [site_id])
        # The overlays the site has a part in, whole: what it peers with and
        # their state are read off all their members and routes.
        overlay_routes.find(OverlayRoute.site_id == site_id)
        members.find(OverlayMember.is_router, or_(
            ids_in(session, OverlayMember.host_id, maybe_here), ids_in(session, OverlayMember.appliance_id, appliances),
        ))
        overlays.need(x.overlay_id for x in [*overlay_routes.values(), *members.values()])
        members.find(ids_in(session, OverlayMember.overlay_id, overlays))
        overlay_routes.find(ids_in(session, OverlayRoute.overlay_id, overlays))
        routing = {x.router_member_id for x in overlay_routes.values()}
        members.need(routing)
        hosts.need(maybe_here)
        hosts.need(x.host_id for x in members.values() if x.is_router or x.id in routing)

    # The site votes. One with no network votes too, through its public
    # addresses (#610).
    votes = scope_list(select(Interface.id, Interface.host_id, Interface.network_id), Interface, ctx)
    iface_rows = session.exec(votes if whole else votes.where(ids_in(session, Interface.host_id, hosts))).all()
    networks.need(i.network_id for i in iface_rows)
    if not whole:
        overlays.find(ids_in(session, Overlay.network_id, networks))  # their networks don't vote

    # ---- networks: the same used addresses as /api/networks/usage ----
    counted = [n for n in networks.values() if n.site_id in target_ids]  # a mesh range belongs to no site's totals
    addresses = PublicAddressLists(session, ctx, None if whole else Around(site_ids=target_ids))
    in_use = load_addresses_in_use(session, counted, addresses.recorded)

    net_totals: dict[UUID, dict[str, int]] = defaultdict(
        lambda: dict(
            networks=0, networks_full=0, usable=0, allocated=0,
            dhcp_pool=0, dhcp_clients=0, dhcp_free=0, free=0,
        )
    )
    for net in counted:
        alloc = network_allocation(net, in_use[net.id].ips)
        t = net_totals[net.site_id]
        t["networks"] += 1
        clients = in_use[net.id].dhcp_clients
        t["networks_full"] += 1 if alloc.is_full(clients) else 0
        t["usable"] += alloc.usable()
        t["allocated"] += alloc.used(clients)
        t["dhcp_pool"] += alloc.pool_size()
        t["dhcp_clients"] += clients
        t["dhcp_free"] += alloc.dhcp_free(clients)
        t["free"] += alloc.free()

    # ---- hosts, their derived site, clusters and placement ----
    overlay_network_ids = site_excluded_network_ids(networks.values(), overlays.values())
    host_site = settle_host_sites(
        session,
        derive_host_sites(
            [r for r in iface_rows if r.host_id in hosts], networks, overlay_network_ids,
            public_address_sites(session, iface_rows),
        ),
        hosts,
    )
    hosts_by_site: dict[UUID, list[Host]] = defaultdict(list)
    for hid, sid in host_site.items():
        if sid is not None:
            hosts_by_site[sid].append(hosts[hid])

    nodes = hosts.keys() if whole else {h.id for h in hosts_by_site[site_id]}
    clusters = ById(session, ctx, Cluster, whole=whole)
    clusters.need(hosts[i].cluster_id for i in nodes)
    guests_by_node: dict[UUID, set[UUID]] = defaultdict(set)
    if nodes:
        placed = session.exec(
            select(HostParent.vm_host_id, HostParent.parent_host_id).where(ids_in(session, HostParent.parent_host_id, nodes))
        ).all()
        hosts.need(vm_id for vm_id, _ in placed)
        for vm_id, parent_id in placed:
            if vm_id in hosts:
                guests_by_node[parent_id].add(vm_id)

    appliance_counts: dict[UUID, dict[str, int]] = defaultdict(lambda: dict(router=0, switch=0, ap=0))
    for a in appliances.values():
        if a.kind in appliance_counts[a.site_id]:  # a cloud component is no box to count
            appliance_counts[a.site_id][a.kind] += 1
    subnets_by_site: dict[UUID, list[CloudSubnet]] = defaultdict(list)
    for nid, subnet in cloud_subnets(networks.values(), appliances).items():
        site = sites.get(networks[nid].site_id)  # gone between two reads: not listed
        if site is not None and site.cloud:
            subnets_by_site[site.id].append(subnet)

    # ---- links to other sites ----
    tunnels = scope_list(select(SiteVpn), SiteVpn, ctx)
    vpns = session.exec(
        tunnels if whole else tunnels.where(or_(SiteVpn.site_a_id == site_id, SiteVpn.site_b_id == site_id))
    ).all()
    mesh_members: dict[UUID, list[OverlayMember]] = defaultdict(list)
    for m in members.values():
        mesh_members[m.overlay_id].append(m)
    mesh_routes: dict[UUID, list[OverlayRoute]] = defaultdict(list)
    for r in overlay_routes.values():
        mesh_routes[r.overlay_id].append(r)
    mesh_appliances = mesh_appliance_sites(
        session, ctx, {m.appliance_id for m in members.values() if m.appliance_id is not None},
    )
    # The sites at the other ends, by name.
    sites.need(i for v in vpns for i in (v.site_a_id, v.site_b_id))
    sites.need([
        *(r.site_id for r in overlay_routes.values()), *(a.site_id for a in mesh_appliances.values()),
        *(host_site.get(m.host_id) for m in members.values() if m.is_router),
    ])

    # Every row, disabled ones included: the state rule must see the SAME
    # set topology builds (a disabled router is a router that is not usable,
    # so it degrades the set and counts toward redundancy). A set is LISTED
    # only when at least one of its rows is enabled — an all-disabled set is
    # not advertised.
    route_sets: dict[tuple[UUID, UUID, str], list[OverlayRoute]] = defaultdict(list)
    for route in overlay_routes.values():
        if route.router_member_id in members and route.overlay_id in overlays and route.site_id in sites:
            route_sets[(route.site_id, route.overlay_id, route.subnet)].append(route)
    listed_sets = {k: rows for k, rows in route_sets.items() if any(r.enabled for r in rows)}
    sites_by_overlay: dict[UUID, set[UUID]] = defaultdict(set)
    for sid, oid, _subnet in listed_sets:
        sites_by_overlay[oid].add(sid)

    # ---- meshes: `build_mesh_sites` per overlay over ONE set of loads ----
    # `host_site` above already holds every host's derived site with mesh
    # ranges kept out of the vote, which is what `mesh_router_sites` gives.
    mesh_ifaces = mesh_interfaces(
        session,
        {o.network_id for o in overlays.values() if o.network_id is not None},
        {m.host_id for ms in mesh_members.values() for m in ms if m.host_id is not None},
    )
    meshes_by_site: dict[UUID, list[SiteMesh]] = defaultdict(list)
    for o in overlays.values():
        if not mesh_members[o.id] and not mesh_routes[o.id]:
            continue
        for row in build_mesh_sites(
            o, mesh_members[o.id], mesh_routes[o.id], host_site, sites, hosts,
            networks.get(o.network_id),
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
    lines = scope_list(
        select(Uplink, AppliancePort, NetworkAppliance)
        .join(AppliancePort, AppliancePort.id == Uplink.port_id)
        .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id),
        Uplink,
        ctx,
    )
    uplink_rows = session.exec(lines if whole else lines.where(NetworkAppliance.site_id == site_id)).all()
    pairs = load_router_pairs(session, ctx, None if whole else {appl.id for _, _, appl in uplink_rows})
    uplink_rank = load_unnumbered_indexes(session, {appl.id for _, _, appl in uplink_rows})
    lines = scope_list(select(Uplink, Interface).join(Interface, Interface.id == Uplink.interface_id), Uplink, ctx)
    host_lines = session.exec(lines if whole else lines.where(ids_in(session, Interface.host_id, maybe_here))).all()
    paths = load_paths(session, Uplink, [u.id for u, *_ in [*uplink_rows, *host_lines]])
    values_of = addresses.by_line
    for u, port, appl in uplink_rows:
        uplinks_by_site[appl.site_id].append(
            SiteUplink(
                id=u.id, appliance_id=appl.id, appliance_name=appl.name, port_id=port.id, port_number=port.number,
                port_label=port.label, port_media=port.media,
                printed_number=port.printed_number, number_prefix=port.number_prefix, unnumbered_index=uplink_rank.get(port.id),
                host_id=None, hostname=None, interface_id=None, interface_label=None,
                shared_with=[SiteUplinkRouter(appliance_id=o.id, name=o.name) for o in pairs.get(appl.id, ())],
                kind=u.kind, role=u.role, carrier=u.carrier, path=read_path(paths.get(u.id, [])),
                public_addresses=values_of.get(u.id, []),
                public_address=next(iter(values_of.get(u.id, [])), None), download_mbps=u.download_mbps, upload_mbps=u.upload_mbps,
                reported=_reported(sites[appl.site_id].current_public_ip, values_of.get(u.id, [])) if appl.site_id in sites else None,
            )
        )
    # The ones on a host's interface (#597): a host that stands
    # nowhere has no site to list its line at.
    for u, iface in host_lines:
        h = hosts.get(iface.host_id)
        if h is None:
            continue
        net = networks.get(iface.network_id)
        sid = router_line_site(iface, networks, overlay_network_ids, host_site)
        if sid is None:
            continue
        uplinks_by_site[sid].append(
            SiteUplink(
                id=u.id, appliance_id=None, appliance_name=None, port_id=None, port_number=None,
                port_label=None, port_media=None, printed_number=None, number_prefix=None, unnumbered_index=None,
                host_id=h.id, hostname=h.hostname, interface_id=iface.id,
                interface_label=interface_label(iface, net),
                shared_with=[],
                kind=u.kind, role=u.role, carrier=u.carrier, path=read_path(paths.get(u.id, [])),
                public_addresses=values_of.get(u.id, []),
                public_address=next(iter(values_of.get(u.id, [])), None), download_mbps=u.download_mbps, upload_mbps=u.upload_mbps,
                reported=_reported(sites[sid].current_public_ip, values_of.get(u.id, [])) if sid in sites else None,
            )
        )
    for lst in uplinks_by_site.values():
        lst.sort(
            key=lambda x: (
                x.appliance_id is None, UPLINK_ROLE_ORDER.get(x.role, 9), x.appliance_name or x.hostname or "",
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
                    state=route_set_state(rows, members),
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
                main_public_address=addresses.site(sid).main,
                more_public_addresses=addresses.site(sid).more,
                public_addresses=addresses.site(sid).rows,
                detected=addresses.site(sid).detected,
                subnets=subnets_by_site.get(sid, []),
            )
        )
    return out

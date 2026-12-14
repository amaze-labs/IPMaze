"""A mesh VPN's address range is a `mesh` Network the overlay owns (#343).

The overlay router calls these inside the request's transaction; the caller
commits. Provider-agnostic like the rest of the overlay model.
"""

from collections import defaultdict
from ipaddress import ip_address, ip_network
from typing import Iterable, Optional
from uuid import UUID

from pydantic import BaseModel
from sqlmodel import Session, select

from api_errors import api_error
from dependencies import RequestContext
from models import (
    NETWORK_KIND_MESH,
    Host,
    Interface,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
)
from routers._host_site import derive_host_sites
from routers._iface_label import interface_label
from routers._iface_order import interface_sort_key
from routers._ip_validation import _reserved_endpoints
from routers._overlay_state import RouteSetState, route_set_state, worst_state
from routers._scope import owner_fields, scope_list


def mesh_network_of(session: Session, overlay: Overlay) -> Optional[Network]:
    """The mesh network the overlay owns, if it has one."""
    if overlay.network_id is None:
        return None
    return session.get(Network, overlay.network_id)


def refuse_mesh_network(network: Network) -> None:
    """422 `not_on_mesh_network`: a VIP, a management IP or a reservation
    belongs to a site network, never to a mesh's range."""
    if network.kind == NETWORK_KIND_MESH:
        raise api_error("not_on_mesh_network")


def mesh_description(name: str) -> str:
    return f"Range of mesh {name}"


def check_member_addresses(session: Session, overlay: Overlay, subnet: str) -> None:
    """A hostless member's `overlay_ip` is an address of the mesh range
    (#401): every one must be usable in `subnet` (409 `mesh_address_outside`)
    and none used twice (409 `mesh_member_address_taken`). Interfaces are
    checked by the caller; a member never shares an address with one, since
    both sides go through `find_ip_collision_in_network`."""
    if overlay.id is None:
        return
    new_net = ip_network(subnet, strict=False)
    endpoints = set(_reserved_endpoints(subnet) or ())
    seen: set[str] = set()
    for m in session.exec(
        select(OverlayMember).where(
            OverlayMember.overlay_id == overlay.id,
            OverlayMember.host_id.is_(None),
            OverlayMember.overlay_ip.is_not(None),
        )
    ).all():
        if ip_address(m.overlay_ip) not in new_net or m.overlay_ip in endpoints:
            raise api_error(
                "mesh_address_outside", ip=m.overlay_ip, host=m.name, subnet=subnet
            )
        if m.overlay_ip in seen:
            raise api_error("mesh_member_address_taken", ip=m.overlay_ip)
        seen.add(m.overlay_ip)


def ensure_mesh_network(
    session: Session, ctx: RequestContext, overlay: Overlay, subnet: str
) -> Network:
    """Create the overlay's mesh network over `subnet`, or move the existing
    one. Moving is refused (409 `mesh_address_outside`) while any interface
    on the network (bond device rows included) or hostless member (#401)
    holds an address the new range does not contain, or its network or
    broadcast address. Keeps `overlay.subnet` equal to the network's."""
    check_member_addresses(session, overlay, subnet)
    network = mesh_network_of(session, overlay)
    if network is None:
        network = Network(
            subnet=subnet,
            kind=NETWORK_KIND_MESH,
            site_id=None,
            description=mesh_description(overlay.name),
            tenant_id=ctx.tenant_id,
            **owner_fields(ctx),
        )
        session.add(network)
        session.flush()
        overlay.network_id = network.id
    else:
        if network.kind != NETWORK_KIND_MESH:
            # A legacy link to a site network (#343 M12): not ours to move.
            raise api_error("overlay_legacy_link")
        new_net = ip_network(subnet, strict=False)
        # The new range's network and broadcast addresses are no interface's
        # either (none on a /31 or /32, like validate_ip_in_network).
        endpoints = set(_reserved_endpoints(subnet) or ())
        rows = session.exec(
            select(Interface, Host)
            .join(Host, Host.id == Interface.host_id)
            .where(Interface.network_id == network.id, Interface.ip.is_not(None))
        ).all()
        for iface, host in rows:
            if ip_address(iface.ip) not in new_net or iface.ip in endpoints:
                raise api_error(
                    "mesh_address_outside", ip=iface.ip, host=host.hostname, subnet=subnet
                )
        network.subnet = subnet
        network.description = mesh_description(overlay.name)
        session.add(network)
    overlay.subnet = subnet
    return network


def site_excluded_network_ids(
    networks: Iterable[Network], overlays: Iterable[Overlay]
) -> set[UUID]:
    """Networks that never vote on a host's Site and never count as its
    address: every mesh network, plus whatever an overlay still links through
    `network_id` (a legacy link to a site network, #343 M12)."""
    ids = {n.id for n in networks if n.kind == NETWORK_KIND_MESH}
    ids.update(o.network_id for o in overlays if o.network_id is not None)
    return ids


# ---------------------------------------------------------------------
#  A site's part of a mesh (#343 M6, M15): the ONE read model
# ---------------------------------------------------------------------

class MeshRouterOut(BaseModel):
    member_id: UUID
    # Exactly one of the two (#401): a host, or an appliance (the router
    # running the VPN server).
    host_id: Optional[UUID] = None
    appliance_id: Optional[UUID] = None
    # The host's hostname or the appliance's name.
    hostname: str
    # A host router's interface on the mesh network. NULL while it has none
    # (the generic member CRUD doesn't require one: M8, the sidecar's order),
    # and always for an appliance, whose `ip` is its member `overlay_ip`.
    interface_id: Optional[UUID] = None
    interface_label: Optional[str] = None
    ip: Optional[str] = None


class MeshEntryOut(BaseModel):
    name: Optional[str] = None
    subnets: list[str]
    network_ids: list[UUID]
    state: Optional[RouteSetState] = None
    redundant: bool


class MeshSiteOut(BaseModel):
    overlay_id: UUID
    site_id: UUID
    routers: list[MeshRouterOut]
    entries: list[MeshEntryOut]
    peer_site_ids: list[UUID]
    state: Optional[RouteSetState] = None


def mesh_router_sites(
    session: Session, ctx: RequestContext, host_ids: Iterable[UUID]
) -> dict[UUID, Optional[UUID]]:
    """The derived Site of each host (absent or None = no single site), with
    mesh ranges and legacy overlay links kept out of the vote (M3)."""
    host_ids = list(set(host_ids))
    if not host_ids:
        return {}
    ifaces = session.exec(
        scope_list(select(Interface), Interface, ctx).where(Interface.host_id.in_(host_ids))
    ).all()
    networks = session.exec(scope_list(select(Network), Network, ctx)).all()
    overlays = session.exec(scope_list(select(Overlay), Overlay, ctx)).all()
    return derive_host_sites(
        ifaces,
        {n.id: n for n in networks},
        site_excluded_network_ids(networks, overlays),
    )


def member_site(
    m: OverlayMember,
    host_sites: dict[UUID, Optional[UUID]],
    appliance_sites: dict[UUID, UUID],
) -> Optional[UUID]:
    """Where a member stands: its Host's derived Site, or its appliance's
    Site (#401). None for a roaming device or a host with no single site."""
    if m.host_id is not None:
        return host_sites.get(m.host_id)
    if m.appliance_id is not None:
        return appliance_sites.get(m.appliance_id)
    return None


def mesh_appliance_sites(
    session: Session, ctx: RequestContext, appliance_ids: Iterable[UUID]
) -> dict[UUID, NetworkAppliance]:
    """The in-scope appliances among `appliance_ids`, by id."""
    appliance_ids = set(appliance_ids)
    if not appliance_ids:
        return {}
    return {
        a.id: a
        for a in session.exec(
            scope_list(select(NetworkAppliance), NetworkAppliance, ctx).where(
                NetworkAppliance.id.in_(appliance_ids)
            )
        ).all()
    }


def site_router_member_ids(
    members: Iterable[OverlayMember],
    routes: Iterable[OverlayRoute],
    host_sites: dict[UUID, Optional[UUID]],
    site_id: UUID,
    appliance_sites: Optional[dict[UUID, UUID]] = None,
) -> set[UUID]:
    """A site's routing peers, derived (M6): the overlay's router members
    whose Host derives to the site or whose appliance stands there (#401),
    plus whoever routes an entry there."""
    appliance_sites = appliance_sites or {}
    ids = {
        m.id for m in members
        if m.is_router and member_site(m, host_sites, appliance_sites) == site_id
    }
    ids.update(r.router_member_id for r in routes if r.site_id == site_id)
    return ids


def _entries(routes: list[OverlayRoute], members_by_id: dict) -> list[MeshEntryOut]:
    """Group a site's routes into entries: one per name, and each unnamed
    CIDR on its own (M4). A route set is one subnet's rows (M15)."""
    groups: dict[tuple, list[OverlayRoute]] = defaultdict(list)
    for r in routes:
        key = (0, r.name) if r.name is not None else (1, r.subnet)
        groups[key].append(r)
    out = []
    for key in sorted(groups):
        rows = groups[key]
        by_subnet: dict[str, list[OverlayRoute]] = defaultdict(list)
        for r in rows:
            by_subnet[r.subnet].append(r)
        subnets = sorted(by_subnet, key=lambda s: ip_network(s))
        out.append(MeshEntryOut(
            name=rows[0].name,
            subnets=subnets,
            network_ids=sorted(
                {r.network_id for r in rows if r.network_id is not None}, key=str
            ),
            state=worst_state(
                route_set_state(by_subnet[s], members_by_id) for s in subnets
            ),
            redundant=all(len(by_subnet[s]) > 1 for s in subnets),
        ))
    return out


def mesh_interfaces(
    session: Session, network_ids: Iterable[UUID], host_ids: Iterable[UUID]
) -> dict[tuple[UUID, UUID], Interface]:
    """Each host's interface on each mesh network, keyed (network, host):
    the first in the host's own order when it has several."""
    network_ids, host_ids = set(network_ids), set(host_ids)
    if not network_ids or not host_ids:
        return {}
    out: dict[tuple[UUID, UUID], Interface] = {}
    for i in sorted(
        session.exec(
            select(Interface).where(
                Interface.network_id.in_(network_ids), Interface.host_id.in_(host_ids)
            )
        ).all(),
        key=interface_sort_key,
    ):
        out.setdefault((i.network_id, i.host_id), i)
    return out


def build_mesh_sites(
    overlay: Overlay,
    members: list[OverlayMember],
    routes: list[OverlayRoute],
    host_sites: dict[UUID, Optional[UUID]],
    sites: dict[UUID, Site],
    hosts: dict[UUID, Host],
    mesh: Optional[Network],
    mesh_ifaces: dict[tuple[UUID, UUID], Interface],
    site_ids: Optional[set[UUID]] = None,
    appliances: Optional[dict[UUID, NetworkAppliance]] = None,
) -> list[MeshSiteOut]:
    """The pure core of `mesh_sites`, over rows already loaded: `members` and
    `routes` are the overlay's, `sites` / `hosts` / `appliances` lookups of
    the caller's scope (they may hold more), `host_sites` the derived Site
    of at least every router host. The site overview calls it once per
    overlay over ONE set of bulk loads."""
    appliances = appliances or {}
    appliance_sites = {a.id: a.site_id for a in appliances.values()}
    members_by_id = {m.id: m for m in members}
    here_ids = {
        sid for sid in (
            member_site(m, host_sites, appliance_sites) for m in members if m.is_router
        )
        if sid is not None
    }
    here_ids.update(r.site_id for r in routes)
    ordered = sorted(
        (sid for sid in here_ids if sid in sites), key=lambda s: (sites[s].name, str(s))
    )

    out = []
    for sid in ordered:
        if site_ids is not None and sid not in site_ids:
            continue
        here = [r for r in routes if r.site_id == sid]
        routers = []
        for mid in site_router_member_ids(members, routes, host_sites, sid, appliance_sites):
            # A route's router is a member of its own overlay (the API and
            # the importer both refuse otherwise, #460); a row that still
            # breaks it is skipped, never a 500 for the whole read.
            m = members_by_id.get(mid)
            if m is None:
                continue
            appliance = appliances.get(m.appliance_id) if m.appliance_id is not None else None
            if appliance is not None:
                routers.append(MeshRouterOut(
                    member_id=m.id,
                    appliance_id=appliance.id,
                    hostname=appliance.name,
                    ip=m.overlay_ip,
                ))
                continue
            host = hosts.get(m.host_id) if m.host_id is not None else None
            if host is None:
                continue
            iface = mesh_ifaces.get((mesh.id, host.id)) if mesh is not None else None
            routers.append(MeshRouterOut(
                member_id=m.id,
                host_id=host.id,
                hostname=host.hostname,
                interface_id=iface.id if iface else None,
                interface_label=interface_label(iface, mesh) if iface else None,
                ip=iface.ip if iface else None,
            ))
        routers.sort(key=lambda r: (r.hostname, str(r.member_id)))
        entries = _entries(here, members_by_id)
        out.append(MeshSiteOut(
            overlay_id=overlay.id,
            site_id=sid,
            routers=routers,
            entries=entries,
            peer_site_ids=[p for p in ordered if p != sid],
            state=worst_state(e.state for e in entries),
        ))
    return out


def mesh_sites(
    session: Session,
    ctx: RequestContext,
    overlay: Overlay,
    site_ids: Optional[set[UUID]] = None,
) -> list[MeshSiteOut]:
    """Every site's part of `overlay` (M6, M15): its routers, its entries and
    the sites it peers with — for every site that has a router or an entry,
    or only those in `site_ids`. Sorted by site name. The ONE builder
    (`build_mesh_sites` over this overlay's rows), for
    `GET /api/overlays/{id}/sites`, the site PUT's answer and — over bulk
    loads of its own — the site overview."""
    members = session.exec(
        select(OverlayMember).where(OverlayMember.overlay_id == overlay.id)
    ).all()
    routes = session.exec(
        select(OverlayRoute).where(OverlayRoute.overlay_id == overlay.id)
    ).all()
    router_hosts = {m.host_id for m in members if m.is_router and m.host_id is not None}
    host_sites = mesh_router_sites(session, ctx, router_hosts)
    appliances = mesh_appliance_sites(
        session, ctx, {m.appliance_id for m in members if m.appliance_id is not None}
    )

    all_site_ids = {sid for sid in (host_sites.get(h) for h in router_hosts) if sid is not None}
    all_site_ids.update(a.site_id for a in appliances.values())
    all_site_ids.update(r.site_id for r in routes)
    sites = {
        s.id: s
        for s in session.exec(
            scope_list(select(Site), Site, ctx).where(Site.id.in_(all_site_ids))
        ).all()
    } if all_site_ids else {}

    mesh = mesh_network_of(session, overlay)
    hosts = {
        h.id: h
        for h in session.exec(
            scope_list(select(Host), Host, ctx).where(
                Host.id.in_({m.host_id for m in members if m.host_id is not None})
            )
        ).all()
    } if members else {}
    mesh_ifaces = mesh_interfaces(session, [mesh.id] if mesh else [], hosts)
    return build_mesh_sites(
        overlay, list(members), list(routes), host_sites, sites, hosts, mesh,
        mesh_ifaces, site_ids, appliances,
    )

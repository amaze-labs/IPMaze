"""A site's part of a mesh, in one write (#343 M7, M8, M14).

`PUT /api/overlays/{overlay_id}/sites/{site_id}` brings the site's router
members, their interfaces on the mesh network and its routes to the state
sent, in one transaction; `DELETE` on the same path leaves the mesh. The
read model is `mesh_sites` (routers/_mesh.py), shared with the site
overview. Provider-agnostic like the rest of the overlay model: nothing here
looks at `Overlay.provider`.

Spec: docs/superpowers/specs/2026-11-08-mesh-vpn-design.md §6.
"""

from typing import Annotated, Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from api_errors import api_error, invalid
import schema_doc
from dependencies import RequestContext, get_context, get_session, require_write
from models import (
    IP_MAX,
    LIST_MAX,
    NAME_MAX,
    NETWORK_KIND_SITE,
    OVERLAY_MEMBER_KIND_SERVER,
    SUBNET_MAX,
    Host,
    Interface,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
    _blank_name_to_none,
    _normalize_ipv4,
    _normalize_ipv4_subnet,
    find_ip_collision_in_network,
)
from routers._ip_validation import validate_interface_placement, validate_ip_in_network
from routers._mesh import (
    MeshSiteOut,
    member_site,
    mesh_appliance_sites,
    mesh_network_of,
    mesh_router_sites,
    mesh_sites,
    site_router_member_ids,
)
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


class MeshInterfaceIn(BaseModel):
    name: str = Field(max_length=NAME_MAX)
    ip: Annotated[str, schema_doc.IPV4] = Field(max_length=IP_MAX)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return _blank_name_to_none(v)

    @field_validator("ip")
    @classmethod
    def _ip(cls, v):
        try:
            return _normalize_ipv4(v)
        except ValueError:
            raise invalid("ipv4_invalid")


class MeshRouterIn(BaseModel):
    """A routing peer: a host — with an existing interface on the mesh
    network, or a new one to create, exactly one of the two — or an
    appliance (#401) with its address on the mesh (`ip`), which it keeps on
    its member row since an appliance has no interfaces."""
    host_id: Optional[UUID] = None
    appliance_id: Optional[UUID] = None
    interface_id: Optional[UUID] = None
    interface: Optional[MeshInterfaceIn] = None
    ip: Optional[Annotated[str, schema_doc.IPV4]] = Field(default=None, max_length=IP_MAX)

    @field_validator("ip")
    @classmethod
    def _ip(cls, v):
        if v is None:
            return v
        try:
            return _normalize_ipv4(v)
        except ValueError:
            raise invalid("ipv4_invalid")

    @model_validator(mode="after")
    def _one_peer(self):
        if (self.host_id is None) == (self.appliance_id is None):
            raise invalid("mesh_router_peer_choice")
        if self.appliance_id is not None:
            if self.ip is None or self.interface_id is not None or self.interface is not None:
                raise invalid("mesh_appliance_router_address")
        elif self.ip is not None or (self.interface_id is None) == (self.interface is None):
            raise invalid("mesh_router_interface_choice")
        return self


class MeshEntryIn(BaseModel):
    name: Optional[str] = Field(default=None, max_length=NAME_MAX)
    subnet: Annotated[str, schema_doc.IPV4_CIDR] = Field(max_length=SUBNET_MAX)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return _blank_name_to_none(v)

    @field_validator("subnet")
    @classmethod
    def _subnet(cls, v):
        try:
            return _normalize_ipv4_subnet(v)
        except ValueError:
            raise invalid("cidr_invalid")


class MeshSiteIn(BaseModel):
    routers: list[MeshRouterIn] = Field(default=[], max_length=LIST_MAX, fail_fast=True)
    entries: list[MeshEntryIn] = Field(default=[], max_length=LIST_MAX, fail_fast=True)


def _writable_overlay(session: Session, overlay_id: UUID, ctx: RequestContext) -> Overlay:
    require_write(ctx)
    overlay = scoped_get(session, Overlay, overlay_id, ctx, "overlay_not_found")
    if overlay.external_source is not None:
        raise api_error("overlay_managed_by_integration")
    return overlay


def _empty(overlay: Overlay, site_id: UUID) -> MeshSiteOut:
    return MeshSiteOut(
        overlay_id=overlay.id, site_id=site_id, routers=[], entries=[],
        peer_site_ids=[], state=None,
    )


def _reconcile(
    session: Session,
    ctx: RequestContext,
    overlay: Overlay,
    site_id: UUID,
    member_ids: list[UUID],
    entries: list[MeshEntryIn],
) -> None:
    """Bring the site's routes to `entries × member_ids`, then drop the
    site's former routers that are no longer listed (M7, M14)."""
    members = session.exec(
        select(OverlayMember).where(OverlayMember.overlay_id == overlay.id)
    ).all()
    routes = session.exec(
        select(OverlayRoute).where(OverlayRoute.overlay_id == overlay.id)
    ).all()
    host_sites = mesh_router_sites(
        session, ctx, [m.host_id for m in members if m.host_id is not None]
    )
    appliance_sites = {
        a.id: a.site_id
        for a in mesh_appliance_sites(
            session, ctx, [m.appliance_id for m in members if m.appliance_id is not None]
        ).values()
    }
    former = site_router_member_ids(members, routes, host_sites, site_id, appliance_sites)

    # `network_id` only on an exact CIDR match with a site network here (D5),
    # and only with ONE: two virtual networks of the site may have the subnet
    # (#724), and which of them the router reaches isn't recorded.
    here: dict[str, list[UUID]] = {}
    for n in session.exec(
        scope_list(select(Network), Network, ctx).where(
            Network.site_id == site_id, Network.kind == NETWORK_KIND_SITE
        )
    ).all():
        here.setdefault(n.subnet, []).append(n.id)
    site_nets = {subnet: ids[0] for subnet, ids in here.items() if len(ids) == 1}
    wanted = {
        (e.subnet, mid): e.name for e in entries for mid in member_ids
    }
    existing = {}
    for r in routes:
        if r.site_id == site_id:
            if (r.subnet, r.router_member_id) in wanted:
                existing[(r.subnet, r.router_member_id)] = r
            else:
                session.delete(r)
        elif (r.subnet, r.router_member_id) in wanted:
            # The unique key has no site: one router advertises a CIDR once.
            raise api_error("overlay_route_exists")
    for (subnet, mid), name in wanted.items():
        row = existing.get((subnet, mid))
        if row is None:
            row = OverlayRoute(
                overlay_id=overlay.id,
                site_id=site_id,
                router_member_id=mid,
                subnet=subnet,
                tenant_id=ctx.tenant_id,
                **owner_fields(ctx),
            )
        row.name = name
        row.network_id = site_nets.get(subnet)
        session.add(row)
    session.flush()

    listed = set(member_ids)
    for mid in former - listed:
        member = session.get(OverlayMember, mid)
        if member is None:
            continue
        elsewhere = session.exec(
            select(OverlayRoute.id).where(
                OverlayRoute.router_member_id == mid, OverlayRoute.site_id != site_id
            )
        ).first()
        # Still a router of another site by its own Host or appliance (M6):
        # keep it too.
        home = member_site(member, host_sites, appliance_sites)
        if elsewhere is None and (home is None or home == site_id):
            session.delete(member)


def _appliance_router(
    session: Session,
    ctx: RequestContext,
    overlay: Overlay,
    mesh: Network,
    appliance: NetworkAppliance,
    ip: str,
) -> UUID:
    """The appliance's router member on this mesh (#401), found by
    `(overlay, appliance)` or created, with `ip` as its address: usable in
    the range and free, like an interface's."""
    member = session.exec(
        select(OverlayMember).where(
            OverlayMember.overlay_id == overlay.id,
            OverlayMember.appliance_id == appliance.id,
        )
    ).first()
    validate_ip_in_network(ip, mesh)
    collision = find_ip_collision_in_network(
        session, mesh.id, ip, exclude_member_id=member.id if member else None
    )
    if collision:
        raise collision
    if member is None:
        member = OverlayMember(
            overlay_id=overlay.id,
            appliance_id=appliance.id,
            name=appliance.name,
            kind=OVERLAY_MEMBER_KIND_SERVER,
            tenant_id=ctx.tenant_id,
            **owner_fields(ctx),
        )
    member.is_router = True
    member.overlay_ip = ip
    session.add(member)
    # Flushed now so the next peer's collision check sees the address.
    session.flush()
    return member.id


def _commit(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise api_error("overlay_route_exists")


@router.put(
    "/api/overlays/{overlay_id}/sites/{site_id}",
    response_model=MeshSiteOut,
    tags=["overlays"],
)
def put_mesh_site(
    overlay_id: UUID,
    site_id: UUID,
    body: MeshSiteIn,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Set a site's part of a mesh in one transaction: its routing peers
    and the entries it exposes, routed by every listed peer (entries need at
    least one peer). A peer is a host at this site with its interface on the
    mesh network — an existing `interface_id` (a host that already has one
    sends it), or an `interface {name, ip}` to create — or an appliance at
    this site (#401) with its address on the mesh in `ip`. A peer left out
    loses its routes here; its member row goes only when it routes nothing
    elsewhere, and a host's interface stays."""
    overlay = _writable_overlay(session, overlay_id, ctx)
    scoped_get(session, Site, site_id, ctx, "site_not_found")
    mesh = mesh_network_of(session, overlay)
    if mesh is None:
        raise api_error("overlay_has_no_range")

    # Entries are routed by the listed peers: with none they'd be dropped.
    if body.entries and not body.routers:
        raise api_error("mesh_entries_need_router")

    # Resolve every peer first: a duplicate or a wrong site fails before any
    # write.
    peers: list[tuple[MeshRouterIn, Optional[Host], Optional[NetworkAppliance]]] = []
    seen: set[UUID] = set()
    for r in body.routers:
        if r.host_id is not None:
            host = scoped_get(session, Host, r.host_id, ctx, "host_not_found")
            peer = (r, host, None)
            key, label = host.id, host.hostname
        else:
            appliance = scoped_get(
                session, NetworkAppliance, r.appliance_id, ctx, "appliance_not_found"
            )
            if appliance.site_id != site_id:
                raise api_error("mesh_router_wrong_site", host=appliance.name)
            peer = (r, None, appliance)
            key, label = appliance.id, appliance.name
        if key in seen:
            raise api_error("mesh_router_listed_twice", host=label)
        seen.add(key)
        peers.append(peer)
    subnets = [e.subnet for e in body.entries]
    if len(set(subnets)) != len(subnets):
        raise api_error("overlay_route_exists")

    host_sites = mesh_router_sites(session, ctx, [h.id for _, h, _ in peers if h is not None])
    for _, host, _ in peers:
        if host is not None and host_sites.get(host.id) != site_id:
            raise api_error("mesh_router_wrong_site", host=host.hostname)

    member_ids: list[UUID] = []
    for r, host, appliance in peers:
        if appliance is not None:
            member_ids.append(_appliance_router(session, ctx, overlay, mesh, appliance, r.ip))
            continue
        if r.interface_id is not None:
            iface = scoped_get(session, Interface, r.interface_id, ctx, "interface_not_found")
            if iface.host_id != host.id or iface.network_id != mesh.id:
                raise api_error("mesh_iface_not_on_mesh", host=host.hostname)
        else:
            # One address per host on a mesh: a second interface would be
            # a duplicate the read model can't tell apart.
            has_one = session.exec(
                select(Interface.id).where(
                    Interface.host_id == host.id, Interface.network_id == mesh.id
                )
            ).first()
            if has_one is not None:
                raise api_error("mesh_iface_exists", host=host.hostname)
            # The ordinary interface rules: in the range, not the network or
            # broadcast address, unique across owners, a reservation used up.
            validate_interface_placement(
                session, ctx, mesh.id, r.interface.ip, addressing="static"
            )
            session.add(Interface(
                host_id=host.id,
                network_id=mesh.id,
                name=r.interface.name,
                ip=r.interface.ip,
                addressing="static",
                tenant_id=ctx.tenant_id,
                **owner_fields(ctx),
            ))
            # Flushed now so the next new peer's collision check sees it.
            session.flush()

        member = session.exec(
            select(OverlayMember).where(
                OverlayMember.overlay_id == overlay.id,
                OverlayMember.host_id == host.id,
            )
        ).first()
        if member is None:
            member = OverlayMember(
                overlay_id=overlay.id,
                host_id=host.id,
                name=host.hostname,
                kind=OVERLAY_MEMBER_KIND_SERVER,
                is_router=True,
                tenant_id=ctx.tenant_id,
                **owner_fields(ctx),
            )
        else:
            member.is_router = True
        session.add(member)
        session.flush()
        member_ids.append(member.id)

    _reconcile(session, ctx, overlay, site_id, member_ids, body.entries)
    _commit(session)
    rows = mesh_sites(session, ctx, overlay, {site_id})
    return rows[0] if rows else _empty(overlay, site_id)


@router.delete("/api/overlays/{overlay_id}/sites/{site_id}", tags=["overlays"])
def delete_mesh_site(
    overlay_id: UUID,
    site_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Take a site out of a mesh: its routes go, and so do its routing
    peers' member rows unless they route elsewhere. Their interfaces on the
    mesh network stay."""
    overlay = _writable_overlay(session, overlay_id, ctx)
    scoped_get(session, Site, site_id, ctx, "site_not_found")
    _reconcile(session, ctx, overlay, site_id, [], [])
    _commit(session)
    return {"message": "Site left the mesh"}


@router.get(
    "/api/overlays/{overlay_id}/sites",
    response_model=list[MeshSiteOut],
    tags=["overlays"],
)
def read_mesh_sites(
    overlay_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Each site's part of the mesh — its routing peers, its entries and
    their state — for every site that has a peer or an entry."""
    overlay = scoped_get(session, Overlay, overlay_id, ctx, "overlay_not_found")
    return mesh_sites(session, ctx, overlay)

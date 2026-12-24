"""CRUD on overlays — virtual networks laid over the physical topology.

An overlay is any network where nodes reach each other independently of
the underlying wiring, and some nodes route a whole Site's address space
for everyone else: WireGuard, Tailscale, NetBird, ZeroTier, an IPsec
hub-and-spoke, an SD-WAN.

This module is PROVIDER-AGNOSTIC and must stay that way. It never
branches on `provider`, never knows a vendor's object names, and never
calls a control plane. It stores resolved facts — the caller (an operator
through the SPA, or an integration) has already decided which Site a
subnet belongs to and which Host a node is.

Design: docs/superpowers/specs/2026-09-08-overlay-model-design.md
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from api_errors import ApiError, api_error
from db_lock import lock_row
from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    NETWORK_KIND_MESH,
    Host,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayCreate,
    find_ip_collision_in_network,
    OverlayMember,
    OverlayMemberCreate,
    OverlayMemberRead,
    OverlayMemberUpdate,
    OverlayRead,
    OverlayRoute,
    OverlayRouteCreate,
    OverlayRouteRead,
    OverlayRouteUpdate,
    OverlayUpdate,
    Site,
)
from routers._ip_validation import validate_ip_in_network
from routers._bond_device import keep_bond_devices
from routers._mesh import check_member_addresses, ensure_mesh_network, mesh_description, mesh_network_of
from routers._scope import ctx_owns, owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
#  Helpers
# ---------------------------------------------------------------------

def _overlay(session: Session, overlay_id: UUID, ctx: RequestContext) -> Overlay:
    return scoped_get(session, Overlay, overlay_id, ctx, "overlay_not_found")



def _check_network(session: Session, network_id: Optional[UUID], ctx: RequestContext):
    """Resolve an optional Network reference in the caller's scope."""
    if network_id is None:
        return None
    return scoped_get(session, Network, network_id, ctx, "network_ref_not_found", network_id=network_id)


def _check_mesh_link(
    session: Session, network_id: UUID, overlay_id: Optional[UUID], ctx: RequestContext
) -> Network:
    """A linked network must be a mesh one no OTHER overlay owns."""
    network = _check_network(session, network_id, ctx)
    other = session.exec(
        select(Overlay.id).where(
            Overlay.network_id == network_id, Overlay.id != overlay_id
        )
    ).first()
    if network.kind != NETWORK_KIND_MESH or other is not None:
        raise api_error("overlay_network_not_mesh")
    return network


def _commit(session: Session, row, conflict: ApiError):
    """Commit, turning a unique-index violation into a 409.

    Overlay names are unique per scope through partial indexes, so a
    duplicate surfaces from the database rather than a pre-check — which
    also closes the race between two concurrent creates."""
    session.add(row)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise conflict
    session.refresh(row)
    return row


# ---------------------------------------------------------------------
#  Overlays
# ---------------------------------------------------------------------

def _no_member_ips(session: Session, overlay: Overlay) -> None:
    """Giving an overlay a range moves a host member's address to its
    interface; refuse while one still carries it in `overlay_ip`. A hostless
    member keeps its address there (#401), checked against the new range by
    `ensure_mesh_network`."""
    carrying = session.exec(
        select(OverlayMember.id).where(
            OverlayMember.overlay_id == overlay.id,
            OverlayMember.host_id.is_not(None),
            OverlayMember.overlay_ip.is_not(None),
        )
    ).first()
    if carrying is not None:
        raise api_error("overlay_ip_on_members")


@router.post(
    "/api/overlays", status_code=201, response_model=OverlayRead, tags=["overlays"]
)
def create_overlay(
    overlay: OverlayCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    if overlay.network_id is not None and overlay.subnet is not None:
        raise api_error("overlay_subnet_and_network")

    row = Overlay(
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **overlay.model_dump(),
    )
    if overlay.network_id is not None:
        row.subnet = _check_mesh_link(session, overlay.network_id, None, ctx).subnet
    elif overlay.subnet is not None:
        ensure_mesh_network(session, ctx, row, overlay.subnet)
    return _commit(session, row, api_error("overlay_name_taken", name=overlay.name))


@router.get("/api/overlays", response_model=list[OverlayRead], tags=["overlays"])
def read_overlays(
    provider: Optional[str] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """List overlays. `provider` filters by the free-form provider string —
    a convenience for callers, NOT a switch: no behaviour differs by it."""
    stmt = scope_list(select(Overlay), Overlay, ctx)
    if provider is not None:
        stmt = stmt.where(Overlay.provider == provider)
    return session.exec(stmt).all()


@router.get(
    "/api/overlays/{overlay_id}", response_model=OverlayRead, tags=["overlays"]
)
def read_overlay(
    overlay_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return _overlay(session, overlay_id, ctx)


@router.put(
    "/api/overlays/{overlay_id}", response_model=OverlayRead, tags=["overlays"]
)
def update_overlay(
    overlay_id: UUID,
    overlay: OverlayUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = _overlay(session, overlay_id, ctx)

    data = overlay.model_dump(exclude_unset=True)
    new_network_id = data.pop("network_id", None)
    has_subnet = "subnet" in data
    new_subnet = data.pop("subnet", None)
    if new_network_id is not None and new_subnet is not None:
        raise api_error("overlay_subnet_and_network")
    # A mesh keeps its range: neither clearing the subnet nor the link.
    if row.network_id is not None and (
        (has_subnet and new_subnet is None)
        or ("network_id" in overlay.model_fields_set and new_network_id is None)
        # Re-pointing would orphan the mesh it owns, with its interfaces.
        or (new_network_id is not None and new_network_id != row.network_id)
    ):
        raise api_error("overlay_range_required")

    # The range's description follows the name while it is the generated one;
    # one written by hand is the user's (#555).
    network = mesh_network_of(session, row)
    if (
        "name" in data
        and network is not None
        and network.kind == NETWORK_KIND_MESH
        and network.description == mesh_description(row.name)
    ):
        network.description = mesh_description(data["name"])
        session.add(network)

    for key, value in data.items():
        setattr(row, key, value)
    if has_subnet and new_subnet is None:
        row.subnet = None

    if new_network_id is not None and row.network_id is None:
        row.subnet = _check_mesh_link(session, new_network_id, row.id, ctx).subnet
        row.network_id = new_network_id
        _no_member_ips(session, row)
        check_member_addresses(session, row, row.subnet)
    elif new_subnet is not None:
        if row.network_id is None:
            _no_member_ips(session, row)
        ensure_mesh_network(session, ctx, row, new_subnet)

    return _commit(session, row, api_error("overlay_name_taken", name=row.name))


@router.delete("/api/overlays/{overlay_id}", tags=["overlays"])
def delete_overlay(
    overlay_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Delete an overlay. Members and routes cascade with it, and so does
    its mesh Network (#343), taking the interfaces on it by the DB cascade
    (hosts survive)."""
    require_write(ctx)
    row = _overlay(session, overlay_id, ctx)
    network_id = row.network_id
    if network_id is not None:
        lock_row(session, Network, network_id)  # a bond's device may be moving onto it
    session.delete(row)
    session.flush()
    if network_id is not None:
        network = session.get(Network, network_id)
        shared = session.exec(
            select(Overlay.id).where(Overlay.network_id == network_id)
        ).first()
        # A legacy link can point at a site network: only the link goes.
        if network is not None and network.kind == NETWORK_KIND_MESH and shared is None:
            keep_bond_devices(session, [network.id])
            session.delete(network)
    session.commit()
    return {"message": "Overlay deleted"}


# ---------------------------------------------------------------------
#  Members
# ---------------------------------------------------------------------

def _member(
    session: Session, overlay_id: UUID, member_id: UUID, ctx: RequestContext
) -> OverlayMember:
    """A member of THIS overlay, in the caller's scope. A member id that
    belongs to another overlay is a 404 like any other miss — the path
    says which overlay the caller means."""
    _overlay(session, overlay_id, ctx)
    row = scoped_get(session, OverlayMember, member_id, ctx, "member_not_found")
    if row.overlay_id != overlay_id:
        raise api_error("member_not_found")
    return row


def _validate_member(
    session: Session,
    overlay: Overlay,
    host_id: Optional[UUID],
    appliance_id: Optional[UUID],
    is_router: bool,
    overlay_ip: Optional[str],
    ctx: RequestContext,
    member_id: Optional[UUID] = None,
):
    """Invariants shared by member create and update.

    - a member is a Host, an appliance (#401) or neither (a roaming
      device), never both.
    - a router must be a Host or an appliance: it advertises a Site's
      subnets, so it is infrastructure the operator has on file, not a
      roaming device.
    - on an overlay that owns a Network, a member with a Host keeps its
      address on its Interface there, never in `overlay_ip` — having it in
      two places would let them drift. A hostless member (an appliance or a
      roaming device) has no interface, so its `overlay_ip` IS its address
      on that network: usable there and free (#401).
    """
    if host_id is not None and appliance_id is not None:
        raise api_error("member_host_and_appliance")
    if host_id is not None:
        scoped_get(session, Host, host_id, ctx, "host_ref_not_found", host_id=host_id)
    if appliance_id is not None:
        scoped_get(
            session, NetworkAppliance, appliance_id, ctx,
            "appliance_ref_not_found", appliance_id=appliance_id,
        )
    if is_router and host_id is None and appliance_id is None:
        raise api_error("router_member_needs_host")
    if overlay_ip is not None and overlay.network_id is not None:
        if host_id is not None:
            raise api_error("overlay_ip_on_owned_network")
        network = session.get(Network, overlay.network_id)
        if network is not None:
            validate_ip_in_network(overlay_ip, network)
            collision = find_ip_collision_in_network(
                session, network.id, overlay_ip, exclude_member_id=member_id
            )
            if collision:
                raise collision


@router.post(
    "/api/overlays/{overlay_id}/members",
    status_code=201,
    response_model=OverlayMemberRead,
    tags=["overlays"],
)
def create_member(
    overlay_id: UUID,
    member: OverlayMemberCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    overlay = _overlay(session, overlay_id, ctx)
    _validate_member(
        session, overlay, member.host_id, member.appliance_id, member.is_router,
        member.overlay_ip, ctx,
    )

    row = OverlayMember(
        overlay_id=overlay_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **member.model_dump(),
    )
    return _commit(session, row, api_error("overlay_member_exists"))


@router.get(
    "/api/overlays/{overlay_id}/members",
    response_model=list[OverlayMemberRead],
    tags=["overlays"],
)
def read_members(
    overlay_id: UUID,
    kind: Optional[str] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """List members. `kind` is what lets a UI show servers and user
    devices as two lists."""
    _overlay(session, overlay_id, ctx)
    stmt = scope_list(select(OverlayMember), OverlayMember, ctx).where(
        OverlayMember.overlay_id == overlay_id
    )
    if kind is not None:
        stmt = stmt.where(OverlayMember.kind == kind)
    return session.exec(stmt).all()


@router.put(
    "/api/overlays/{overlay_id}/members/{member_id}",
    response_model=OverlayMemberRead,
    tags=["overlays"],
)
def update_member(
    overlay_id: UUID,
    member_id: UUID,
    member: OverlayMemberUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    overlay = _overlay(session, overlay_id, ctx)
    row = _member(session, overlay_id, member_id, ctx)

    data = member.model_dump(exclude_unset=True)
    _validate_member(
        session,
        overlay,
        data.get("host_id", row.host_id),
        data.get("appliance_id", row.appliance_id),
        data.get("is_router", row.is_router),
        data.get("overlay_ip", row.overlay_ip),
        ctx,
        member_id=row.id,
    )
    # A route's router is a router (`_validate_route`): its routes go first.
    if data.get("is_router") is False and session.exec(
        select(OverlayRoute.id).where(OverlayRoute.router_member_id == row.id)
    ).first():
        raise api_error("member_has_routes")

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(session, row, api_error("overlay_member_exists"))


@router.delete(
    "/api/overlays/{overlay_id}/members/{member_id}", tags=["overlays"]
)
def delete_member(
    overlay_id: UUID,
    member_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Delete a member. Routes it advertises cascade with it — losing the
    advertising node means losing the path."""
    require_write(ctx)
    row = _member(session, overlay_id, member_id, ctx)
    session.delete(row)
    session.commit()
    return {"message": "Member deleted"}


# ---------------------------------------------------------------------
#  Routes
# ---------------------------------------------------------------------

def _route(
    session: Session, overlay_id: UUID, route_id: UUID, ctx: RequestContext
) -> OverlayRoute:
    _overlay(session, overlay_id, ctx)
    row = scoped_get(session, OverlayRoute, route_id, ctx, "route_not_found")
    if row.overlay_id != overlay_id:
        raise api_error("route_not_found")
    return row


def _validate_route(
    session: Session,
    overlay_id: UUID,
    subnet: str,
    site_id: UUID,
    network_id: Optional[UUID],
    router_member_id: UUID,
    ctx: RequestContext,
):
    """Invariants shared by route create and update.

    `network_id` is optional and means ONE thing: an in-scope Network at
    this Site whose CIDR is exactly the advertised one. An advertised
    supernet (the common case — routers summarise) leaves it NULL and is
    matched to real networks by containment at read time. Enforcing the
    exact match here is what keeps that meaning true in the database
    rather than by convention."""
    scoped_get(session, Site, site_id, ctx, "site_ref_not_found", site_id=site_id)

    member = scoped_get(
        session, OverlayMember, router_member_id, ctx,
        "member_ref_not_found", member_id=router_member_id,
    )
    if member.overlay_id != overlay_id:
        raise api_error("route_member_not_in_overlay")
    if not member.is_router:
        raise api_error("route_member_not_router")

    if network_id is not None:
        network = scoped_get(session, Network, network_id, ctx, "network_ref_not_found", network_id=network_id)
        if network.subnet != subnet:
            raise api_error("route_network_subnet_mismatch", subnet=subnet)
        if network.site_id != site_id:
            raise api_error("route_network_wrong_site")


@router.post(
    "/api/overlays/{overlay_id}/routes",
    status_code=201,
    response_model=OverlayRouteRead,
    tags=["overlays"],
)
def create_route(
    overlay_id: UUID,
    route: OverlayRouteCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    _overlay(session, overlay_id, ctx)
    _validate_route(
        session, overlay_id, route.subnet, route.site_id,
        route.network_id, route.router_member_id, ctx,
    )

    row = OverlayRoute(
        overlay_id=overlay_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **route.model_dump(),
    )
    return _commit(session, row, api_error("overlay_route_exists"))


@router.get(
    "/api/overlays/{overlay_id}/routes",
    response_model=list[OverlayRouteRead],
    tags=["overlays"],
)
def read_routes(
    overlay_id: UUID,
    site_id: Optional[UUID] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    _overlay(session, overlay_id, ctx)
    stmt = scope_list(select(OverlayRoute), OverlayRoute, ctx).where(
        OverlayRoute.overlay_id == overlay_id
    )
    if site_id is not None:
        stmt = stmt.where(OverlayRoute.site_id == site_id)
    return session.exec(stmt).all()


@router.put(
    "/api/overlays/{overlay_id}/routes/{route_id}",
    response_model=OverlayRouteRead,
    tags=["overlays"],
)
def update_route(
    overlay_id: UUID,
    route_id: UUID,
    route: OverlayRouteUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = _route(session, overlay_id, route_id, ctx)

    data = route.model_dump(exclude_unset=True)
    _validate_route(
        session,
        overlay_id,
        data.get("subnet", row.subnet),
        data.get("site_id", row.site_id),
        data.get("network_id", row.network_id),
        data.get("router_member_id", row.router_member_id),
        ctx,
    )

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(session, row, api_error("overlay_route_exists"))


@router.delete(
    "/api/overlays/{overlay_id}/routes/{route_id}", tags=["overlays"]
)
def delete_route(
    overlay_id: UUID,
    route_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = _route(session, overlay_id, route_id, ctx)
    session.delete(row)
    session.commit()
    return {"message": "Route deleted"}

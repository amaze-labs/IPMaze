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

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    Host,
    Network,
    Overlay,
    OverlayCreate,
    OverlayMember,
    OverlayMemberCreate,
    OverlayMemberRead,
    OverlayMemberUpdate,
    OverlayRead,
    OverlayUpdate,
)
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
#  Helpers
# ---------------------------------------------------------------------

def _overlay(session: Session, overlay_id: UUID, ctx: RequestContext) -> Overlay:
    return scoped_get(session, Overlay, overlay_id, ctx, "Overlay not found")


def _check_network(session: Session, network_id: Optional[UUID], ctx: RequestContext):
    """Resolve an optional Network reference in the caller's scope."""
    if network_id is None:
        return None
    return scoped_get(
        session, Network, network_id, ctx, f"Network {network_id} not found"
    )


def _commit(session: Session, row, conflict: str):
    """Commit, turning a unique-index violation into a 409.

    Overlay names are unique per scope through partial indexes, so a
    duplicate surfaces from the database rather than a pre-check — which
    also closes the race between two concurrent creates."""
    session.add(row)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(status_code=409, detail=conflict)
    session.refresh(row)
    return row


# ---------------------------------------------------------------------
#  Overlays
# ---------------------------------------------------------------------

@router.post(
    "/api/overlays", status_code=201, response_model=OverlayRead, tags=["overlays"]
)
def create_overlay(
    overlay: OverlayCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    _check_network(session, overlay.network_id, ctx)

    row = Overlay(
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **overlay.model_dump(),
    )
    return _commit(session, row, f"An overlay named '{overlay.name}' already exists")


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
    if "network_id" in data:
        _check_network(session, data["network_id"], ctx)

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(session, row, f"An overlay named '{row.name}' already exists")


@router.delete("/api/overlays/{overlay_id}", tags=["overlays"])
def delete_overlay(
    overlay_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Delete an overlay. Members and routes cascade with it; its Network
    does NOT — that is an ordinary Network the operator may still use."""
    require_write(ctx)
    row = _overlay(session, overlay_id, ctx)
    session.delete(row)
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
    row = scoped_get(session, OverlayMember, member_id, ctx, "Member not found")
    if row.overlay_id != overlay_id:
        raise HTTPException(status_code=404, detail="Member not found")
    return row


def _validate_member(
    session: Session,
    overlay: Overlay,
    host_id: Optional[UUID],
    is_router: bool,
    overlay_ip: Optional[str],
    ctx: RequestContext,
):
    """Invariants shared by member create and update.

    - a router must have a Host: it advertises a Site's subnets, so it is
      infrastructure the operator has on file, not a roaming device.
    - `overlay_ip` is only legal when the overlay owns no Network. With a
      Network, the address lives on an Interface there and having it in
      two places would let them drift.
    """
    if host_id is not None:
        scoped_get(session, Host, host_id, ctx, f"Host {host_id} not found")
    if is_router and host_id is None:
        raise HTTPException(
            status_code=422,
            detail="A router member must reference a host",
        )
    if overlay_ip is not None and overlay.network_id is not None:
        raise HTTPException(
            status_code=422,
            detail=(
                "This overlay owns a network; put the address on the "
                "member's interface on that network, not on overlay_ip"
            ),
        )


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
        session, overlay, member.host_id, member.is_router, member.overlay_ip, ctx
    )

    row = OverlayMember(
        overlay_id=overlay_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **member.model_dump(),
    )
    return _commit(session, row, "That host is already a member of this overlay")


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
        data.get("is_router", row.is_router),
        data.get("overlay_ip", row.overlay_ip),
        ctx,
    )

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(session, row, "That host is already a member of this overlay")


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

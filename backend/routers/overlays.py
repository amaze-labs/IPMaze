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
    Network,
    Overlay,
    OverlayCreate,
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

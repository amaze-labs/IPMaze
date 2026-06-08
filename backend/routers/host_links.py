"""
Host-to-host physical links (#74): a cable directly between two host
interfaces, with no appliance in the path — e.g. a Ceph replication link or a
hypervisor cross-connect.

Modeled in its own `host_link` table (appliance cabling stays in
`appliance_link`, untouched). Scope & ownership follow the shared rules in
routers/_scope.py: reads via `scope_list`, single rows via `scoped_get`,
writes call `require_write(ctx)` and stamp `owner_fields(ctx)` + `tenant_id`.

"Cabled at most once" now spans BOTH tables: an interface that is an endpoint
of any appliance_link (peer_interface_id) or any host_link (interface_a/b) is
considered cabled. The appliance router enforces the same via its own
`_interface_is_linked` (which also checks host_link).
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_
from sqlmodel import Session, select

from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    ApplianceLink,
    HostLink,
    HostLinkCreate,
    HostLinkRead,
    Interface,
)
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)], tags=["host-links"])


def _interface_cabled(
    session: Session,
    interface_id: UUID,
    exclude_host_link_id: UUID | None = None,
) -> bool:
    """True if `interface_id` is already an endpoint of ANY cable — an
    appliance link (as the host peer) or a host-to-host link. `exclude_*`
    skips a specific host_link row (unused today; kept for symmetry)."""
    appliance_cabled = (
        session.exec(
            select(ApplianceLink).where(
                ApplianceLink.peer_interface_id == interface_id
            )
        ).first()
        is not None
    )
    if appliance_cabled:
        return True

    stmt = select(HostLink).where(
        or_(
            HostLink.interface_a_id == interface_id,
            HostLink.interface_b_id == interface_id,
        )
    )
    if exclude_host_link_id is not None:
        stmt = stmt.where(HostLink.id != exclude_host_link_id)
    return session.exec(stmt).first() is not None


def _canonical_pair(x: UUID, y: UUID) -> tuple[UUID, UUID]:
    """Store the two endpoints with interface_a_id < interface_b_id (string
    order) so the unique pair constraint is meaningful and (a,b)/(b,a) can't
    both exist."""
    return (x, y) if str(x) < str(y) else (y, x)


@router.post(
    "/api/interfaces/{interface_id}/link",
    response_model=HostLinkRead,
    tags=["host-links"],
)
def create_host_link(
    interface_id: UUID,
    payload: HostLinkCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Cable the path interface directly to another host interface. Each
    endpoint is cabled at most once (across appliance_link and host_link)."""
    require_write(ctx)
    iface = scoped_get(session, Interface, interface_id, ctx, "Interface not found")
    peer = scoped_get(
        session, Interface, payload.peer_interface_id, ctx, "Peer interface not found"
    )

    if iface.id == peer.id:
        raise HTTPException(
            status_code=422, detail="An interface cannot be linked to itself"
        )

    if _interface_cabled(session, iface.id):
        raise HTTPException(
            status_code=409, detail="This interface is already connected"
        )
    if _interface_cabled(session, peer.id):
        raise HTTPException(
            status_code=409, detail="The peer interface is already connected"
        )

    a_id, b_id = _canonical_pair(iface.id, peer.id)
    link = HostLink(
        interface_a_id=a_id,
        interface_b_id=b_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(link)
    session.commit()
    session.refresh(link)
    return link


@router.delete(
    "/api/interfaces/{interface_id}/link",
    tags=["host-links"],
)
def delete_host_link(
    interface_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Remove the host-to-host link where this interface is an endpoint.

    Only host-host links are removed here. An appliance-to-host link is
    removed from the appliance side (DELETE .../ports/{port_id}/link) — the
    two delete paths are intentionally separate."""
    require_write(ctx)
    iface = scoped_get(session, Interface, interface_id, ctx, "Interface not found")

    link = session.exec(
        scope_list(select(HostLink), HostLink, ctx).where(
            or_(
                HostLink.interface_a_id == iface.id,
                HostLink.interface_b_id == iface.id,
            )
        )
    ).first()
    if link is None:
        raise HTTPException(
            status_code=404, detail="This interface is not connected to another host"
        )

    session.delete(link)
    session.commit()
    return {"message": "Link removed"}


@router.get(
    "/api/host-links",
    response_model=list[HostLinkRead],
    tags=["host-links"],
)
def read_host_links(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Flat list of every host-to-host link in scope — for the topology view
    and the "cabled" display set in the UI."""
    return session.exec(scope_list(select(HostLink), HostLink, ctx)).all()

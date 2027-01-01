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

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from api_errors import api_error
from sqlalchemy import or_
from sqlmodel import Session, select

from db_lock import hold_and_refresh, lock_rows
from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    ApplianceLink,
    Host,
    HostLink,
    HostLinkCreate,
    HostLinkRead,
    HostParent,
    Interface,
    InterfaceBridge,
    InterfaceBridgeCreate,
    InterfaceBridgeRead,
    PathRead,
    PathWrite,
)
from routers._iface_wifi import interface_on_wifi
from routers._in_line import cable_of_interface, load_path, read_path, set_path
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)], tags=["host-links"])


def _interface_cabled(
    session: Session,
    interface_id: UUID,
    exclude_host_link_id: UUID | None = None,
) -> bool:
    """True if `interface_id` is already an endpoint of ANY cable — an
    appliance link (as the host peer) or a host-to-host link. `exclude_*`
    skips a specific host_link row (unused today; kept for symmetry). An
    interface on a Wi-Fi is connected too (#204)."""
    if interface_on_wifi(session, interface_id):
        return True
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
    "/api/interfaces/{interface_id}/link", status_code=201,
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
    endpoint is cabled at most once (across appliance_link and host_link).
    `path`: the in-line devices the cable passes through (#749), in order from
    this interface outwards."""
    require_write(ctx)
    iface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")
    peer = scoped_get(
        session, Interface, payload.peer_interface_id, ctx, "peer_interface_not_found"
    )

    if iface.id == peer.id:
        raise api_error("interface_link_to_self")

    # Held before the check: another cable or a Wi-Fi may be on its way to one
    # of them (#726).
    lock_rows(session, Interface, Interface.id.in_([iface.id, peer.id]))
    session.expire_all()
    iface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")
    peer = scoped_get(
        session, Interface, payload.peer_interface_id, ctx, "peer_interface_not_found"
    )
    if _interface_cabled(session, iface.id):
        raise api_error("interface_already_connected")
    if _interface_cabled(session, peer.id):
        raise api_error("peer_interface_already_connected")

    a_id, b_id = _canonical_pair(iface.id, peer.id)
    link = HostLink(
        interface_a_id=a_id,
        interface_b_id=b_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(link)
    if payload.path:
        set_path(session, ctx, link, payload.path, turned=a_id != iface.id)
    session.commit()
    session.refresh(link)
    return link


@router.put("/api/interfaces/{interface_id}/link/path", response_model=PathRead, tags=["host-links"])
def set_interface_link_path(
    interface_id: UUID,
    payload: PathWrite,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Replace what the cable in this interface passes through (#749), in order
    from this interface outwards; an empty list is no path. Either kind of
    cable: to another interface or to an appliance's port."""
    require_write(ctx)
    interface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")
    found = cable_of_interface(session, ctx, interface.id)
    if found is None:
        raise api_error("interface_not_cabled")
    cable, turned = found
    hold_and_refresh(session, cable)
    set_path(session, ctx, cable, payload.path, turned=turned)
    session.commit()
    return PathRead(path=read_path(load_path(session, cable, turned=turned)))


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
    iface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")

    link = session.exec(
        scope_list(select(HostLink), HostLink, ctx).where(
            or_(
                HostLink.interface_a_id == iface.id,
                HostLink.interface_b_id == iface.id,
            )
        )
    ).first()
    if link is None:
        raise api_error("interface_not_linked")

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
    host_id: Optional[UUID] = None,
):
    """Flat list of every host-to-host link in scope, or of one host's — for
    the topology view and the "cabled" display set in the UI."""
    statement = scope_list(select(HostLink), HostLink, ctx)
    if host_id is not None:
        own = select(Interface.id).where(Interface.host_id == host_id)
        statement = statement.where(or_(HostLink.interface_a_id.in_(own), HostLink.interface_b_id.in_(own)))
    return session.exec(statement).all()


# =====================================================================
# Interface→bridge attachments (HA VM placement, #75)
#
# A VM interface attaches to a "virtual bridge" — an interface on one of the
# VM's eligible parent (hypervisor) nodes (#69's host_parent set). MANY-TO-MANY
# and EXEMPT from the cabled-once rule above: a VM interface attaches to a
# bridge on each parent node, and a bridge carries many VM interfaces.
# =====================================================================


@router.post(
    "/api/interfaces/{vm_interface_id}/bridge", status_code=201,
    response_model=InterfaceBridgeRead,
    tags=["host-links"],
)
def attach_bridge(
    vm_interface_id: UUID,
    payload: InterfaceBridgeCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Attach a VM interface to a bridge interface on one of the VM's parent
    nodes. Many attachments per interface are allowed (no cabled-once check)."""
    require_write(ctx)
    vm_iface = scoped_get(
        session, Interface, vm_interface_id, ctx, "interface_not_found"
    )
    bridge_iface = scoped_get(
        session, Interface, payload.bridge_interface_id, ctx,
        "bridge_interface_not_found",
    )

    if vm_iface.id == bridge_iface.id:
        raise api_error("attach_to_self")
    # Held before the checks: the VM may be on its way off that node (#726).
    # Neither interface leaves a host that is held; one that left it before is
    # looked up again where it is now.
    while True:
        held = {vm_iface.host_id, bridge_iface.host_id}
        lock_rows(session, Host, Host.id.in_(held))
        session.expire_all()
        vm_iface = scoped_get(session, Interface, vm_interface_id, ctx, "interface_not_found")
        bridge_iface = scoped_get(
            session, Interface, payload.bridge_interface_id, ctx, "bridge_interface_not_found"
        )
        if {vm_iface.host_id, bridge_iface.host_id} == held:
            break
        session.rollback()
    if vm_iface.host_id == bridge_iface.host_id:
        raise api_error("bridge_same_host")

    vm_host = scoped_get(session, Host, vm_iface.host_id, ctx, "host_not_found")
    if vm_host.kind != "virtual":
        raise api_error("attach_requires_vm")

    # The bridge's host must be one of the VM's eligible parent nodes (#69).
    is_parent = (
        session.exec(
            select(HostParent).where(
                HostParent.vm_host_id == vm_host.id,
                HostParent.parent_host_id == bridge_iface.host_id,
            )
        ).first()
        is not None
    )
    if not is_parent:
        raise api_error("bridge_not_on_parent")

    # Many-to-many, but the SAME (vm_iface, bridge) pair only once.
    existing = session.exec(
        select(InterfaceBridge).where(
            InterfaceBridge.vm_interface_id == vm_iface.id,
            InterfaceBridge.bridge_interface_id == bridge_iface.id,
        )
    ).first()
    if existing is not None:
        raise api_error("already_attached")

    bridge = InterfaceBridge(
        vm_interface_id=vm_iface.id,
        bridge_interface_id=bridge_iface.id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(bridge)
    session.commit()
    session.refresh(bridge)
    return bridge


@router.delete(
    "/api/interfaces/{vm_interface_id}/bridge/{bridge_interface_id}",
    tags=["host-links"],
)
def detach_bridge(
    vm_interface_id: UUID,
    bridge_interface_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Remove one VM-interface→bridge attachment."""
    require_write(ctx)
    row = session.exec(
        scope_list(select(InterfaceBridge), InterfaceBridge, ctx).where(
            InterfaceBridge.vm_interface_id == vm_interface_id,
            InterfaceBridge.bridge_interface_id == bridge_interface_id,
        )
    ).first()
    if row is None:
        raise api_error("attachment_not_found")

    session.delete(row)
    session.commit()
    return {"message": "Bridge detached"}


@router.get(
    "/api/interface-bridges",
    response_model=list[InterfaceBridgeRead],
    tags=["host-links"],
)
def read_interface_bridges(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    host_id: Optional[UUID] = None,
):
    """Flat list of every interface→bridge attachment in scope, or of one
    host's, at either end — for the topology view and the connect UI."""
    statement = scope_list(select(InterfaceBridge), InterfaceBridge, ctx)
    if host_id is not None:
        own = select(Interface.id).where(Interface.host_id == host_id)
        statement = statement.where(
            or_(InterfaceBridge.vm_interface_id.in_(own), InterfaceBridge.bridge_interface_id.in_(own))
        )
    return session.exec(statement).all()

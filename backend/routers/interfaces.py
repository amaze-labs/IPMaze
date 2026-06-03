from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import (
    Interface,
    InterfaceCreate,
    InterfaceRead,
    InterfaceUpdate,
    Network,
    Host,
    find_ip_collision_in_network,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._ip_validation import validate_ip_in_network
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/interfaces", response_model=InterfaceRead, tags=["interfaces"])
def create_interface(
    interface: InterfaceCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    # Both the network and the host must live in the caller's current scope.
    network = scoped_get(
        session, Network, interface.network_id, ctx, "Network not found"
    )
    scoped_get(session, Host, interface.host_id, ctx, "Host not found")
    validate_ip_in_network(interface.ip, network)
    # Cross-table uniqueness: the IP must be free against BOTH the
    # interface table (DB-level constraint catches same-table collisions)
    # AND the vip table (no DB constraint can span tables). The lookup is
    # keyed on network_id, which is already scope-verified above, so it
    # only ever sees rows from this scope.
    collision = find_ip_collision_in_network(
        session, interface.network_id, interface.ip
    )
    if collision:
        raise HTTPException(status_code=409, detail=collision)

    db_interface = Interface(
        **interface.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_interface)
    session.commit()
    session.refresh(db_interface)
    return db_interface


@router.put("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def update_interface(
    interface_id: UUID,
    interface: InterfaceUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    interface_db = scoped_get(
        session, Interface, interface_id, ctx, "Interface not found"
    )

    update_data = interface.model_dump(exclude_unset=True)

    if "host_id" in update_data:
        scoped_get(session, Host, update_data["host_id"], ctx, "Host not found")

    final_network_id = update_data.get("network_id", interface_db.network_id)
    final_ip = update_data.get("ip", interface_db.ip)
    network = scoped_get(session, Network, final_network_id, ctx, "Network not found")
    validate_ip_in_network(final_ip, network)
    # Re-check cross-table uniqueness on the resulting (network, ip) pair,
    # excluding the row we are about to update.
    if (
        final_network_id != interface_db.network_id
        or final_ip != interface_db.ip
    ):
        collision = find_ip_collision_in_network(
            session,
            final_network_id,
            final_ip,
            exclude_interface_id=interface_db.id,
        )
        if collision:
            raise HTTPException(status_code=409, detail=collision)

    for key, value in update_data.items():
        setattr(interface_db, key, value)

    session.add(interface_db)
    session.commit()
    session.refresh(interface_db)
    return interface_db


@router.get("/api/interfaces", response_model=list[InterfaceRead], tags=["interfaces"])
def read_interfaces(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Interface), Interface, ctx)
    return session.exec(statement).all()


@router.get("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def read_interface(
    interface_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Interface, interface_id, ctx, "Interface not found")


@router.delete("/api/interfaces/{interface_id}", tags=["interfaces"])
def delete_interface(
    interface_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    interface_db = scoped_get(
        session, Interface, interface_id, ctx, "Interface not found"
    )

    session.delete(interface_db)
    session.commit()
    return {"message": "Interface deleted"}

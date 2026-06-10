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
    scoped_get(session, Host, interface.host_id, ctx, "Host not found")

    # The network is optional. With no network there is no subnet to validate
    # or de-duplicate against, so an IP is meaningless — reject it (422).
    if interface.network_id is None:
        if interface.ip is not None:
            raise HTTPException(
                status_code=422, detail="An IP requires a network"
            )
    else:
        # The network must live in the caller's current scope.
        network = scoped_get(
            session, Network, interface.network_id, ctx, "Network not found"
        )
        # An IP-less interface (e.g. a physical NIC used only as a
        # bridge/uplink) skips all IP validation and uniqueness checks —
        # SQLite treats NULL ip as distinct, so multiple IP-less interfaces
        # per network are allowed.
        if interface.ip is not None:
            validate_ip_in_network(interface.ip, network)
            # Cross-table uniqueness: the IP must be free against BOTH the
            # interface table (DB-level constraint catches same-table
            # collisions) AND the vip table (no DB constraint can span
            # tables). The lookup is keyed on network_id, which is already
            # scope-verified above, so it only ever sees rows from this scope.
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

    if final_network_id is None:
        # No network ⇒ no IP. There's nothing to validate against.
        if final_ip is not None:
            raise HTTPException(
                status_code=422, detail="An IP requires a network"
            )
    else:
        network = scoped_get(
            session, Network, final_network_id, ctx, "Network not found"
        )
        # Only validate / check collisions when the resulting interface
        # actually has an IP. A None final_ip (cleared, or never set) is
        # always allowed and must never be passed to find_ip_collision.
        if final_ip is not None:
            validate_ip_in_network(final_ip, network)
            # Re-check cross-table uniqueness on the resulting (network, ip)
            # pair, excluding the row we are about to update.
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

    # Intra-host bridge pointer (vmbr0 → vlan69): the target must be another
    # interface ON THE SAME HOST, and following the chain must not loop back.
    # Null detaches; omitted leaves the pointer untouched.
    if (
        "bridged_to_interface_id" in update_data
        and update_data["bridged_to_interface_id"] is not None
    ):
        target_id = update_data["bridged_to_interface_id"]
        if target_id == interface_db.id:
            raise HTTPException(
                status_code=422,
                detail="An interface cannot be bridged to itself",
            )
        target = scoped_get(
            session, Interface, target_id, ctx, "Bridge target interface not found"
        )
        final_host_id = update_data.get("host_id", interface_db.host_id)
        if target.host_id != final_host_id:
            raise HTTPException(
                status_code=422,
                detail="An interface can only be bridged to another interface on the same host",
            )
        # Cycle walk: the NEW edge is self → target, so start from the target
        # and follow existing pointers; reaching self (or any visited node)
        # would close a loop. Also caps absurdly deep chains.
        visited = {interface_db.id}
        cursor: Interface | None = target
        for _ in range(32):
            if cursor is None:
                break
            if cursor.id in visited:
                raise HTTPException(
                    status_code=422,
                    detail="Bridge chain would form a cycle",
                )
            visited.add(cursor.id)
            if cursor.bridged_to_interface_id is None:
                break
            cursor = session.get(Interface, cursor.bridged_to_interface_id)
        else:
            raise HTTPException(
                status_code=422, detail="Bridge chain exceeds 32 hops"
            )

    # Moving the interface to another host invalidates same-host bridge
    # pointers: clear ours (unless an explicit one was just validated against
    # the new host above) and detach any interface bridged to this one.
    if (
        "host_id" in update_data
        and update_data["host_id"] != interface_db.host_id
    ):
        if "bridged_to_interface_id" not in update_data:
            interface_db.bridged_to_interface_id = None
        for r in session.exec(
            select(Interface).where(
                Interface.bridged_to_interface_id == interface_db.id
            )
        ).all():
            r.bridged_to_interface_id = None
            session.add(r)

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

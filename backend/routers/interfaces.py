from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import (
    Bond,
    Interface,
    InterfaceCreate,
    InterfaceRead,
    InterfaceUpdate,
    Host,
    HostInterfaceOrder,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._iface_order import interface_sort_key
from routers._iface_wifi import validate_interface_wifi
from routers._ip_validation import validate_interface_placement
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/interfaces", status_code=201, response_model=InterfaceRead, tags=["interfaces"])
def create_interface(
    interface: InterfaceCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    scoped_get(session, Host, interface.host_id, ctx, "Host not found")

    # Network optional; no network ⇒ no IP; with an IP: subnet + reserved
    # address checks and cross-table uniqueness. Shared with the bonds
    # router (a bond's device interface obeys the same rules).
    validate_interface_placement(
        session, ctx, interface.network_id, interface.ip,
        addressing=interface.addressing,
    )
    validate_interface_wifi(
        session, ctx, interface_id=None, host_id=interface.host_id,
        network_id=interface.network_id, wifi_id=interface.wifi_id,
        wifi_ap_id=interface.wifi_ap_id,
    )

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

    # A bond's device interface (bond0) stays on the bond's host, and its
    # name IS the bond's name — renaming one renames the other so the pair
    # never drifts apart.
    if interface_db.represents_bond_id is not None:
        if (
            "host_id" in update_data
            and update_data["host_id"] != interface_db.host_id
        ):
            raise HTTPException(
                status_code=422,
                detail="This interface is a bond's device and stays on the bond's host",
            )
        if "name" in update_data and update_data["name"] != interface_db.name:
            bond = session.get(Bond, interface_db.represents_bond_id)
            if bond is not None:
                bond.name = update_data["name"]
                session.add(bond)

    final_network_id = update_data.get("network_id", interface_db.network_id)
    final_ip = update_data.get("ip", interface_db.ip)
    # Addressing follows the IP when the caller doesn't state one, so a client
    # written before the field still produces coherent rows: setting an
    # address on an addressless NIC makes it static, clearing a static one's
    # address makes it addressless. A `dhcp` row is never re-inferred — moving
    # it off DHCP is a decision, not a side effect, and trying to give it a
    # static IP is refused below.
    final_addressing = update_data.get("addressing", interface_db.addressing)
    if "addressing" not in update_data and "ip" in update_data:
        if final_ip is not None and interface_db.addressing == "none":
            final_addressing = "static"
        elif final_ip is None and interface_db.addressing == "static":
            final_addressing = "none"
        update_data["addressing"] = final_addressing
    # Same rules as create, excluding this row from the collision check so
    # an unchanged (network, ip) never collides with itself.
    validate_interface_placement(
        session, ctx, final_network_id, final_ip,
        exclude_interface_id=interface_db.id,
        addressing=final_addressing,
    )
    # The wireless connection (#204) holds against the final row: a network
    # or host change can break it as surely as a new Wi-Fi can.
    validate_interface_wifi(
        session, ctx, interface_id=interface_db.id,
        host_id=update_data.get("host_id", interface_db.host_id),
        network_id=final_network_id,
        wifi_id=update_data.get("wifi_id", interface_db.wifi_id),
        wifi_ap_id=update_data.get("wifi_ap_id", interface_db.wifi_ap_id),
        bond_id=interface_db.bond_id,
        represents_bond_id=interface_db.represents_bond_id,
    )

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
    # Each host's interfaces in their order (#199), hosts kept together.
    return sorted(
        session.exec(statement).all(),
        key=lambda i: (str(i.host_id), *interface_sort_key(i)),
    )


@router.put(
    "/api/hosts/{host_id}/interfaces/order",
    response_model=list[InterfaceRead],
    tags=["interfaces"],
)
def order_host_interfaces(
    host_id: UUID,
    payload: HostInterfaceOrder,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Put a host's interfaces in this order (#199): `interface_ids` must be
    exactly the host's interfaces, each once — a partial list would leave
    the rest's place undefined. An action, so 200."""
    require_write(ctx)
    scoped_get(session, Host, host_id, ctx, "Host not found")
    rows = session.exec(
        scope_list(select(Interface), Interface, ctx).where(Interface.host_id == host_id)
    ).all()
    by_id = {i.id: i for i in rows}
    ids = payload.interface_ids
    if len(set(ids)) != len(ids) or set(ids) != set(by_id):
        raise HTTPException(
            status_code=422,
            detail="interface_ids must list every interface of this host exactly once",
        )
    for position, iid in enumerate(ids):
        iface = by_id[iid]
        if iface.position != position:
            iface.position = position
            session.add(iface)
    session.commit()
    return [by_id[i] for i in ids]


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
    # The device row of a bond lives and dies with the bond.
    if interface_db.represents_bond_id is not None:
        raise HTTPException(
            status_code=409,
            detail="This interface is a bond's device — remove the bond instead",
        )

    session.delete(interface_db)
    session.commit()
    return {"message": "Interface deleted"}

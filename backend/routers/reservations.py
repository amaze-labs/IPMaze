"""CRUD on IpReservation (#246): one address on one network kept for later,
with a note.

Created like any address (inside the subnet, not network / broadcast, not
the gateway, not owned, not already reserved). Used space everywhere an
owner's address is: `load_used_ips` and both bulk usage loaders count it,
the addresses read model draws it. The owner that later takes the address
consumes it (`consume_reservation` in `_ip_validation.py`); the only edit
is the note — to move a reservation, delete it and make another.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from api_errors import api_error
from dependencies import RequestContext, get_context, get_session, require_write
from models import (
    IpReservation,
    IpReservationCreate,
    IpReservationRead,
    IpReservationUpdate,
    Network,
    find_ip_collision_in_network,
)
from routers._ip_validation import validate_ip_in_network
from routers._mesh import refuse_mesh_network
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/reservations", status_code=201, response_model=IpReservationRead, tags=["reservations"])
def create_reservation(
    body: IpReservationCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Hold an address of a network with a note and no owner: `next-ip` skips
    it and the network's addresses list it. 409 when something already holds
    the address."""
    require_write(ctx)
    network = scoped_get(session, Network, body.network_id, ctx, "network_not_found")
    refuse_mesh_network(network)
    validate_ip_in_network(body.ip, network)
    collision = find_ip_collision_in_network(session, body.network_id, body.ip)
    if collision:
        raise collision
    if session.exec(
        select(IpReservation).where(IpReservation.network_id == body.network_id, IpReservation.ip == body.ip)
    ).first():
        raise api_error("ip_already_reserved", ip=body.ip)
    row = IpReservation(**body.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx))
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


@router.get("/api/reservations", response_model=list[IpReservationRead], tags=["reservations"])
def read_reservations(
    network_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    stmt = scope_list(select(IpReservation), IpReservation, ctx)
    if network_id is not None:
        stmt = stmt.where(IpReservation.network_id == network_id)
    return session.exec(stmt).all()


@router.put("/api/reservations/{reservation_id}", response_model=IpReservationRead, tags=["reservations"])
def update_reservation(
    reservation_id: UUID,
    body: IpReservationUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = scoped_get(session, IpReservation, reservation_id, ctx, "reservation_not_found")
    row.note = body.note
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


@router.delete("/api/reservations/{reservation_id}", tags=["reservations"])
def delete_reservation(
    reservation_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = scoped_get(session, IpReservation, reservation_id, ctx, "reservation_not_found")
    session.delete(row)
    session.commit()
    return {"message": "Reservation deleted"}

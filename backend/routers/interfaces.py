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
    assert_ip_in_subnet,
    find_ip_collision_in_network,
)
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _get_owned_network(session: Session, network_id: UUID, user_id: UUID) -> Network:
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")
    return network_db


def _get_owned_host(session: Session, host_id: UUID, user_id: UUID) -> Host:
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")
    return host_db


def _validate_ip_in_network(ip: str, network: Network) -> None:
    try:
        assert_ip_in_subnet(ip, network.subnet)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/api/interfaces", response_model=InterfaceRead, tags=["interfaces"])
def create_interface(
    interface: InterfaceCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    network = _get_owned_network(session, interface.network_id, user_id)
    _get_owned_host(session, interface.host_id, user_id)
    _validate_ip_in_network(interface.ip, network)
    # Cross-table uniqueness: the IP must be free against BOTH the
    # interface table (DB-level constraint catches same-table collisions)
    # AND the vip table (no DB constraint can span tables).
    collision = find_ip_collision_in_network(
        session, interface.network_id, interface.ip
    )
    if collision:
        raise HTTPException(status_code=409, detail=collision)

    db_interface = Interface(**interface.model_dump(), user_id=user_id)
    session.add(db_interface)
    session.commit()
    session.refresh(db_interface)
    return db_interface


@router.put("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def update_interface(
    interface_id: UUID,
    interface: InterfaceUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = interface.model_dump(exclude_unset=True)

    if "host_id" in update_data:
        _get_owned_host(session, update_data["host_id"], user_id)

    final_network_id = update_data.get("network_id", interface_db.network_id)
    final_ip = update_data.get("ip", interface_db.ip)
    network = _get_owned_network(session, final_network_id, user_id)
    _validate_ip_in_network(final_ip, network)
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
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Interface).where(Interface.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def read_interface(
    interface_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return interface_db


@router.delete("/api/interfaces/{interface_id}", tags=["interfaces"])
def delete_interface(
    interface_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(interface_db)
    session.commit()
    return {"message": "Interface deleted"}

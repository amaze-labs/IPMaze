from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import (
    Interface,
    InterfaceCreate,
    InterfaceRead,
    InterfaceUpdate,
    Network,
    Host,
)
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _check_network_ownership(session: Session, network_id: int, user_id: int):
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


def _check_host_ownership(session: Session, host_id: int, user_id: int):
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


@router.post("/api/interfaces", response_model=InterfaceRead, tags=["interfaces"])
def create_interface(
    interface: InterfaceCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    _check_network_ownership(session, interface.network_id, user_id)
    _check_host_ownership(session, interface.host_id, user_id)

    db_interface = Interface(**interface.model_dump(), user_id=user_id)
    session.add(db_interface)
    session.commit()
    session.refresh(db_interface)
    return db_interface


@router.put("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def update_interface(
    interface_id: int,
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

    if "network_id" in update_data:
        _check_network_ownership(session, update_data["network_id"], user_id)
    if "host_id" in update_data:
        _check_host_ownership(session, update_data["host_id"], user_id)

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
    interface_id: int,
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
    interface_id: int,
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

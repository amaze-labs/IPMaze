from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Interface, Network, Host
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/interfaces", response_model=Interface, tags=["interfaces"])
def create_interface(interface: Interface, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Interface: 
    interface.user_id = user_data['user_id']
    network_db = session.get(Network, interface.network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    host_db = session.get(Host, interface.host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    interface.validate_ip(interface.ip)
    interface.validate_mac(interface.mac)
    session.add(interface)
    session.commit()
    session.refresh(interface)
    return interface

@router.put("/api/interfaces/{interface_id}", response_model=Interface, tags=["interfaces"])
def update_interface(interface_id: int, interface: Interface, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Interface:
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    interface_data = interface.dict(exclude_unset=True)
    if "id" in interface_data:
        interface_data.pop("id")
    for key, value in interface_data.items():
        setattr(interface_db, key, value)
    network_db = session.get(Network, interface.network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    host_db = session.get(Host, interface.network_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    interface.validate_ip(interface.ip)
    interface.validate_mac(interface.mac)
    session.add(interface_db)
    session.commit()
    session.refresh(interface_db)
    return interface_db

@router.get("/api/interfaces", tags=["interfaces"])
def read_interfaces(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Interface]:
    statement = select(Interface).where(Interface.user_id == user_data['user_id'])
    interfaces_db = session.exec(statement).all()
    return interfaces_db

@router.get("/api/interfaces/{interface_id}", tags=["interfaces"])
def read_interface(interface_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Interface:
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return interface_db

@router.delete("/api/interfaces/{interface_id}", tags=["interfaces"])
def delete_interface(interface_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(interface_db)
    session.commit()
    return {"message": "Interface deleted"}
from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Interface, Network, Host
from dependencies import get_session, verify_jwt

# Define a router for handling interface-related API endpoints
router = APIRouter(dependencies=[Depends(verify_jwt)])

# Endpoint to create a new interface
@router.post("/api/interfaces", response_model=Interface, tags=["interfaces"])
def create_interface(interface: Interface, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Interface: 
    # Assign the user ID from the JWT to the interface
    interface.user_id = user_data['user_id']
    
    # Validate the associated network
    network_db = session.get(Network, interface.network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate the associated host
    host_db = session.get(Host, interface.host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate IP and MAC address formats
    interface.validate_ip(interface.ip)
    interface.validate_mac(interface.mac)
    
    # Add and save the new interface to the database
    session.add(interface)
    session.commit()
    session.refresh(interface)
    return interface

# Endpoint to update an existing interface
@router.put("/api/interfaces/{interface_id}", response_model=Interface, tags=["interfaces"])
def update_interface(interface_id: int, interface: Interface, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Interface:
    # Fetch the interface to be updated
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update only the provided fields
    interface_data = interface.dict(exclude_unset=True)
    if "id" in interface_data:
        interface_data.pop("id")
    for key, value in interface_data.items():
        setattr(interface_db, key, value)
    
    # Validate the associated network
    network_db = session.get(Network, interface.network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate the associated host
    host_db = session.get(Host, interface.network_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate IP and MAC address formats
    interface.validate_ip(interface.ip)
    interface.validate_mac(interface.mac)
    session.add(interface_db)
    session.commit()
    session.refresh(interface_db)
    return interface_db

# Endpoint to retrieve all interfaces for the authenticated user
@router.get("/api/interfaces", tags=["interfaces"])
def read_interfaces(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Interface]:
    # Query interfaces belonging to the user
    statement = select(Interface).where(Interface.user_id == user_data['user_id'])
    interfaces_db = session.exec(statement).all()
    return interfaces_db

# Endpoint to retrieve a specific interface by ID
@router.get("/api/interfaces/{interface_id}", tags=["interfaces"])
def read_interface(interface_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Interface:
    # Fetch the interface and validate ownership
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return interface_db

# Endpoint to delete an interface by ID
@router.delete("/api/interfaces/{interface_id}", tags=["interfaces"])
def delete_interface(interface_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    # Fetch the interface and validate ownership
    interface_db = session.get(Interface, interface_id)
    if not interface_db:
        raise HTTPException(status_code=404, detail="Interface not found")
    if interface_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Delete the interface from the database
    session.delete(interface_db)
    session.commit()
    return {"message": "Interface deleted"}
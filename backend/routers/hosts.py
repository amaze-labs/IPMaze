from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Host, Label
from dependencies import get_session, verify_jwt

# Define a router for host-related endpoints, with JWT verification as a dependency
router = APIRouter(dependencies=[Depends(verify_jwt)])

# Endpoint to create a new host
@router.post("/api/hosts", response_model=Host, tags=["hosts"])
def create_host(host: Host, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Host:
    # Assign the user ID from the JWT to the host
    host.user_id = user_data['user_id']
    
    # Validate the associated label
    label_db = session.get(Label, host.label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Add and save the host to the database
    session.add(host)
    session.commit()
    session.refresh(host)
    return host

# Endpoint to update an existing host
@router.put("/api/hosts/{host_id}", response_model=Host, tags=["hosts"])
def update_host(host_id: int, host: Host, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Host:
    # Fetch the host from the database
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update the host's attributes
    host_data = host.dict(exclude_unset=True)
    if "id" in host_data:
        host_data.pop("id")
    for key, value in host_data.items():
        setattr(host_db, key, value)
    
    # Validate the associated label
    label_db = session.get(Label, host.label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Save the updated host to the database
    session.add(host_db)
    session.commit()
    session.refresh(host_db)
    return host_db

# Endpoint to retrieve all hosts for the authenticated user
@router.get("/api/hosts", tags=["hosts"])
def read_hosts(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Host]:
    # Query the database for hosts belonging to the user
    statement = select(Host).where(Host.user_id == user_data['user_id'])
    hosts_db = session.exec(statement).all()
    return hosts_db

# Endpoint to retrieve a specific host by ID
@router.get("/api/hosts/{host_id}", tags=["hosts"])
def read_host(host_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Host:
    # Fetch the host from the database
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return host_db

# Endpoint to delete a specific host by ID
@router.delete("/api/hosts/{host_id}", tags=["hosts"])
def delete_host(host_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    # Fetch the host from the database
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Delete the host from the database
    session.delete(host_db)
    session.commit()
    return {"message": "Host deleted"}

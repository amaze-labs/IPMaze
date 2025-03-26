from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Host, Label
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/hosts", response_model=Host, tags=["hosts"])
def create_host(host: Host, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Host:
    host.user_id = user_data['user_id']
    label_db = session.get(Label, host.label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.add(host)
    session.commit()
    session.refresh(host)
    return host
    
@router.put("/api/hosts/{host_id}", response_model=Host, tags=["hosts"])
def update_host(host_id: int, host: Host, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Host:
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    host_data = host.dict(exclude_unset=True)
    if "id" in host_data:
        host_data.pop("id")
    for key, value in host_data.items():
        setattr(host_db, key, value)
    label_db = session.get(Label, host.label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.add(host_db)
    session.commit()
    session.refresh(host_db)
    return host_db

@router.get("/api/hosts", tags=["hosts"])
def read_hosts(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Host]:
    statement = select(Host).where(Host.user_id == user_data['user_id'])
    hosts_db = session.exec(statement).all()
    return hosts_db

@router.get("/api/hosts/{host_id}", tags=["hosts"])
def read_host(host_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Host:
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return host_db

@router.delete("/api/hosts/{host_id}", tags=["hosts"])
def delete_host(host_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(host_db)
    session.commit()
    return {"message": "Host deleted"}
    
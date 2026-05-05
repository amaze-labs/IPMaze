from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Host, HostCreate, HostRead, HostUpdate, Label, Interface
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _check_label_ownership(session: Session, label_id: int, user_id: int):
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


@router.post("/api/hosts", response_model=HostRead, tags=["hosts"])
def create_host(
    host: HostCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    if host.label_id is not None:
        _check_label_ownership(session, host.label_id, user_id)

    db_host = Host(**host.model_dump(), user_id=user_id)
    session.add(db_host)
    session.commit()
    session.refresh(db_host)
    return db_host


@router.put("/api/hosts/{host_id}", response_model=HostRead, tags=["hosts"])
def update_host(
    host_id: int,
    host: HostUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = host.model_dump(exclude_unset=True)

    if "label_id" in update_data and update_data["label_id"] is not None:
        _check_label_ownership(session, update_data["label_id"], user_id)

    for key, value in update_data.items():
        setattr(host_db, key, value)

    session.add(host_db)
    session.commit()
    session.refresh(host_db)
    return host_db


@router.get("/api/hosts", response_model=list[HostRead], tags=["hosts"])
def read_hosts(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Host).where(Host.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/hosts/{host_id}", response_model=HostRead, tags=["hosts"])
def read_host(
    host_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return host_db


@router.delete("/api/hosts/{host_id}", tags=["hosts"])
def delete_host(
    host_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    # Cascade: Host -> Interface
    interfaces = session.exec(
        select(Interface).where(Interface.host_id == host_id)
    ).all()
    deleted_interfaces = 0
    for iface in interfaces:
        session.delete(iface)
        deleted_interfaces += 1

    session.delete(host_db)
    session.commit()
    return {
        "message": "Host deleted",
        "cascade": {"interfaces": deleted_interfaces},
    }

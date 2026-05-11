from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import (
    Cluster,
    Host,
    HostCreate,
    HostLabel,
    HostRead,
    HostUpdate,
    Label,
)
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _check_label_ownership(session: Session, label_id: UUID, user_id: UUID):
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(
            status_code=404, detail=f"Label {label_id} not found"
        )
    if label_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


def _check_cluster_ownership(
    session: Session, cluster_id: UUID, user_id: UUID
):
    cluster_db = session.get(Cluster, cluster_id)
    if not cluster_db:
        raise HTTPException(
            status_code=404, detail=f"Cluster {cluster_id} not found"
        )
    if cluster_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


def _label_ids_for_host(session: Session, host_id: UUID) -> list[UUID]:
    rows = session.exec(
        select(HostLabel).where(HostLabel.host_id == host_id)
    ).all()
    return [r.label_id for r in rows]


def _replace_host_labels(
    session: Session,
    host_id: UUID,
    user_id: UUID,
    label_ids: list[UUID],
):
    # Validate ownership of every label first.
    for lid in set(label_ids):
        _check_label_ownership(session, lid, user_id)
    # Remove existing associations.
    existing = session.exec(
        select(HostLabel).where(HostLabel.host_id == host_id)
    ).all()
    for r in existing:
        session.delete(r)
    # Insert new ones (deduplicated).
    for lid in set(label_ids):
        session.add(HostLabel(host_id=host_id, label_id=lid))


def _serialize_host(session: Session, host: Host) -> dict:
    return {
        "id": host.id,
        "hostname": host.hostname,
        "description": host.description,
        "kind": host.kind,
        "cluster_id": host.cluster_id,
        "user_id": host.user_id,
        "label_ids": _label_ids_for_host(session, host.id),
        "created_at": host.created_at,
        "updated_at": host.updated_at,
    }


@router.post("/api/hosts", response_model=HostRead, tags=["hosts"])
def create_host(
    host: HostCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]

    # Verify all labels exist and belong to the user before inserting anything.
    for lid in set(host.label_ids):
        _check_label_ownership(session, lid, user_id)
    if host.cluster_id is not None:
        _check_cluster_ownership(session, host.cluster_id, user_id)

    db_host = Host(
        hostname=host.hostname,
        description=host.description,
        kind=host.kind,
        cluster_id=host.cluster_id,
        user_id=user_id,
    )
    session.add(db_host)
    session.flush()  # populate db_host.id

    for lid in set(host.label_ids):
        session.add(HostLabel(host_id=db_host.id, label_id=lid))

    session.commit()
    session.refresh(db_host)
    return _serialize_host(session, db_host)


@router.put("/api/hosts/{host_id}", response_model=HostRead, tags=["hosts"])
def update_host(
    host_id: UUID,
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
    new_label_ids = update_data.pop("label_ids", None)

    # If client sent label_ids (even empty list), replace associations.
    if new_label_ids is not None:
        _replace_host_labels(session, host_id, user_id, new_label_ids)

    # If client sent cluster_id (including None to clear), validate ownership
    # when it's a real UUID. We need the `in update_data` check (not `is not
    # None`) because `null` means "detach from current cluster".
    if "cluster_id" in update_data and update_data["cluster_id"] is not None:
        _check_cluster_ownership(session, update_data["cluster_id"], user_id)

    for key, value in update_data.items():
        setattr(host_db, key, value)

    session.add(host_db)
    session.commit()
    session.refresh(host_db)
    return _serialize_host(session, host_db)


@router.get("/api/hosts", response_model=list[HostRead], tags=["hosts"])
def read_hosts(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Host).where(Host.user_id == user_data["user_id"])
    hosts = session.exec(statement).all()
    return [_serialize_host(session, h) for h in hosts]


@router.get("/api/hosts/{host_id}", response_model=HostRead, tags=["hosts"])
def read_host(
    host_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return _serialize_host(session, host_db)


@router.delete("/api/hosts/{host_id}", tags=["hosts"])
def delete_host(
    host_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """DB-level cascade removes all child Interfaces and HostLabel rows."""
    host_db = session.get(Host, host_id)
    if not host_db:
        raise HTTPException(status_code=404, detail="Host not found")
    if host_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(host_db)
    session.commit()
    return {"message": "Host deleted"}

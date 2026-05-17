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


def _validate_parent_host(
    session: Session,
    parent_host_id: UUID | None,
    self_kind: str,
    self_id: UUID | None,
    user_id: UUID,
) -> None:
    """Validate `parent_host_id` against the invariants:

      - Only a host with kind == "virtual" may have a parent.
      - The parent must exist, belong to the same user, and be kind == "physical".
      - A host cannot be its own parent.
    """
    if parent_host_id is None:
        return
    if self_kind != "virtual":
        raise HTTPException(
            status_code=422,
            detail="Only VMs (kind=virtual) can be assigned to a parent host",
        )
    if self_id is not None and parent_host_id == self_id:
        raise HTTPException(
            status_code=422,
            detail="A host cannot be its own parent",
        )
    parent_db = session.get(Host, parent_host_id)
    if not parent_db:
        raise HTTPException(
            status_code=404,
            detail=f"Parent host {parent_host_id} not found",
        )
    if parent_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")
    if parent_db.kind != "physical":
        raise HTTPException(
            status_code=422,
            detail="Parent host must be a physical host",
        )

    # Defensive cycle detection. Today's invariants (parents must be
    # physical; physical hosts cannot themselves have a parent) already
    # rule out cycles, but a future rule relaxation could re-introduce
    # the possibility — and the walk is cheap. 32-hop cap also catches
    # unintentionally deep chains.
    visited: set[UUID] = set()
    if self_id is not None:
        visited.add(self_id)
    cursor: Host | None = parent_db
    for _ in range(32):
        if cursor is None:
            break
        if cursor.id in visited:
            raise HTTPException(
                status_code=400,
                detail="Parent host chain would form a cycle",
            )
        visited.add(cursor.id)
        if cursor.parent_host_id is None:
            break
        cursor = session.get(Host, cursor.parent_host_id)
    else:
        raise HTTPException(
            status_code=400,
            detail="Parent host chain exceeds 32 hops",
        )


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


def _serialize_host(
    session: Session,
    host: Host,
    labels_by_host: dict[UUID, list[UUID]] | None = None,
) -> dict:
    """Serialize a single host. The list endpoint pre-fetches every
    host_label row in a single query and passes the resulting
    `host_id -> [label_id, ...]` map via `labels_by_host`. Single-host
    endpoints (`GET /api/hosts/{id}`, create / update return paths)
    don't bother and fall back to the per-host query — exactly one
    query each, so no N+1."""
    if labels_by_host is not None:
        label_ids = labels_by_host.get(host.id, [])
    else:
        label_ids = _label_ids_for_host(session, host.id)
    return {
        "id": host.id,
        "hostname": host.hostname,
        "description": host.description,
        "kind": host.kind,
        "cluster_id": host.cluster_id,
        "parent_host_id": host.parent_host_id,
        "user_id": host.user_id,
        "label_ids": label_ids,
        "created_at": host.created_at,
        "updated_at": host.updated_at,
    }


def _labels_by_host(
    session: Session, host_ids: list[UUID]
) -> dict[UUID, list[UUID]]:
    """Batched variant of `_label_ids_for_host` for the list endpoint.
    One IN-query, group in Python. Empty input → empty dict."""
    if not host_ids:
        return {}
    rows = session.exec(
        select(HostLabel).where(HostLabel.host_id.in_(host_ids))
    ).all()
    out: dict[UUID, list[UUID]] = {hid: [] for hid in host_ids}
    for r in rows:
        out[r.host_id].append(r.label_id)
    return out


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
    _validate_parent_host(
        session, host.parent_host_id, host.kind, None, user_id
    )

    db_host = Host(
        hostname=host.hostname,
        description=host.description,
        kind=host.kind,
        cluster_id=host.cluster_id,
        parent_host_id=host.parent_host_id,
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

    # Same pattern for parent_host_id. We validate against the EFFECTIVE
    # kind: if the client sent a new kind in the same request, use that;
    # otherwise use the kind already on the row. This handles the case
    # where a host is being flipped from physical → virtual at the same
    # time as being assigned a parent.
    if "parent_host_id" in update_data and update_data["parent_host_id"] is not None:
        effective_kind = update_data.get("kind", host_db.kind)
        _validate_parent_host(
            session,
            update_data["parent_host_id"],
            effective_kind,
            host_db.id,
            user_id,
        )

    # If the host is being flipped from virtual → physical and it had a
    # parent_host_id set, that's now incoherent. Auto-clear the parent
    # to keep the data model consistent.
    if (
        "kind" in update_data
        and update_data["kind"] == "physical"
        and host_db.parent_host_id is not None
        and "parent_host_id" not in update_data
    ):
        host_db.parent_host_id = None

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
    labels_by_host = _labels_by_host(session, [h.id for h in hosts])
    return [_serialize_host(session, h, labels_by_host) for h in hosts]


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

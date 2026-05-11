"""
CRUD on Cluster — a purely logical grouping of Hosts and/or VIPs.

Not tied to a Site or Network: cluster members can live anywhere in the
topology. Deleting a Cluster does NOT delete its members; the FK
`cluster_id` on Host and Vip is set to NULL via DB-level ondelete.

`ClusterCreate` and `ClusterUpdate` accept optional `host_ids` /
`vip_ids` lists. When provided they REPLACE the current membership: any
entity in the list has its `cluster_id` set to this cluster, any entity
currently in the cluster but not in the list has its `cluster_id`
cleared.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select

from dependencies import get_session, verify_jwt
from models import (
    Cluster,
    ClusterCreate,
    ClusterRead,
    ClusterUpdate,
    Host,
    Vip,
)

router = APIRouter(dependencies=[Depends(verify_jwt)])


# ---------------------------------------------------------------------------
#  Membership-sync helpers
# ---------------------------------------------------------------------------

def _sync_host_membership(
    session: Session,
    cluster_id: UUID,
    user_id: UUID,
    target_host_ids: list[UUID],
) -> None:
    """Make `target_host_ids` be the exact set of hosts belonging to this
    cluster. Validates ownership of every host in the target list."""
    target_set: set[UUID] = set(target_host_ids)
    for hid in target_set:
        host = session.get(Host, hid)
        if not host:
            raise HTTPException(
                status_code=404, detail=f"Host {hid} not found"
            )
        if host.user_id != user_id:
            raise HTTPException(status_code=403, detail="Forbidden")

    # Detach hosts currently in this cluster but not in the new set.
    current_members = session.exec(
        select(Host).where(Host.cluster_id == cluster_id)
    ).all()
    for h in current_members:
        if h.id not in target_set:
            h.cluster_id = None

    # Attach the new set.
    for hid in target_set:
        host = session.get(Host, hid)
        if host is not None:
            host.cluster_id = cluster_id


def _sync_vip_membership(
    session: Session,
    cluster_id: UUID,
    user_id: UUID,
    target_vip_ids: list[UUID],
) -> None:
    target_set: set[UUID] = set(target_vip_ids)
    for vid in target_set:
        vip = session.get(Vip, vid)
        if not vip:
            raise HTTPException(
                status_code=404, detail=f"VIP {vid} not found"
            )
        if vip.user_id != user_id:
            raise HTTPException(status_code=403, detail="Forbidden")

    current_members = session.exec(
        select(Vip).where(Vip.cluster_id == cluster_id)
    ).all()
    for v in current_members:
        if v.id not in target_set:
            v.cluster_id = None

    for vid in target_set:
        vip = session.get(Vip, vid)
        if vip is not None:
            vip.cluster_id = cluster_id


# ---------------------------------------------------------------------------
#  CRUD
# ---------------------------------------------------------------------------

@router.post("/api/clusters", response_model=ClusterRead, tags=["clusters"])
def create_cluster(
    cluster: ClusterCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    payload = cluster.model_dump()
    host_ids = payload.pop("host_ids", None)
    vip_ids = payload.pop("vip_ids", None)

    db_cluster = Cluster(**payload, user_id=user_id)
    session.add(db_cluster)
    session.flush()  # populate id

    if host_ids is not None:
        _sync_host_membership(session, db_cluster.id, user_id, host_ids)
    if vip_ids is not None:
        _sync_vip_membership(session, db_cluster.id, user_id, vip_ids)

    session.commit()
    session.refresh(db_cluster)
    return db_cluster


@router.put(
    "/api/clusters/{cluster_id}", response_model=ClusterRead, tags=["clusters"]
)
def update_cluster(
    cluster_id: UUID,
    cluster: ClusterUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    cluster_db = session.get(Cluster, cluster_id)
    if not cluster_db:
        raise HTTPException(status_code=404, detail="Cluster not found")
    if cluster_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = cluster.model_dump(exclude_unset=True)
    new_host_ids = update_data.pop("host_ids", None)
    new_vip_ids = update_data.pop("vip_ids", None)

    for key, value in update_data.items():
        setattr(cluster_db, key, value)

    if new_host_ids is not None:
        _sync_host_membership(session, cluster_id, user_id, new_host_ids)
    if new_vip_ids is not None:
        _sync_vip_membership(session, cluster_id, user_id, new_vip_ids)

    session.add(cluster_db)
    session.commit()
    session.refresh(cluster_db)
    return cluster_db


@router.get("/api/clusters", response_model=list[ClusterRead], tags=["clusters"])
def read_clusters(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Cluster).where(Cluster.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get(
    "/api/clusters/{cluster_id}", response_model=ClusterRead, tags=["clusters"]
)
def read_cluster(
    cluster_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    cluster_db = session.get(Cluster, cluster_id)
    if not cluster_db:
        raise HTTPException(status_code=404, detail="Cluster not found")
    if cluster_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return cluster_db


@router.delete("/api/clusters/{cluster_id}", tags=["clusters"])
def delete_cluster(
    cluster_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """DB-level `ondelete=SET NULL` clears `cluster_id` on every Host and
    Vip that was a member, without deleting them."""
    cluster_db = session.get(Cluster, cluster_id)
    if not cluster_db:
        raise HTTPException(status_code=404, detail="Cluster not found")
    if cluster_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(cluster_db)
    session.commit()
    return {"message": "Cluster deleted"}

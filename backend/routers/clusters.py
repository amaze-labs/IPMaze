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

from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    Cluster,
    ClusterCreate,
    ClusterRead,
    ClusterUpdate,
    Host,
    Vip,
)
from routers._ha import host_left_cluster
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------------
#  Membership-sync helpers
# ---------------------------------------------------------------------------

def _sync_host_membership(
    session: Session,
    cluster_id: UUID,
    ctx: RequestContext,
    target_host_ids: list[UUID],
) -> None:
    """Make `target_host_ids` be the exact set of hosts belonging to this
    cluster. Validates every target host is in the caller's scope (so you
    can't pull another scope's host into this cluster)."""
    target_set: set[UUID] = set(target_host_ids)
    for hid in target_set:
        scoped_get(session, Host, hid, ctx, f"Host {hid} not found")

    # Detach hosts currently in this cluster but not in the new set. HA
    # placement is cluster-bound, so a detached VM loses its parents and a
    # detached node stops being anyone's parent (routers/_ha.py).
    current_members = session.exec(
        select(Host).where(Host.cluster_id == cluster_id)
    ).all()
    for h in current_members:
        if h.id not in target_set:
            host_left_cluster(session, h)
            h.cluster_id = None

    # Attach the new set. A host arriving from ANOTHER cluster leaves that
    # one — same rule.
    for hid in target_set:
        host = session.get(Host, hid)
        if host is not None:
            if host.cluster_id is not None and host.cluster_id != cluster_id:
                host_left_cluster(session, host)
            host.cluster_id = cluster_id


def _sync_vip_membership(
    session: Session,
    cluster_id: UUID,
    ctx: RequestContext,
    target_vip_ids: list[UUID],
) -> None:
    target_set: set[UUID] = set(target_vip_ids)
    for vid in target_set:
        scoped_get(session, Vip, vid, ctx, f"VIP {vid} not found")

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

@router.post("/api/clusters", status_code=201, response_model=ClusterRead, tags=["clusters"])
def create_cluster(
    cluster: ClusterCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    payload = cluster.model_dump()
    host_ids = payload.pop("host_ids", None)
    vip_ids = payload.pop("vip_ids", None)

    db_cluster = Cluster(**payload, tenant_id=ctx.tenant_id, **owner_fields(ctx))
    session.add(db_cluster)
    session.flush()  # populate id

    if host_ids is not None:
        _sync_host_membership(session, db_cluster.id, ctx, host_ids)
    if vip_ids is not None:
        _sync_vip_membership(session, db_cluster.id, ctx, vip_ids)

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
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    cluster_db = scoped_get(session, Cluster, cluster_id, ctx, "Cluster not found")

    update_data = cluster.model_dump(exclude_unset=True)
    new_host_ids = update_data.pop("host_ids", None)
    new_vip_ids = update_data.pop("vip_ids", None)

    for key, value in update_data.items():
        setattr(cluster_db, key, value)

    if new_host_ids is not None:
        _sync_host_membership(session, cluster_id, ctx, new_host_ids)
    if new_vip_ids is not None:
        _sync_vip_membership(session, cluster_id, ctx, new_vip_ids)

    session.add(cluster_db)
    session.commit()
    session.refresh(cluster_db)
    return cluster_db


@router.get("/api/clusters", response_model=list[ClusterRead], tags=["clusters"])
def read_clusters(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Cluster), Cluster, ctx)
    return session.exec(statement).all()


@router.get(
    "/api/clusters/{cluster_id}", response_model=ClusterRead, tags=["clusters"]
)
def read_cluster(
    cluster_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Cluster, cluster_id, ctx, "Cluster not found")


@router.delete("/api/clusters/{cluster_id}", tags=["clusters"])
def delete_cluster(
    cluster_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level `ondelete=SET NULL` clears `cluster_id` on every Host and
    Vip that was a member, without deleting them. HA placement doesn't
    survive the cluster (it is cluster-bound): every member VM loses its
    parent nodes first — the FK cascade alone would leave them behind."""
    require_write(ctx)
    cluster_db = scoped_get(session, Cluster, cluster_id, ctx, "Cluster not found")

    for h in session.exec(select(Host).where(Host.cluster_id == cluster_id)).all():
        host_left_cluster(session, h)
    session.delete(cluster_db)
    session.commit()
    return {"message": "Cluster deleted"}

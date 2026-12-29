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

from fastapi import APIRouter, Depends
from sqlalchemy import or_
from sqlmodel import Session, select

from api_errors import api_error
from db_lock import lock_rows
from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    Cluster,
    ClusterCreate,
    ClusterRead,
    ClusterUpdate,
    Host,
    Vip,
)
from routers._ha import prune_inconsistent_parents
from routers._router_pair import vip_router_ids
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
        scoped_get(session, Host, hid, ctx, "host_ref_not_found", host_id=hid)

    # Held before anything moves: a VM may be getting a bridge on a node that
    # leaves its placement here (#726).
    session.flush()
    lock_rows(session, Host, or_(Host.id.in_(target_set), Host.cluster_id == cluster_id))
    session.expire_all()

    # HA placement no longer depends on the VM's cluster (#133), so joining or
    # leaving a cluster costs a VM nothing. A physical NODE that moves can
    # still break the set-level rule for the VMs it hosts, so the nodes that
    # actually changed are pruned once every membership change is visible.
    moved_nodes: list[Host] = []

    # Detach hosts currently in this cluster but not in the new set.
    current_members = session.exec(
        select(Host).where(Host.cluster_id == cluster_id)
    ).all()
    for h in current_members:
        if h.id not in target_set:
            h.cluster_id = None
            if h.kind == "physical":
                moved_nodes.append(h)

    # Attach the new set. A host arriving from ANOTHER cluster leaves that one.
    for hid in target_set:
        host = session.get(Host, hid)
        if host is not None:
            if host.cluster_id != cluster_id and host.kind == "physical":
                moved_nodes.append(host)
            host.cluster_id = cluster_id

    session.flush()
    for node in moved_nodes:
        prune_inconsistent_parents(session, node)


def _sync_vip_membership(
    session: Session,
    cluster_id: UUID,
    ctx: RequestContext,
    target_vip_ids: list[UUID],
) -> None:
    target_set: set[UUID] = set(target_vip_ids)
    for vid in target_set:
        scoped_get(session, Vip, vid, ctx, "vip_ref_not_found", vip_id=vid)
    # The ones that come and the ones that go, held together: two clusters may
    # be exchanging theirs. Then read again.
    session.flush()
    lock_rows(session, Vip, or_(Vip.id.in_(target_set), Vip.cluster_id == cluster_id))
    session.expire_all()
    incoming = [scoped_get(session, Vip, vid, ctx, "vip_ref_not_found", vip_id=vid) for vid in target_set]
    # A VIP's routers are the alternative to a cluster (#664).
    if held := [v for v, routers in vip_router_ids(session, target_set).items() if routers]:
        raise api_error("vip_held_by_routers", vip=session.get(Vip, held[0]).hostname)

    current_members = session.exec(
        select(Vip).where(Vip.cluster_id == cluster_id)
    ).all()
    for v in current_members:
        if v.id not in target_set:
            v.cluster_id = None

    for vip in incoming:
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

    # The VIPs before the hosts: the order rows are held in.
    if vip_ids is not None:
        _sync_vip_membership(session, db_cluster.id, ctx, vip_ids)
    if host_ids is not None:
        _sync_host_membership(session, db_cluster.id, ctx, host_ids)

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
    cluster_db = scoped_get(session, Cluster, cluster_id, ctx, "cluster_not_found")

    update_data = cluster.model_dump(exclude_unset=True)
    new_host_ids = update_data.pop("host_ids", None)
    new_vip_ids = update_data.pop("vip_ids", None)

    for key, value in update_data.items():
        setattr(cluster_db, key, value)

    if new_vip_ids is not None:
        _sync_vip_membership(session, cluster_id, ctx, new_vip_ids)
    if new_host_ids is not None:
        _sync_host_membership(session, cluster_id, ctx, new_host_ids)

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
    return scoped_get(session, Cluster, cluster_id, ctx, "cluster_not_found")


@router.delete("/api/clusters/{cluster_id}", tags=["clusters"])
def delete_cluster(
    cluster_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level `ondelete=SET NULL` clears `cluster_id` on every Host and
    Vip that was a member, without deleting them. HA placement SURVIVES the
    cluster (#133): the member nodes all become cluster-less together, so
    they still agree with each other and every VM keeps running where it was
    running. Deleting the cluster is not a statement about the hardware."""
    require_write(ctx)
    cluster_db = scoped_get(session, Cluster, cluster_id, ctx, "cluster_not_found")

    # The members first, by id: the delete itself would take them in any
    # order, against a save that holds two of them as nodes (#584). The VIPs
    # before the hosts, like a save of the cluster.
    lock_rows(session, Vip, cluster_id=cluster_id)
    lock_rows(session, Host, cluster_id=cluster_id)
    session.delete(cluster_db)
    session.commit()
    return {"message": "Cluster deleted"}

"""
CRUD on Vip — a virtual / floating IP. Modelled separately from Host because
a VIP is, by definition, exactly one IP bound to one network: enforcing that
in the data model is cleaner than relying on UI to "remember" the rule.

Cross-table uniqueness: a VIP and an Interface cannot share the same
(network_id, ip) pair. Both this router and `interfaces.py` call
`find_ip_collision_in_network` before insert/update to enforce it.
"""

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from api_errors import api_error
from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    Cluster,
    Network,
    Vip,
    VipCreate,
    VipRead,
    VipUpdate,
    find_ip_collision_in_network,
)
from routers._mesh import refuse_mesh_network
from routers._ip_validation import consume_reservation, validate_ip_in_network
from routers._scope import ctx_owns, owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/vips", status_code=201, response_model=VipRead, tags=["vips"])
def create_vip(
    vip: VipCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    network = scoped_get(session, Network, vip.network_id, ctx, "network_not_found")
    refuse_mesh_network(network)
    validate_ip_in_network(vip.ip, network, allow_gateway=True)
    collision = find_ip_collision_in_network(session, vip.network_id, vip.ip)
    if collision:
        raise collision
    consume_reservation(session, vip.network_id, vip.ip)
    if vip.cluster_id is not None:
        cluster = session.get(Cluster, vip.cluster_id)
        if cluster is None or not ctx_owns(cluster, ctx):
            raise api_error("cluster_ref_not_found", cluster_id=vip.cluster_id)

    db_vip = Vip(
        **vip.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_vip)
    session.commit()
    session.refresh(db_vip)
    return db_vip


@router.put("/api/vips/{vip_id}", response_model=VipRead, tags=["vips"])
def update_vip(
    vip_id: UUID,
    vip: VipUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    vip_db = scoped_get(session, Vip, vip_id, ctx, "vip_not_found")

    update_data = vip.model_dump(exclude_unset=True)

    final_network_id = update_data.get("network_id", vip_db.network_id)
    final_ip = update_data.get("ip", vip_db.ip)
    network = scoped_get(session, Network, final_network_id, ctx, "network_not_found")
    refuse_mesh_network(network)
    validate_ip_in_network(final_ip, network, allow_gateway=True)
    if final_network_id != vip_db.network_id or final_ip != vip_db.ip:
        collision = find_ip_collision_in_network(
            session,
            final_network_id,
            final_ip,
            exclude_vip_id=vip_db.id,
        )
        if collision:
            raise collision
        consume_reservation(session, final_network_id, final_ip)

    if (
        "cluster_id" in update_data
        and update_data["cluster_id"] is not None
    ):
        cluster = session.get(Cluster, update_data["cluster_id"])
        if cluster is None or not ctx_owns(cluster, ctx):
            raise api_error("cluster_ref_not_found", cluster_id=update_data["cluster_id"])

    for key, value in update_data.items():
        setattr(vip_db, key, value)

    session.add(vip_db)
    session.commit()
    session.refresh(vip_db)
    return vip_db


@router.get("/api/vips", response_model=list[VipRead], tags=["vips"])
def read_vips(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Vip), Vip, ctx)
    return session.exec(statement).all()


@router.get("/api/vips/{vip_id}", response_model=VipRead, tags=["vips"])
def read_vip(
    vip_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Vip, vip_id, ctx, "vip_not_found")


@router.delete("/api/vips/{vip_id}", tags=["vips"])
def delete_vip(
    vip_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    vip_db = scoped_get(session, Vip, vip_id, ctx, "vip_not_found")

    session.delete(vip_db)
    session.commit()
    return {"message": "VIP deleted"}

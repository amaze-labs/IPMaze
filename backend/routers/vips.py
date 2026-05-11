"""
CRUD on Vip — a virtual / floating IP. Modelled separately from Host because
a VIP is, by definition, exactly one IP bound to one network: enforcing that
in the data model is cleaner than relying on UI to "remember" the rule.

Cross-table uniqueness: a VIP and an Interface cannot share the same
(network_id, ip) pair. Both this router and `interfaces.py` call
`find_ip_collision_in_network` before insert/update to enforce it.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select

from dependencies import get_session, verify_jwt
from models import (
    Cluster,
    Network,
    Vip,
    VipCreate,
    VipRead,
    VipUpdate,
    assert_ip_in_subnet,
    find_ip_collision_in_network,
)

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _get_owned_network(session: Session, network_id: UUID, user_id: UUID) -> Network:
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")
    return network_db


def _check_cluster_ownership(
    session: Session, cluster_id: UUID, user_id: UUID
) -> None:
    cluster_db = session.get(Cluster, cluster_id)
    if not cluster_db:
        raise HTTPException(
            status_code=404, detail=f"Cluster {cluster_id} not found"
        )
    if cluster_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


def _validate_ip_in_network(ip: str, network: Network) -> None:
    try:
        assert_ip_in_subnet(ip, network.subnet)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/api/vips", response_model=VipRead, tags=["vips"])
def create_vip(
    vip: VipCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    network = _get_owned_network(session, vip.network_id, user_id)
    _validate_ip_in_network(vip.ip, network)
    collision = find_ip_collision_in_network(session, vip.network_id, vip.ip)
    if collision:
        raise HTTPException(status_code=409, detail=collision)
    if vip.cluster_id is not None:
        _check_cluster_ownership(session, vip.cluster_id, user_id)

    db_vip = Vip(**vip.model_dump(), user_id=user_id)
    session.add(db_vip)
    session.commit()
    session.refresh(db_vip)
    return db_vip


@router.put("/api/vips/{vip_id}", response_model=VipRead, tags=["vips"])
def update_vip(
    vip_id: UUID,
    vip: VipUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    vip_db = session.get(Vip, vip_id)
    if not vip_db:
        raise HTTPException(status_code=404, detail="VIP not found")
    if vip_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = vip.model_dump(exclude_unset=True)

    final_network_id = update_data.get("network_id", vip_db.network_id)
    final_ip = update_data.get("ip", vip_db.ip)
    network = _get_owned_network(session, final_network_id, user_id)
    _validate_ip_in_network(final_ip, network)
    if final_network_id != vip_db.network_id or final_ip != vip_db.ip:
        collision = find_ip_collision_in_network(
            session,
            final_network_id,
            final_ip,
            exclude_vip_id=vip_db.id,
        )
        if collision:
            raise HTTPException(status_code=409, detail=collision)

    if (
        "cluster_id" in update_data
        and update_data["cluster_id"] is not None
    ):
        _check_cluster_ownership(session, update_data["cluster_id"], user_id)

    for key, value in update_data.items():
        setattr(vip_db, key, value)

    session.add(vip_db)
    session.commit()
    session.refresh(vip_db)
    return vip_db


@router.get("/api/vips", response_model=list[VipRead], tags=["vips"])
def read_vips(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Vip).where(Vip.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/vips/{vip_id}", response_model=VipRead, tags=["vips"])
def read_vip(
    vip_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    vip_db = session.get(Vip, vip_id)
    if not vip_db:
        raise HTTPException(status_code=404, detail="VIP not found")
    if vip_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return vip_db


@router.delete("/api/vips/{vip_id}", tags=["vips"])
def delete_vip(
    vip_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    vip_db = session.get(Vip, vip_id)
    if not vip_db:
        raise HTTPException(status_code=404, detail="VIP not found")
    if vip_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(vip_db)
    session.commit()
    return {"message": "VIP deleted"}

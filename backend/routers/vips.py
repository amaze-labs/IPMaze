"""
CRUD on Vip — a virtual / floating IP. Modelled separately from Host because
a VIP is, by definition, exactly one IP bound to one network: enforcing that
in the data model is cleaner than relying on UI to "remember" the rule.

Cross-table uniqueness: a VIP and an Interface cannot share the same
(network_id, ip) pair. Both this router and `interfaces.py` call
`find_ip_collision_in_network` before insert/update to enforce it.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from api_errors import api_error
from db_lock import lock_row
from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    Cluster,
    Network,
    PublicAddress,
    Vip,
    VipCreate,
    VipRead,
    VipUpdate,
    find_ip_collision_in_network,
)
from routers._mesh import refuse_mesh_network
from routers._ip_validation import consume_reservation, validate_ip_in_network
from routers._public_addresses import Taker, addresses_by, hold_places, set_machine_addresses, take_own_ip
from routers._router_pair import check_vip_routers, hold_vip_routers, set_vip_routers, vip_router_ids
from routers._scope import ctx_owns, owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


def _reads(session: Session, rows: list[Vip]) -> list[VipRead]:
    """The rows as the API reads them, with their public addresses (#610) and
    the routers that hold them (#664)."""
    ids = [v.id for v in rows]
    addresses, routers = addresses_by(session, PublicAddress.vip_id, ids), vip_router_ids(session, ids)
    return [
        VipRead.model_validate(
            v, update={"public_addresses": addresses.get(v.id, []), "appliance_ids": routers.get(v.id, [])}
        )
        for v in rows
    ]


@router.post("/api/vips", status_code=201, response_model=VipRead, tags=["vips"])
def create_vip(
    vip: VipCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`appliance_ids`: the routers that hold it, instead of a cluster (422
    `vip_cluster_and_routers`), each with an address on the VIP's network.
    Which one is active is not recorded."""
    require_write(ctx)
    network = scoped_get(session, Network, vip.network_id, ctx, "network_not_found")
    refuse_mesh_network(network)
    validate_ip_in_network(vip.ip, network, allow_gateway=True)
    if vip.public_addresses:
        hold_places(session, [network.site_id], vip.public_addresses, network_ids=[network.id])
    collision = find_ip_collision_in_network(
        session, vip.network_id, vip.ip, public_addresses=vip.public_addresses,
        taker=Taker(vip_network_id=vip.network_id, vip_routers=frozenset(vip.appliance_ids)),
    )
    if collision:
        raise collision
    hold_vip_routers(session, vip.appliance_ids)
    check_vip_routers(session, ctx, vip.network_id, vip.cluster_id, vip.appliance_ids)
    consume_reservation(session, vip.network_id, vip.ip)
    if vip.cluster_id is not None:
        cluster = session.get(Cluster, vip.cluster_id)
        if cluster is None or not ctx_owns(cluster, ctx):
            raise api_error("cluster_ref_not_found", cluster_id=vip.cluster_id)

    db_vip = Vip(
        **vip.model_dump(exclude={"public_addresses", "appliance_ids"}), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_vip)
    session.flush()
    set_vip_routers(session, db_vip.id, vip.appliance_ids)
    take_own_ip(session, db_vip)
    set_machine_addresses(session, ctx, owner_fields(ctx), db_vip, network.site_id, vip.public_addresses)
    session.commit()
    session.refresh(db_vip)
    return _reads(session, [db_vip])[0]


def _hold_vip(
    session: Session, ctx: RequestContext, vip_id: UUID, sent: dict, addresses: Optional[list[str]],
    routers: Optional[list[UUID]],
) -> tuple[Vip, Network]:
    """The VIP an edit is about, the network it will be on and the routers it
    will have (`routers`, None = the ones it has), held and read
    again (#610): of two edits at once the second is checked against what the
    first stored. The site of its public addresses and the network come
    first, the one order. Moved by another edit meanwhile, let go of
    everything and start again from where it is now, like `hold_interface`."""
    while True:
        vip = scoped_get(session, Vip, vip_id, ctx, "vip_not_found")
        network_id = sent.get("network_id", vip.network_id)
        site_id = scoped_get(session, Network, network_id, ctx, "network_not_found").site_id
        hold_places(session, [site_id] if addresses is not None else (), addresses or (), network_ids=[network_id])
        lock_row(session, Vip, vip_id, key_share=True)
        hold_vip_routers(session, vip_router_ids(session, [vip_id])[vip_id] if routers is None else routers)
        session.expire_all()
        vip = scoped_get(session, Vip, vip_id, ctx, "vip_not_found")
        network = scoped_get(session, Network, network_id, ctx, "network_not_found")
        if sent.get("network_id", vip.network_id) == network_id and network.site_id == site_id:
            return vip, network
        session.rollback()


@router.put("/api/vips/{vip_id}", response_model=VipRead, tags=["vips"])
def update_vip(
    vip_id: UUID,
    vip: VipUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`appliance_ids` replaces the routers that hold it, omitted or null keeps
    them. Cluster or routers is judged on what the save leaves, so one save
    can swap them, and so is each router's address on the VIP's network."""
    require_write(ctx)
    update_data = vip.model_dump(exclude_unset=True)
    # Its public addresses (#610): replaced when given, null keeps them too.
    addresses = update_data.pop("public_addresses", None)
    sent_routers = update_data.pop("appliance_ids", None)

    vip_db, network = _hold_vip(session, ctx, vip_id, update_data, addresses, sent_routers)
    had_routers = vip_router_ids(session, [vip_id])[vip_id]
    routers = had_routers if sent_routers is None else sent_routers
    final_network_id = network.id
    final_ip = update_data.get("ip", vip_db.ip)
    refuse_mesh_network(network)
    validate_ip_in_network(final_ip, network, allow_gateway=True)
    check_vip_routers(session, ctx, network.id, update_data.get("cluster_id", vip_db.cluster_id), routers)
    # A router taken off may be the one whose line has the VIP's IP.
    if final_network_id != vip_db.network_id or final_ip != vip_db.ip or set(had_routers) - set(routers):
        collision = find_ip_collision_in_network(
            session,
            final_network_id,
            final_ip,
            exclude_vip_id=vip_db.id,
            taker=Taker(
                vip_id=vip_db.id, vip_network_id=final_network_id, vip_routers=frozenset(routers),
            ),
            public_addresses=addresses or (),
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
    session.flush()
    set_vip_routers(session, vip_id, routers)
    if {"ip", "network_id"} & update_data.keys():
        take_own_ip(session, vip_db)
    if addresses is not None:
        set_machine_addresses(session, ctx, owner_fields(ctx), vip_db, network.site_id, addresses)
    session.commit()
    session.refresh(vip_db)
    return _reads(session, [vip_db])[0]


@router.get("/api/vips", response_model=list[VipRead], tags=["vips"])
def read_vips(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    external_source: Optional[str] = Query(default=None),
):
    statement = scope_list(select(Vip), Vip, ctx)
    if external_source is not None:
        statement = statement.where(Vip.external_source == external_source)
    return _reads(session, session.exec(statement).all())


@router.get("/api/vips/{vip_id}", response_model=VipRead, tags=["vips"])
def read_vip(
    vip_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return _reads(session, [scoped_get(session, Vip, vip_id, ctx, "vip_not_found")])[0]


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

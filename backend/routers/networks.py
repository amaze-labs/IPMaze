from typing import Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends, Query
from sqlmodel import Session, select

from models import (
    Network,
    NetworkCreate,
    NetworkRead,
    NetworkUpdate,
    Site,
    Wifi,
    assert_network_coherent,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/networks", response_model=NetworkRead, tags=["networks"])
def create_network(
    network: NetworkCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    # Referenced site/wifi must be in the SAME scope, otherwise you could
    # attach a tenant network to a personal site (or vice-versa).
    scoped_get(session, Site, network.site_id, ctx, "Site not found")
    if network.wifi_id is not None:
        scoped_get(session, Wifi, network.wifi_id, ctx, "Wifi not found")

    # Tenant subnet uniqueness is enforced here (no DB partial index for it —
    # a CIDR can't be auto-renamed at migration time). Personal scope is
    # covered by the uq_network_personal_subnet partial index.
    if ctx.tenant_id is not None:
        dup = session.exec(
            scope_list(select(Network), Network, ctx).where(
                Network.subnet == network.subnet
            )
        ).first()
        if dup is not None:
            raise HTTPException(
                status_code=409, detail="Subnet already exists in this tenant"
            )

    db_network = Network(
        **network.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_network)
    session.commit()
    session.refresh(db_network)
    return db_network


@router.put("/api/networks/{network_id}", response_model=NetworkRead, tags=["networks"])
def update_network(
    network_id: UUID,
    network: NetworkUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    network_db = scoped_get(session, Network, network_id, ctx, "Network not found")

    update_data = network.model_dump(exclude_unset=True)

    if "site_id" in update_data:
        scoped_get(session, Site, update_data["site_id"], ctx, "Site not found")
    if "wifi_id" in update_data and update_data["wifi_id"] is not None:
        scoped_get(session, Wifi, update_data["wifi_id"], ctx, "Wifi not found")

    # Tenant subnet uniqueness (see create_network) — only when the subnet is
    # actually changing. Personal scope is handled by the DB partial index.
    if (
        ctx.tenant_id is not None
        and "subnet" in update_data
        and update_data["subnet"] != network_db.subnet
    ):
        dup = session.exec(
            scope_list(select(Network), Network, ctx).where(
                Network.subnet == update_data["subnet"],
                Network.id != network_db.id,
            )
        ).first()
        if dup is not None:
            raise HTTPException(
                status_code=409, detail="Subnet already exists in this tenant"
            )

    # Re-run cross-field consistency on the merged values.
    final_subnet = update_data.get("subnet", network_db.subnet)
    final_dhcp_start = update_data.get("dhcp_start", network_db.dhcp_start)
    final_dhcp_end = update_data.get("dhcp_end", network_db.dhcp_end)
    final_gateway = update_data.get("gateway", network_db.gateway)
    try:
        assert_network_coherent(
            final_subnet, final_dhcp_start, final_dhcp_end, final_gateway
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))

    for key, value in update_data.items():
        setattr(network_db, key, value)

    session.add(network_db)
    session.commit()
    session.refresh(network_db)
    return network_db


@router.get("/api/networks", response_model=list[NetworkRead], tags=["networks"])
def read_networks(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    external_source: Optional[str] = Query(default=None),
):
    statement = scope_list(select(Network), Network, ctx)
    if external_source is not None:
        statement = statement.where(Network.external_source == external_source)
    return session.exec(statement).all()


@router.get("/api/networks/{network_id}", response_model=NetworkRead, tags=["networks"])
def read_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Network, network_id, ctx, "Network not found")


@router.delete("/api/networks/{network_id}", tags=["networks"])
def delete_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level cascade removes all child Interfaces."""
    require_write(ctx)
    network_db = scoped_get(session, Network, network_id, ctx, "Network not found")

    session.delete(network_db)
    session.commit()
    return {"message": "Network deleted"}

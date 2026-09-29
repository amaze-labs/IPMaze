from ipaddress import ip_address
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends, Query
from pydantic import BaseModel
from sqlmodel import Session, select

from models import (
    Interface,
    Network,
    NetworkAppliance,
    NetworkCreate,
    NetworkRead,
    NetworkUpdate,
    Site,
    Vip,
    Wifi,
    assert_network_coherent,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._ip_validation import load_used_ips, network_allocation
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/networks", status_code=201, response_model=NetworkRead, tags=["networks"])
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


class NetworkUsage(BaseModel):
    network_id: UUID
    usable: int
    hosts: int
    vips: int
    appliances: int
    gateway: int
    reserved: int
    dhcp_pool: int
    dhcp_clients: int
    free: int
    next_ip: Optional[str]


# Declared BEFORE /api/networks/{network_id}: otherwise "usage" is parsed as
# a UUID path parameter and the request 422s.
@router.get("/api/networks/usage", response_model=list[NetworkUsage], tags=["networks"])
def read_networks_usage(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Per-network allocation counts for the split view. `free` and `next_ip`
    come from the same NetworkAllocation `next-ip` uses, so the list can
    never promise an address `next-ip` would refuse."""
    networks = session.exec(scope_list(select(Network), Network, ctx)).all()
    ids = [n.id for n in networks]
    if not ids:
        return []

    # Three bulk queries instead of three per network. The rows are scoped
    # by their network's scope (network_id is a CASCADE FK into a scoped row).
    host_ips: dict[UUID, set[str]] = {i: set() for i in ids}
    dhcp_clients: dict[UUID, int] = {i: 0 for i in ids}
    for nid, ip, addressing in session.exec(
        select(Interface.network_id, Interface.ip, Interface.addressing).where(
            Interface.network_id.in_(ids)
        )
    ).all():
        if addressing == "dhcp":
            dhcp_clients[nid] += 1
        elif ip:
            host_ips[nid].add(str(ip_address(ip)))
    vip_ips: dict[UUID, set[str]] = {i: set() for i in ids}
    for nid, ip in session.exec(
        select(Vip.network_id, Vip.ip).where(Vip.network_id.in_(ids))
    ).all():
        if ip:
            vip_ips[nid].add(str(ip_address(ip)))
    appliance_ips: dict[UUID, set[str]] = {i: set() for i in ids}
    for nid, ip in session.exec(
        select(NetworkAppliance.management_network_id, NetworkAppliance.management_ip).where(
            NetworkAppliance.management_network_id.in_(ids),
            NetworkAppliance.management_ip.is_not(None),
        )
    ).all():
        if ip:
            appliance_ips[nid].add(str(ip_address(ip)))

    out: list[NetworkUsage] = []
    for net in networks:
        used = host_ips[net.id] | vip_ips[net.id] | appliance_ips[net.id]
        alloc = network_allocation(net, used)
        gateway_free = 1 if alloc.gateway and alloc.gateway not in used else 0
        out.append(
            NetworkUsage(
                network_id=net.id,
                usable=alloc.usable(),
                hosts=len(host_ips[net.id]),
                vips=len(vip_ips[net.id]),
                appliances=len(appliance_ips[net.id]),
                gateway=gateway_free,
                reserved=len(alloc.endpoints),
                dhcp_pool=alloc.pool_size(),
                dhcp_clients=dhcp_clients[net.id],
                free=alloc.usable() - len(used) - gateway_free - alloc.pool_free(),
                next_ip=alloc.first_free(),
            )
        )
    return out


@router.get("/api/networks/{network_id}", response_model=NetworkRead, tags=["networks"])
def read_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Network, network_id, ctx, "Network not found")


@router.get("/api/networks/{network_id}/next-ip", tags=["networks"])
def next_ip(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The first free, assignable address in this network — the authoritative
    suggestion the UI auto-fills on network selection. Read-only, scoped, no
    audit. 409 when the network is full."""
    net = scoped_get(session, Network, network_id, ctx, "Network not found")
    alloc = network_allocation(net, load_used_ips(session, net.id))
    ip = alloc.first_free()
    if ip is None:
        raise HTTPException(status_code=409, detail="No free IP in this network")
    return {"ip": ip}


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

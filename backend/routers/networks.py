from ipaddress import ip_address, ip_network
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlmodel import Session, or_, select

from api_errors import api_error, from_value_error
from models import (
    ApplianceAddress,
    AppliancePort,
    Cluster,
    Host,
    Interface,
    IpReservation,
    NETWORK_KIND_MESH,
    NETWORK_KIND_SITE,
    Network,
    NetworkAppliance,
    NetworkCreate,
    NetworkRead,
    NetworkUpdate,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
    Tenant,
    Vip,
    assert_network_coherent,
    validate_way_out,
)
from db_lock import lock_row, lock_rows
from dependencies import get_session, get_context, require_write, RequestContext
from routers._bond_device import keep_bond_devices
from routers._cloud import check_stored_site, hold_sites
from routers._iface_label import interface_label
from routers._iface_wifi import network_wifi_ids, network_wifi_links, pinned_off_site, set_network_wifis
from routers._ip_validation import load_addresses_in_use, load_used_ips, network_allocation
from routers._public_addresses import Recorded, load_recorded, owner_kind, used_public_ips
from routers._port_name import load_unnumbered_indexes, port_name
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


def _read(network: Network, wifi_ids: list[UUID]) -> NetworkRead:
    """The row as the API reads it, with its Wi-Fis (#576)."""
    return NetworkRead.model_validate(network, update={"wifi_ids": wifi_ids})


def _refuse_addresses_outside(session: Session, network: Network, subnet: str) -> None:
    """A subnet can't be edited so that an address recorded in it falls
    outside (#538): the row would name an address its network doesn't have.
    One that is outside already (an edit from before this rule) doesn't
    block: the edit that brings the subnet back over it must go through."""
    new, old = ip_network(subnet, strict=False), ip_network(network.subnet, strict=False)
    lock_row(session, Network, network.id)
    outside = sorted(
        (a for a in map(ip_address, load_used_ips(session, network.id)) if a in old and a not in new),
        key=int,
    )
    if outside:
        raise api_error("subnet_address_outside", ip=str(outside[0]), count=len(outside), subnet=subnet)


def _drop_ended_route_links(session: Session, network: Network) -> None:
    """A route names a network only while its CIDR is exactly the network's,
    at the same site (`overlays.py` `_validate_route`): an edit that ends the
    match leaves the route a summary one, matched by containment (#555)."""
    for route in session.exec(
        select(OverlayRoute).where(
            OverlayRoute.network_id == network.id,
            or_(OverlayRoute.subnet != network.subnet, OverlayRoute.site_id != network.site_id),
        )
    ).all():
        route.network_id = None
        session.add(route)


def _find_cloud_refs(
    session: Session, ctx: RequestContext, cloud_network_id: Optional[UUID], way_out_id: Optional[UUID]
) -> None:
    """404 on what a subnet names that is not in this scope."""
    if cloud_network_id is not None:
        scoped_get(session, NetworkAppliance, cloud_network_id, ctx, "cloud_network_not_found")
    if way_out_id is not None:
        scoped_get(session, NetworkAppliance, way_out_id, ctx, "way_out_not_found")


@router.post("/api/networks", status_code=201, response_model=NetworkRead, tags=["networks"])
def create_network(
    network: NetworkCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    # A mesh network is its overlay's range: created there, never here.
    if network.kind == NETWORK_KIND_MESH:
        raise api_error("mesh_network_via_overlay")
    # The referenced site must be in the SAME scope, otherwise you could
    # attach a tenant network to a personal site (or vice-versa). The Wi-Fis
    # too: `set_network_wifis`.
    scoped_get(session, Site, network.site_id, ctx, "site_not_found")

    # Tenant subnet uniqueness is enforced here (no DB partial index for it —
    # a CIDR can't be auto-renamed at migration time). Personal scope is
    # covered by the uq_network_personal_subnet partial index.
    if ctx.tenant_id is not None:
        # Held while the subnet is checked and written (#466, #542).
        lock_row(session, Tenant, ctx.tenant_id, key_share=True)
        dup = session.exec(
            scope_list(select(Network), Network, ctx).where(
                Network.subnet == network.subnet,
                Network.kind == NETWORK_KIND_SITE,
            )
        ).first()
        if dup is not None:
            raise api_error("subnet_exists")

    in_cloud = network.cloud_network_id is not None or network.way_out_id is not None or network.no_way_out
    if in_cloud:
        _find_cloud_refs(session, ctx, network.cloud_network_id, network.way_out_id)
        hold_sites(session, [network.site_id])
        session.expire_all()
        scoped_get(session, Site, network.site_id, ctx, "site_not_found")
    db_network = Network(
        **network.model_dump(exclude={"wifi_ids", "wifi_id"}), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_network)
    session.flush()
    if network.wifi_ids:
        set_network_wifis(session, ctx, db_network, network.wifi_ids)
    if in_cloud:
        check_stored_site(session, session.get(Site, db_network.site_id))
    session.commit()
    session.refresh(db_network)
    return _read(db_network, network_wifi_ids(session, db_network.id))


@router.put("/api/networks/{network_id:uuid}", response_model=NetworkRead, tags=["networks"])
def update_network(
    network_id: UUID,
    network: NetworkUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`wifi_ids` replaces the network's Wi-Fis, omitted keeps them. A Wi-Fi
    can't be taken away while an interface is on it through this network
    (409 `network_wifi_interface`). `cloud_network_id`, `way_out_id` and
    `no_way_out` are for a subnet of a cloud site, and are judged on what the
    save leaves: from a way out to none, or to another site, send them too."""
    require_write(ctx)
    network_db = scoped_get(session, Network, network_id, ctx, "network_not_found")

    update_data = network.model_dump(exclude_unset=True)

    # A mesh network is its overlay's range: only the description is ours.
    if network_db.kind == NETWORK_KIND_MESH and set(update_data) - {"description"}:
        raise api_error("mesh_network_locked")
    if "site_id" in update_data and update_data["site_id"] is None:
        raise api_error("site_network_needs_site")
    update_data.pop("wifi_id", None)
    wifi_ids = update_data.pop("wifi_ids", None)

    if "site_id" in update_data:
        scoped_get(session, Site, update_data["site_id"], ctx, "site_not_found")
        # its interfaces pinned to an AP of the old site would be left on an
        # AP that does not carry the network any more (#207)
        if update_data["site_id"] != network_db.site_id:
            n = pinned_off_site(session, network_id=network_db.id, site_id=update_data["site_id"])
            if n:
                raise api_error("network_ap_pinned_interfaces" if n > 1 else "network_ap_pinned_interface", count=n)

    # Tenant subnet uniqueness (see create_network) — only when the subnet is
    # actually changing. Personal scope is handled by the DB partial index.
    if (
        ctx.tenant_id is not None
        and "subnet" in update_data
        and update_data["subnet"] != network_db.subnet
    ):
        # Held while the subnet is checked and written (#466, #542).
        lock_row(session, Tenant, ctx.tenant_id, key_share=True)
        dup = session.exec(
            scope_list(select(Network), Network, ctx).where(
                Network.subnet == update_data["subnet"],
                Network.kind == NETWORK_KIND_SITE,
                Network.id != network_db.id,
            )
        ).first()
        if dup is not None:
            raise api_error("subnet_exists")

    # What a cloud site holds is judged whole, under its lock.
    in_cloud = update_data.keys() & {"cloud_network_id", "way_out_id", "no_way_out", "subnet", "site_id"}
    if in_cloud:
        _find_cloud_refs(session, ctx, update_data.get("cloud_network_id"), update_data.get("way_out_id"))
        held: set[UUID] = set()
        # The one it goes to and the one it is at, which another edit may change meanwhile.
        while not (sites := {update_data.get("site_id", network_db.site_id), network_db.site_id}) <= held:
            held |= sites
            hold_sites(session, held)
            session.expire_all()
            network_db = scoped_get(session, Network, network_id, ctx, "network_not_found")

    if "subnet" in update_data and update_data["subnet"] not in (None, network_db.subnet):
        _refuse_addresses_outside(session, network_db, update_data["subnet"])

    # Re-run cross-field consistency on the merged values.
    final_subnet = update_data.get("subnet", network_db.subnet)
    final_dhcp_start = update_data.get("dhcp_start", network_db.dhcp_start)
    final_dhcp_end = update_data.get("dhcp_end", network_db.dhcp_end)
    final_gateway = update_data.get("gateway", network_db.gateway)
    try:
        assert_network_coherent(
            final_subnet, final_dhcp_start, final_dhcp_end, final_gateway
        )
        if in_cloud:
            lock_row(session, Network, network_db.id)
            session.refresh(network_db)
            validate_way_out(
                update_data.get("way_out_id", network_db.way_out_id), update_data.get("no_way_out", network_db.no_way_out)
            )
    except ValueError as e:
        raise from_value_error(e) from e

    # After the workspace's lock above: always workspace first, then network.
    if wifi_ids is not None:
        set_network_wifis(session, ctx, network_db, wifi_ids)

    for key, value in update_data.items():
        setattr(network_db, key, value)

    session.add(network_db)
    _drop_ended_route_links(session, network_db)
    if in_cloud and (
        network_db.cloud_network_id is not None or network_db.way_out_id is not None or network_db.no_way_out
    ):
        check_stored_site(session, session.get(Site, network_db.site_id))
    session.commit()
    session.refresh(network_db)
    return _read(network_db, network_wifi_ids(session, network_db.id))


@router.get("/api/networks", response_model=list[NetworkRead], tags=["networks"])
def read_networks(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    external_source: Optional[str] = Query(default=None),
):
    statement = scope_list(select(Network), Network, ctx)
    if external_source is not None:
        statement = statement.where(Network.external_source == external_source)
    wifis_of, _ = network_wifi_links(session, ctx)
    return [_read(n, wifis_of[n.id]) for n in session.exec(statement).all()]


class NetworkUsage(BaseModel):
    network_id: UUID
    usable: int
    hosts: int
    # The part of `hosts` whose address is a DHCP reservation (#607): on DHCP,
    # but always the same address, so it is allocated and not a client.
    dhcp_reserved: int
    vips: int
    appliances: int
    gateway: int
    reserved: int
    # Addresses kept for later (#246): counted in `used` like an owner.
    reservations: int
    dhcp_pool: int
    dhcp_clients: int
    # #163: the DHCP pool is capacity, not usage. `dhcp_leased` is the part
    # of the pool the DHCP clients hold (capped at its unallocated
    # addresses), `dhcp_free` the leases still available, `used` the
    # utilization numerator (static allocations + dhcp_leased).
    dhcp_leased: int
    dhcp_free: int
    used: int
    # Static addresses next-ip can hand out (never inside the pool).
    free: int
    next_ip: Optional[str]
    # No static address left AND no lease left: the one fullness rule.
    full: bool


# Declared BEFORE /api/networks/{network_id}: otherwise "usage" is parsed as
# a UUID path parameter and the request 422s.
@router.get("/api/networks/usage", response_model=list[NetworkUsage], tags=["networks"])
def read_networks_usage(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Per-network allocation counts for the split view. `free` and `next_ip`
    come from the same NetworkAllocation `next-ip` uses, so the list can
    never promise an address `next-ip` would refuse; `used`, `dhcp_free` and
    `full` apply its DHCP rule (#163), so no client re-derives fullness."""
    networks = session.exec(scope_list(select(Network), Network, ctx)).all()
    if not networks:
        return []
    in_use = load_addresses_in_use(session, networks, load_recorded(session, ctx))

    out: list[NetworkUsage] = []
    for net in networks:
        use = in_use[net.id]
        alloc = network_allocation(net, use.ips)
        out.append(
            NetworkUsage(
                network_id=net.id,
                usable=alloc.usable(),
                hosts=len(use.hosts),
                dhcp_reserved=use.dhcp_reserved,
                vips=len(use.vips),
                appliances=len(use.appliances),
                gateway=1 if alloc.gateway_is_free() else 0,
                reserved=len(alloc.endpoints),
                reservations=len(use.reservations),
                dhcp_pool=alloc.pool_size(),
                dhcp_clients=use.dhcp_clients,
                dhcp_leased=alloc.dhcp_leased(use.dhcp_clients),
                dhcp_free=alloc.dhcp_free(use.dhcp_clients),
                used=alloc.used(use.dhcp_clients),
                free=alloc.free(),
                next_ip=alloc.first_free(),
                full=alloc.is_full(use.dhcp_clients),
            )
        )
    return out


@router.get("/api/networks/{network_id:uuid}", response_model=NetworkRead, tags=["networks"])
def read_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    return _read(network, network_wifi_ids(session, network.id))


@router.get(
    "/api/networks/{network_id}/next-ip",
    tags=["networks"],
    # A read that can conflict: declared in /openapi.json (#419).
    responses={409: {"description": "The network has no free static address (`network_full`)."}},
)
def next_ip(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The first free, assignable address in this network — the authoritative
    suggestion the UI auto-fills on network selection. Read-only, scoped, no
    audit. 409 when no static address is free outside the DHCP pool (the
    network may still have leases — see /usage `full`)."""
    net = scoped_get(session, Network, network_id, ctx, "network_not_found")
    public = used_public_ips(load_recorded(session, ctx), net)
    alloc = network_allocation(net, load_used_ips(session, net.id) | set(public))
    ip = alloc.first_free()
    if ip is None:
        raise api_error("network_full")
    return {"ip": ip}


class ClusterRef(BaseModel):
    id: UUID
    name: str


class AddressRow(BaseModel):
    # Every field is always serialised (no exclude_none): the frontend's zod
    # schema is one object with explicit nulls, whatever the kind.
    ip: str
    # `member`: a hostless mesh member (#401) — an appliance (`appliance_id`
    # set) or a roaming device; `hostname` is the member's name, `label` its
    # member kind.
    kind: Literal["reserved", "gateway", "host", "vip", "appliance", "reservation", "member"]
    member_id: Optional[UUID] = None
    gateway: bool = False
    label: Optional[str] = None
    hostname: Optional[str] = None
    host_id: Optional[UUID] = None
    host_kind: Optional[str] = None
    vip_id: Optional[UUID] = None
    appliance_id: Optional[UUID] = None
    reservation_id: Optional[UUID] = None
    interface_id: Optional[UUID] = None
    interface: Optional[str] = None
    # A `host` row's `Interface.addressing`: `static`, or `reserved` = a DHCP
    # reservation (#607).
    addressing: Optional[str] = None
    mac: Optional[str] = None
    model: Optional[str] = None
    cluster: Optional[ClusterRef] = None
    # Recorded as a public address (#610), whoever has it: the row keeps the
    # kind of its owner, `reservation` when nobody has it.
    public_address_id: Optional[UUID] = None


@router.get(
    "/api/networks/{network_id}/addresses",
    response_model=list[AddressRow],
    tags=["networks"],
)
def read_network_addresses(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The allocated addresses of one network, joined to their owner, sorted
    by integer IP. DHCP clients have no address and are not rows (a DHCP
    reservation has one: a host row, `addressing: reserved`); the pool is a range the client draws from the network itself. Bounded by
    inventory, not by prefix length.

    Kind priority per address: network/broadcast > interface > VIP >
    appliance > mesh member > gateway (the last only when nothing owns the address).
    Every row at the gateway address carries `gateway: true`."""
    net = scoped_get(session, Network, network_id, ctx, "network_not_found")
    rows: dict[str, AddressRow] = {}

    def cluster_ref(cluster_id):
        if not cluster_id:
            return None
        # session.get goes through the identity map: one query per cluster.
        c = session.get(Cluster, cluster_id)
        return ClusterRef(id=c.id, name=c.name) if c else None

    for iface, host in session.exec(
        select(Interface, Host)
        .join(Host, Host.id == Interface.host_id)
        .where(Interface.network_id == net.id, Interface.ip.is_not(None))
    ).all():
        ip = str(ip_address(iface.ip))
        rows[ip] = AddressRow(
            ip=ip, kind="host", hostname=host.hostname, host_id=host.id,
            host_kind=host.kind, interface_id=iface.id, interface=interface_label(iface, net),
            addressing=iface.addressing, mac=iface.mac, cluster=cluster_ref(host.cluster_id),
        )
    for vip in session.exec(select(Vip).where(Vip.network_id == net.id)).all():
        if not vip.ip:
            continue
        ip = str(ip_address(vip.ip))
        rows.setdefault(ip, AddressRow(
            ip=ip, kind="vip", hostname=vip.hostname, vip_id=vip.id,
            mac=vip.mac, cluster=cluster_ref(vip.cluster_id),
        ))
    for app in session.exec(
        select(NetworkAppliance).where(
            NetworkAppliance.management_network_id == net.id,
            NetworkAppliance.management_ip.is_not(None),
        )
    ).all():
        ip = str(ip_address(app.management_ip))
        rows.setdefault(ip, AddressRow(
            ip=ip, kind="appliance", hostname=app.name, appliance_id=app.id,
            interface="mgmt", mac=app.management_mac, model=app.model,
        ))
    further = session.exec(
        select(ApplianceAddress, NetworkAppliance, AppliancePort)
        .join(NetworkAppliance, NetworkAppliance.id == ApplianceAddress.appliance_id)
        .join(AppliancePort, AppliancePort.id == ApplianceAddress.port_id, isouter=True)
        .where(ApplianceAddress.network_id == net.id)
    ).all()
    ranks = load_unnumbered_indexes(session, {app.id for _, app, port in further if port is not None})
    for address, app, port in further:
        ip = str(ip_address(address.ip))
        rows.setdefault(ip, AddressRow(
            ip=ip, kind="appliance", hostname=app.name, appliance_id=app.id, model=app.model,
            interface=port_name(port, app.kind, ranks.get(port.id)) if port is not None else None,
        ))

    for m in session.exec(
        select(OverlayMember)
        .join(Overlay, Overlay.id == OverlayMember.overlay_id)
        .where(
            Overlay.network_id == net.id,
            OverlayMember.host_id.is_(None),
            OverlayMember.overlay_ip.is_not(None),
        )
    ).all():
        ip = str(ip_address(m.overlay_ip))
        rows.setdefault(ip, AddressRow(
            ip=ip, kind="member", hostname=m.name, label=m.kind,
            member_id=m.id, appliance_id=m.appliance_id,
        ))

    # A reservation (#246) only where nothing owns the address: an owner
    # consumes it, so the two meet only in data written around the API.
    for r in session.exec(select(IpReservation).where(IpReservation.network_id == net.id)).all():
        ip = str(ip_address(r.ip))
        rows.setdefault(ip, AddressRow(ip=ip, kind="reservation", label=r.note, reservation_id=r.id))

    public = used_public_ips(load_recorded(session, ctx), net)
    # A token that doesn't read the gateway (#688) gets the row any other
    # recorded address has: left out, it would be the one that is missing.
    gateway = net.gateway if ctx.limits is None or ctx.limits.has("networks.gateway") else None
    for ip, r in public.items():
        if ip in rows or ip == gateway:
            continue
        rows[ip] = _public_address_row(session, net, ip, r, cluster_ref)

    alloc = network_allocation(net, set(rows))
    # Network/broadcast win over any owner (an appliance management IP is
    # only containment-checked, so it can sit on one).
    labels = ("Network address", "Broadcast address")
    for ep, label in zip(alloc.endpoints, labels):
        rows[ep] = AddressRow(ip=ep, kind="reserved", label=label)
    # After the endpoints, so the gateway flag survives whatever row won.
    if alloc.gateway:
        if alloc.gateway in rows:
            rows[alloc.gateway].gateway = True
        else:
            rows[alloc.gateway] = AddressRow(
                ip=alloc.gateway, kind="gateway", gateway=True, label="Gateway"
            )

    for ip, r in public.items():
        rows[ip].public_address_id = r.row.id

    return sorted(rows.values(), key=lambda r: int(ip_address(r.ip)))


def _public_address_row(session: Session, net: Network, ip: str, r: Recorded, cluster_ref) -> AddressRow:
    """A recorded public address that is nobody's own IP, by who has it: a
    machine, a VIP or an appliance's port, else the line's router, else nobody."""
    kind = owner_kind(r)
    if kind == "vip":
        vip = session.get(Vip, r.row.vip_id)
        return AddressRow(
            ip=ip, kind="vip", hostname=vip.hostname, vip_id=vip.id, mac=vip.mac, cluster=cluster_ref(vip.cluster_id),
        )
    if kind == "host":
        iface = session.get(Interface, r.row.interface_id) if r.row.interface_id else r.line.interface
        host = session.get(Host, iface.host_id)
        own = session.get(Network, iface.network_id) if iface.network_id else None
        return AddressRow(
            ip=ip, kind="host", hostname=host.hostname, host_id=host.id, host_kind=host.kind,
            interface_id=iface.id, interface=interface_label(iface, own), mac=iface.mac,
            cluster=cluster_ref(host.cluster_id),
        )
    if kind == "appliance":
        if r.row.port_id is not None:  # a port has it, on its own line, another's or none
            app = session.get(NetworkAppliance, session.get(AppliancePort, r.row.port_id).appliance_id)
        elif r.row.appliance_id is not None:  # a NAT gateway, a VPN gateway, a load balancer
            app = session.get(NetworkAppliance, r.row.appliance_id)
        else:
            app = r.line.appliance
        return AddressRow(ip=ip, kind="appliance", hostname=app.name, appliance_id=app.id, model=app.model)
    return AddressRow(ip=ip, kind="reservation", label=r.row.description)


@router.delete("/api/networks/{network_id:uuid}", tags=["networks"])
def delete_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level cascade removes all child Interfaces, except a bond's device:
    it stays with the bond, without an address."""
    require_write(ctx)
    network_db = scoped_get(session, Network, network_id, ctx, "network_not_found")
    if network_db.kind == NETWORK_KIND_MESH:
        raise api_error("mesh_network_delete_via_overlay")

    lock_row(session, Network, network_db.id)  # a bond's device may be moving onto it
    lock_rows(session, NetworkAppliance, management_network_id=network_db.id)  # then the appliances, like deleting a site (#624)
    keep_bond_devices(session, [network_db.id])
    session.delete(network_db)
    session.commit()
    return {"message": "Network deleted"}

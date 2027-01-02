"""
CRUD for network appliances (router / switch / access point), their physical
ports, the cabling between ports (and to host interfaces), and the Wifis an AP
broadcasts.

Scope & ownership follow the same rules as every other resource router
(see routers/_scope.py): reads go through `scope_list`, single rows through
`scoped_get` / `ctx_owns`, writes call `require_write(ctx)` and stamp
ownership via `owner_fields(ctx)` + `tenant_id`.

Cross-resource uniqueness:
  - A management IP, or a further address (#624), may not collide with an
    interface / VIP / other appliance in the same network
    (`_appliance_addresses.py`).
  - A virtual appliance (#584) runs on nodes, its ports on their bridges
    (`_appliance_placement.py`); it has no front panel, cable, bond or PoE.
  - A cloud component (#717) is what a provider runs at a cloud site: no
    ports at all, and the whole site is judged with it (`_cloud.py`).
  - A port (or host interface) is cabled at most once. The DB has unique
    backstops on each endpoint column; the broader "a port can't be both
    `port_id` and `peer_port_id` across rows" rule is enforced here.
"""

from itertools import count
from uuid import UUID

from typing import Annotated, Optional

import vlan_ranges
from fastapi import APIRouter, Depends, Query
from api_errors import api_error, from_value_error
from sqlalchemy import or_
from sqlmodel import Session, select

from db_lock import hold_and_refresh, lock_row, lock_rows
from db_types import ids_in, select_rows
from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    CLOUD_ADDRESS_KINDS,
    WAY_OUT_KINDS,
    broadcasts,
    is_cloud_kind,
    validate_appliance_fields,
    validate_integrated_ap,
    validate_unmanaged,
    ApplianceAddress,
    ApplianceAddressRead,
    ApplianceDuplicate,
    ApplianceLink,
    ApplianceLinkCreate,
    ApplianceLinkRead,
    AppliancePanelUpdate,
    AppliancePort,
    AppliancePortCreate,
    AppliancePortDefaults,
    AppliancePortRead,
    AppliancePortUpdate,
    AppliancePortsDisabled,
    AppliancePortsPoe,
    AppliancePortsVlans,
    ApplianceRead,
    ApplianceWifi,
    HostLink,
    Interface,
    Network,
    NetworkAppliance,
    NetworkApplianceCreate,
    ApplianceUpdate,
    PANEL_PORTS_MAX,
    PublicAddress,
    Site,
    Wifi,
    poe_with_standard,
    port_combination_invalid,
    Uplink,
    UplinkRead,
    PortBridge,
    PortUplinkWrite,
    refuse_empty_panel,
    PORT_CELLULAR_MEDIA,
    PathRead,
    PathWrite,
)
from routers._iface_wifi import interface_on_wifi, pinned_off_site, wifi_users_pinned
from routers._appliance_addresses import (
    hold_networks,
    hold_site,
    load_appliance_addresses,
    record_gateway,
    refuse_same_address_twice,
    replace_addresses,
    validate_management_address,
)
from routers._appliance_copy import copy_appliance
from routers._appliance_placement import (
    hold_nodes,
    load_parent_ids,
    load_port_bridges,
    nodes_of_bridges,
    write_placement,
    write_port_bridges,
)
from routers._cloud import (
    check_stored_site,
    cloud_subnet_ids,
    hold_sites,
    refuse_cloud_ports,
    refuse_left_behind,
    set_cloud_subnets,
    set_way_out_networks,
    way_out_network_ids,
)
from routers._in_line import load_path, read_path, set_path
from routers._port_name import printed_name
from routers._public_addresses import (
    addresses_by,
    hold_kept_addresses,
    hold_line,
    keep_line_addresses,
    networks_around,
    set_machine_addresses,
    write_line,
)
from routers._router_pair import refuse_leaving_vips
from routers._scope import owner_fields, scope_list, scoped_get
from routers.search import ApplianceKind
from routers._wireless_uplink import check_wireless_uplink, hold_access_points, over_air, uplinked_to

from appliance_maintenance import intrinsic_uplink_values
from models import AP_UPLINK_PORT_NUMBER

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------

def _ports_for_appliance(session: Session, appliance_id: UUID) -> list[AppliancePort]:
    return session.exec(
        select(AppliancePort)
        .where(AppliancePort.appliance_id == appliance_id)
        .order_by(AppliancePort.number)
    ).all()


def _wifi_ids_for_appliance(session: Session, appliance_id: UUID) -> list[UUID]:
    return list(
        session.exec(
            select(ApplianceWifi.wifi_id).where(
                ApplianceWifi.appliance_id == appliance_id
            )
        ).all()
    )


def _links_for_ports(
    session: Session, port_ids: list[UUID]
) -> list[ApplianceLink]:
    """Every link with one of `port_ids` on EITHER endpoint."""
    if not port_ids:
        return []
    return session.exec(
        select(ApplianceLink).where(
            or_(
                ids_in(session, ApplianceLink.port_id, port_ids),
                ids_in(session, ApplianceLink.peer_port_id, port_ids),
            )
        )
    ).all()


def _serialize_appliances(session: Session, appliances: list[NetworkAppliance]) -> list[dict]:
    """Build the ApplianceRead payloads, attaching ports, links and wifi_ids
    server-side (no ORM relationships — mirrors how sites attach
    latest_speedtest). A fixed number of queries, however many appliances (#564)."""
    ids = [a.id for a in appliances]
    if not ids:
        return []
    ports: dict[UUID, list[AppliancePort]] = {i: [] for i in ids}
    owner: dict[UUID, UUID] = {}
    for p in session.exec(
        select_rows(AppliancePort).where(ids_in(session, AppliancePort.appliance_id, ids)).order_by(AppliancePort.number)
    ).all():
        ports[p.appliance_id].append(p)
        owner[p.id] = p.appliance_id
    wifis: dict[UUID, list[UUID]] = {i: [] for i in ids}
    for appliance_id, wifi_id in session.exec(
        select(ApplianceWifi.appliance_id, ApplianceWifi.wifi_id).where(ids_in(session, ApplianceWifi.appliance_id, ids))
    ).all():
        wifis[appliance_id].append(wifi_id)
    # Every link with one of the ports on EITHER endpoint: on both appliances
    # when it joins two of them, once when both ends are on one. By subquery:
    # the ports can be more than a statement takes parameters.
    links: dict[UUID, list[ApplianceLink]] = {i: [] for i in ids}
    ours = select(AppliancePort.id).where(ids_in(session, AppliancePort.appliance_id, ids))
    for ln in session.exec(
        select_rows(ApplianceLink).where(or_(ApplianceLink.port_id.in_(ours), ApplianceLink.peer_port_id.in_(ours)))
    ).all():
        for appliance_id in {owner.get(ln.port_id), owner.get(ln.peer_port_id)} - {None}:
            links[appliance_id].append(ln)
    addresses = load_appliance_addresses(session, ids)
    parents = load_parent_ids(session, ids)
    bridges = load_port_bridges(session, ids)
    public = addresses_by(session, PublicAddress.appliance_id, ids)
    ways_out, inside = way_out_network_ids(session, ids), cloud_subnet_ids(session, ids)
    return [
        _appliance_read(
            a, [_port_read(p, bridges[p.id]) for p in ports[a.id]], links[a.id], wifis[a.id], addresses[a.id],
            parents[a.id], public.get(a.id, []), ways_out.get(a.id, []), inside.get(a.id, []),
        )
        for a in appliances
    ]


def _serialize_appliance(session: Session, a: NetworkAppliance) -> dict:
    return _serialize_appliances(session, [a])[0]


# What a port's row holds itself, given as a dict like an interface's (`_STORED`
# in `routers/interfaces.py`, #753).
_PORT_STORED = tuple(AppliancePortRead.model_fields.keys() - {"bridges"})


def _port_read(port: AppliancePort, bridges: list[PortBridge]) -> AppliancePortRead:
    return AppliancePortRead.model_validate({**{name: getattr(port, name) for name in _PORT_STORED}, "bridges": bridges})


def _serialize_port(session: Session, port: AppliancePort) -> AppliancePortRead:
    return _port_read(port, load_port_bridges(session, [port.appliance_id])[port.id])


def _appliance_read(
    a: NetworkAppliance, ports: list[AppliancePortRead], links: list[ApplianceLink], wifi_ids: list[UUID],
    addresses: list[ApplianceAddress], parent_host_ids: list[UUID], public_addresses: list[str],
    way_outs: list[UUID], subnet_ids: list[UUID],
) -> dict:
    return {
        "id": a.id,
        "kind": a.kind,
        "name": a.name,
        "model": a.model,
        "description": a.description,
        "management_ip": a.management_ip,
        "management_mac": a.management_mac,
        "management_network_id": a.management_network_id,
        "managed": a.managed,
        "poe_needed": a.poe_needed,
        "wireless_uplink_id": a.wireless_uplink_id,
        "virtual": a.virtual,
        "integrated_ap": a.integrated_ap,
        "parent_host_id": a.parent_host_id,
        "parent_host_ids": parent_host_ids,
        "panel_layout": a.panel_layout,
        "ranges": a.ranges,
        "cloud_network_id": a.cloud_network_id,
        "public_addresses": public_addresses,
        "way_out_network_ids": way_outs,
        "subnet_ids": subnet_ids,
        "site_id": a.site_id,
        # An integration finds the rows it mirrored by these (#372).
        "external_source": a.external_source,
        "external_id": a.external_id,
        "user_id": a.user_id,
        "tenant_id": a.tenant_id,
        "created_by_token_id": a.created_by_token_id,
        "created_at": a.created_at,
        "updated_at": a.updated_at,
        "wifi_ids": wifi_ids,
        "addresses": [ApplianceAddressRead.model_validate(x, from_attributes=True) for x in addresses],
        "ports": ports,
        "links": [ApplianceLinkRead.model_validate(l, from_attributes=True) for l in links],
    }


def _replace_appliance_wifis(
    session: Session, appliance_id: UUID, wifi_ids: list[UUID]
) -> None:
    for r in session.exec(
        select(ApplianceWifi).where(ApplianceWifi.appliance_id == appliance_id)
    ).all():
        session.delete(r)
    for wid in set(wifi_ids):
        session.add(ApplianceWifi(appliance_id=appliance_id, wifi_id=wid))


def _scoped_port_of_appliance(
    session: Session, appliance: NetworkAppliance, port_id: UUID
) -> AppliancePort:
    """Resolve a port that MUST belong to `appliance`. 404 otherwise. The
    appliance itself is already scope-checked by the caller, so a port that
    belongs to it is implicitly in scope."""
    port = session.get(AppliancePort, port_id)
    if port is None or port.appliance_id != appliance.id:
        raise api_error("port_not_found")
    return port


def _is_intrinsic_uplink(appliance: NetworkAppliance, port: AppliancePort) -> bool:
    return appliance.kind == "ap" and port.number == AP_UPLINK_PORT_NUMBER


def _default_port(
    appliance: NetworkAppliance,
    number: int,
    defaults: AppliancePortDefaults | None,
    ctx: RequestContext,
) -> AppliancePort:
    """A new port with the bulk defaults (`port_count` on create, the panel
    save): speed / media NULL and PoE off unless given, role access."""
    d = defaults
    return AppliancePort(
        appliance_id=appliance.id,
        number=number,
        printed_number=number,
        speed=d.speed if d else None,
        media=d.media if d else None,
        poe=bool(d.poe) if (d and d.poe is not None) else False,
        poe_standard=d.poe_standard if d else None,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )


def printed_number_taken(
    session: Session, appliance_id: UUID, prefix: str, printed: int, exclude_port_id: UUID | None = None
) -> bool:
    """Whether another port of the appliance already prints `printed` after
    the same prefix (#519, #636)."""
    q = select(AppliancePort.id).where(
        AppliancePort.appliance_id == appliance_id,
        AppliancePort.number_prefix == prefix,
        AppliancePort.printed_number == printed,
    )
    if exclude_port_id is not None:
        q = q.where(AppliancePort.id != exclude_port_id)
    return session.exec(q).first() is not None


def _delete_port(
    session: Session, appliance: NetworkAppliance, port: AppliancePort
) -> None:
    """Delete one port of `appliance`, uncommitted. The DB cascade removes
    any link it is an endpoint of; its bond membership goes with the row.
    The ONE delete path: the port DELETE and the panel save both use it."""
    if _is_intrinsic_uplink(appliance, port):
        raise api_error("ap_uplink_intrinsic")
    session.delete(port)


def _assert_wan_allowed(appliance: NetworkAppliance, role: str | None) -> None:
    """Only routers may have WAN ports."""
    if role == "wan" and appliance.kind != "router":
        raise api_error("wan_port_router_only")


def _refuse_on_virtual(appliance: NetworkAppliance, values: dict) -> None:
    """A virtual appliance's port is a virtual NIC (#584): no speed, media,
    PoE or VLANs there (its VLAN is its bridge's), nor turned off like a
    socket is (#707), and no MAC or bridge on a front panel's port. Saying none is always fine."""
    if appliance.virtual and any(
        values.get(k)
        for k in ("speed", "media", "poe", "poe_standard", "poe_needed", "untagged_vlan", "tagged_vlans",
                  "disabled")
    ):
        raise api_error("port_virtual")
    if not appliance.virtual and any(values.get(k) for k in ("mac", "bridge_interface_ids")):
        raise api_error("appliance_not_virtual")


def _assert_poe_needed_allowed(appliance: NetworkAppliance, poe_needed: str | None) -> None:
    """An access point says what it needs on itself (#583), any other
    appliance on the port that takes it (#634)."""
    if poe_needed is not None and appliance.kind == "ap":
        raise api_error("port_poe_needed_ap")


def _settle_poe(data: dict) -> None:
    """A write's `poe` and `poe_standard` agree (#583): a standard turns PoE
    on, turning PoE off clears the standard — also for a caller that only
    knows `poe`."""
    try:
        poe = poe_with_standard(data.get("poe"), data.get("poe_standard"))
    except ValueError as exc:
        raise from_value_error(exc) from exc
    if poe is not None:
        data["poe"] = poe
    if poe is False:
        data["poe_standard"] = None


def _port_is_linked(
    session: Session, port_id: UUID, exclude_link_id: UUID | None = None
) -> bool:
    """True if `port_id` is cabled — as either endpoint of any link."""
    stmt = select(ApplianceLink).where(
        or_(
            ApplianceLink.port_id == port_id,
            ApplianceLink.peer_port_id == port_id,
        )
    )
    if exclude_link_id is not None:
        stmt = stmt.where(ApplianceLink.id != exclude_link_id)
    return session.exec(stmt).first() is not None


def _port_is_connected(session: Session, port: AppliancePort) -> bool:
    """Cabled (either end), a bond member, or carrying an Internet uplink:
    what makes a port impossible to remove alone (#511)."""
    if port.bond_id is not None or _port_is_linked(session, port.id):
        return True
    return session.exec(select(Uplink).where(Uplink.port_id == port.id)).first() is not None


def _interface_is_linked(session: Session, interface_id: UUID) -> bool:
    """True if `interface_id` is cabled by EITHER an appliance link (as the
    host peer) OR a host-to-host link. The "cabled at most once" rule spans
    both tables (#74) — and an interface on a Wi-Fi is connected too (#204)."""
    if interface_on_wifi(session, interface_id):
        return True
    appliance_cabled = (
        session.exec(
            select(ApplianceLink).where(
                ApplianceLink.peer_interface_id == interface_id
            )
        ).first()
        is not None
    )
    if appliance_cabled:
        return True
    return (
        session.exec(
            select(HostLink).where(
                or_(
                    HostLink.interface_a_id == interface_id,
                    HostLink.interface_b_id == interface_id,
                )
            )
        ).first()
        is not None
    )


# ---------------------------------------------------------------------
# Appliance CRUD
# ---------------------------------------------------------------------

def _record_gateways(
    session: Session, ctx: RequestContext, payload: NetworkApplianceCreate | ApplianceUpdate,
    management: tuple[UUID | None, str | None],
) -> None:
    """The addresses the save asks to record as their network's gateway."""
    if payload.management_record_as_gateway:
        record_gateway(session, ctx, *management)
    for address in payload.addresses or ():
        if address.record_as_gateway:
            record_gateway(session, ctx, address.network_id, address.ip)


def _sends_addresses(payload: ApplianceUpdate, sent: dict) -> bool:
    return (
        payload.addresses is not None or payload.management_record_as_gateway
        or "management_ip" in sent or "management_network_id" in sent
    )


def _hold_appliance(
    session: Session, ctx: RequestContext, appliance_id: UUID, payload: ApplianceUpdate, sent: dict
) -> NetworkAppliance:
    """The appliance an edit is about, held and read again, after the site it
    moves to, the networks the addresses it sends are on and the nodes it is
    placed on (the one order): what it has besides what is sent decides too. Its site or its management network changed
    by another edit meanwhile, let go of everything and start again, like `hold_interface`.

    What a cloud site holds is judged whole (`_cloud.py`), so an edit of a
    component, or of who goes out through a router, holds its site as well;
    and one that moves holds the site it leaves, where something may name it."""
    while True:
        a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
        sites = {a.site_id, sent.get("site_id") or a.site_id}
        if len(sites) > 1 or is_cloud_kind(a.kind) or payload.way_out_network_ids is not None:
            for site_id in sites:
                scoped_get(session, Site, site_id, ctx, "site_not_found")
            hold_sites(session, sites)
            session.expire_all()
            for site_id in sites:
                scoped_get(session, Site, site_id, ctx, "site_not_found")
            a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
            if a.site_id not in sites:
                session.rollback()
                continue
        management_id = sent.get("management_network_id", a.management_network_id)
        ways_out, inside = payload.way_out_network_ids, payload.subnet_ids
        if (
            _sends_addresses(payload, sent) or payload.public_addresses
            or ways_out is not None or inside is not None
        ):
            further = {x.network_id for x in payload.addresses or ()}
            further |= networks_around(session, {sent.get("site_id") or a.site_id}, payload.public_addresses or ())
            if ways_out is not None:
                further |= {*ways_out, *way_out_network_ids(session, [a.id]).get(a.id, ())}
            if inside is not None:
                further |= {*inside, *cloud_subnet_ids(session, [a.id]).get(a.id, ())}
            hold_networks(session, ctx, management_id, further)
        hold_nodes(session, ctx, [*(payload.parent_host_ids or ()), payload.parent_host_id])
        if a.kind == "ap" and sent.get("wireless_uplink_id") is not None:
            hold_access_points(session, a, sent["wireless_uplink_id"])
        else:
            lock_row(session, NetworkAppliance, appliance_id, key_share=True)
        session.expire_all()
        a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
        if sent.get("management_network_id", a.management_network_id) == management_id:
            return a
        session.rollback()


def _write_cloud(
    session: Session, ctx: RequestContext, payload: NetworkApplianceCreate | ApplianceUpdate, a: NetworkAppliance,
    moved: bool = False,
) -> None:
    """What goes out through it and what is inside it, then the whole site as the save leaves it.
    The row is flushed and its site held."""
    if payload.way_out_network_ids is not None and a.kind in WAY_OUT_KINDS:
        set_way_out_networks(session, ctx, a, payload.way_out_network_ids)
    if payload.subnet_ids is not None and a.kind == "vnet":
        set_cloud_subnets(session, ctx, a, payload.subnet_ids)
    if moved:
        refuse_left_behind(session, a)
    check_stored_site(session, session.get(Site, a.site_id))


def _held_appliance(session: Session, ctx: RequestContext, appliance_id: UUID) -> NetworkAppliance:
    """The appliance whose ports are about to change, held before them: an
    edit of its addresses holds it first too, then the rows that name those
    ports, and so does the one that makes it virtual (#584)."""
    scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    lock_row(session, NetworkAppliance, appliance_id, key_share=True)
    session.expire_all()
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    refuse_cloud_ports(a)
    return a


@router.post("/api/appliances", status_code=201, response_model=ApplianceRead, tags=["appliances"])
def create_appliance(
    payload: NetworkApplianceCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`addresses` are its addresses besides the management one, each on a
    network. `record_as_gateway` makes an address the gateway of its network,
    where none is recorded (409 `network_gateway_recorded` otherwise).
    `virtual` is a router or a switch that runs as a VM, on
    `parent_host_ids` (physical hosts of one cluster), now on
    `parent_host_id` when that is known. `integrated_ap` is a router that is
    an access point too: it broadcasts `wifi_ids` and takes clients.

    At a cloud site (`cloud` on the site) it can be what the provider runs
    there: a virtual network (`vnet`, with its `subnet_ids` and, if you
    record them, the `ranges` they must fit in), an Internet gateway
    (`igw`), a NAT gateway (`natgw`), a VPN gateway (`vpngw`) or a load
    balancer (`lb`). It is always `virtual`, whatever is sent, and has no port,
    no management address and no Wi-Fi. `cloud_network_id` is the virtual
    network it belongs to; `public_addresses` are the last three's, and
    `way_out_network_ids` the subnets that go out through an Internet
    gateway, a NAT gateway or a router."""
    require_write(ctx)
    if payload.virtual:
        if payload.panel_layout is not None:
            raise api_error("appliance_virtual", name=payload.name)
        if payload.port_defaults is not None and any(payload.port_defaults.model_dump().values()):
            raise api_error("port_virtual")
    hold_site(session, ctx, payload.site_id)

    if payload.wifi_ids and not broadcasts(payload):
        raise api_error("wifi_ap_only")
    for wid in set(payload.wifi_ids):
        scoped_get(session, Wifi, wid, ctx, "wifi_ref_not_found", wifi_id=wid)

    management = (payload.management_network_id, payload.management_ip)
    try:
        validate_unmanaged(payload.managed, None, None, None, bool(payload.addresses))
    except ValueError as exc:
        raise from_value_error(exc) from exc
    if payload.cloud_network_id is not None:
        scoped_get(session, NetworkAppliance, payload.cloud_network_id, ctx, "cloud_network_not_found")
    hold_networks(session, ctx, management[0], {
        *(x.network_id for x in payload.addresses), *payload.way_out_network_ids, *payload.subnet_ids,
        *networks_around(session, [payload.site_id], payload.public_addresses),
    })
    validate_management_address(session, ctx, payload.management_ip, payload.management_network_id)
    refuse_same_address_twice(session, management, ((x.network_id, x.ip) for x in payload.addresses))
    hold_nodes(session, ctx, [*payload.parent_host_ids, payload.parent_host_id])
    check_wireless_uplink(session, ctx, payload.wireless_uplink_id, kind=payload.kind)

    db = NetworkAppliance(
        kind=payload.kind,
        name=payload.name,
        model=payload.model,
        description=payload.description,
        management_ip=payload.management_ip,
        management_mac=payload.management_mac,
        management_network_id=payload.management_network_id,
        managed=payload.managed,
        poe_needed=payload.poe_needed,
        wireless_uplink_id=payload.wireless_uplink_id,
        virtual=payload.virtual,
        integrated_ap=payload.integrated_ap,
        ranges=payload.ranges,
        cloud_network_id=payload.cloud_network_id,
        site_id=payload.site_id,
        external_source=payload.external_source,
        external_id=payload.external_id,
        panel_layout=payload.panel_layout.model_dump() if payload.panel_layout else None,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(db)
    session.flush()  # populate db.id

    # An access point always has its uplink (port 0): intrinsic to the
    # device, so it is never part of `port_count` (the client ports).
    if db.kind == "ap":
        session.add(
            AppliancePort(
                **intrinsic_uplink_values(
                    db.id, user_id=db.user_id, tenant_id=db.tenant_id,
                    created_by_token_id=db.created_by_token_id,
                )
            )
        )

    # Bulk-create client ports 1..port_count with the supplied defaults.
    # (The SPA no longer sends it — a new appliance starts empty and gets its
    # ports from the panel layout, #177 — but integrations and scripts do.)
    if payload.port_count:
        for n in range(1, payload.port_count + 1):
            session.add(_default_port(db, n, payload.port_defaults, ctx))

    for wid in set(payload.wifi_ids):
        session.add(ApplianceWifi(appliance_id=db.id, wifi_id=wid))
    if payload.public_addresses:
        set_machine_addresses(
            session, ctx, owner_fields(ctx), db, db.site_id, payload.public_addresses,
            own_ips=[x.ip for x in payload.addresses],
        )
    replace_addresses(session, ctx, db.id, payload.addresses)
    _record_gateways(session, ctx, payload, management)
    if is_cloud_kind(db.kind) or payload.way_out_network_ids:
        _write_cloud(session, ctx, payload, db)
    if payload.virtual and not is_cloud_kind(db.kind):
        write_placement(session, ctx, db, payload.model_dump(
            include={"parent_host_ids", "parent_host_id"}, exclude_unset=True,
        ))

    session.commit()
    session.refresh(db)
    return _serialize_appliance(session, db)


@router.post(
    "/api/appliances/{appliance_id}/duplicate", status_code=201, response_model=ApplianceRead, tags=["appliances"]
)
def duplicate_appliance(
    appliance_id: UUID,
    payload: ApplianceDuplicate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """A new appliance like this one: its kind, model, description and
    settings, its front panel, its ports with their settings and VLANs, the
    Wi-Fis it broadcasts. At the same site unless `site_id` says another;
    without the ports' labels when `copy_labels` is false.

    Not copied: addresses and MACs, cables, bonds, Internet lines, a wireless
    uplink, the nodes and bridges of a virtual one, `external_source` and
    `external_id`. A cloud component can't be duplicated (409). A caller who
    can't read or write all that is copied is refused (403)."""
    require_write(ctx)
    while True:
        original = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
        if is_cloud_kind(original.kind):
            raise api_error("appliance_cloud_duplicate")
        found_at = original.site_id
        site_id = payload.site_id or found_at
        hold_site(session, ctx, site_id)
        original = _held_appliance(session, ctx, appliance_id)
        if original.site_id == found_at:
            break
        # Moved meanwhile, wherever the copy goes: look again at whether they
        # see it (`_start_again` in `site_access.py`), and hold its new site.
        session.rollback()
    db = copy_appliance(session, ctx, original, name=payload.name, site_id=site_id, labels=payload.copy_labels)
    session.commit()
    session.refresh(db)
    return _serialize_appliance(session, db)


@router.get("/api/appliances", response_model=list[ApplianceRead], tags=["appliances"])
def read_appliances(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    external_source: Optional[str] = Query(default=None),
    kind: Annotated[Optional[list[ApplianceKind]], Query(max_length=8)] = None,
    site_id: Optional[UUID] = None,
    network_id: Optional[UUID] = None,
    wifi_id: Optional[UUID] = None,
):
    """`network_id`: the ones with an address on that network. `wifi_id`: the
    ones that broadcast that Wi-Fi."""
    statement = scope_list(select_rows(NetworkAppliance), NetworkAppliance, ctx)
    if kind:
        statement = statement.where(NetworkAppliance.kind.in_(kind))
    if site_id is not None:
        statement = statement.where(NetworkAppliance.site_id == site_id)
    if network_id is not None:
        seen = select(Network.id).where(Network.id == network_id)  # a hidden one is on nobody (#742)
        further = select(ApplianceAddress.appliance_id).where(ApplianceAddress.network_id.in_(seen))
        statement = statement.where(
            or_(NetworkAppliance.management_network_id.in_(seen), NetworkAppliance.id.in_(further))
        )
    if wifi_id is not None:
        seen = select(Wifi.id).where(Wifi.id == wifi_id)  # a hidden one is on no appliance (#742)
        on_air = select(ApplianceWifi.appliance_id).where(ApplianceWifi.wifi_id.in_(seen))
        statement = statement.where(NetworkAppliance.id.in_(on_air))
    if external_source is not None:
        statement = statement.where(
            NetworkAppliance.external_source == external_source
        )
    appliances = session.exec(statement).all()
    return _serialize_appliances(session, appliances)


@router.get(
    "/api/appliances/{appliance_id:uuid}",
    response_model=ApplianceRead,
    tags=["appliances"],
)
def read_appliance(
    appliance_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    return _serialize_appliance(session, a)


@router.put(
    "/api/appliances/{appliance_id:uuid}",
    response_model=ApplianceRead,
    tags=["appliances"],
)
def update_appliance(
    appliance_id: UUID,
    payload: ApplianceUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`addresses` replaces the addresses besides the management one, omitted
    or null keeps them. The addresses the save would leave are judged
    together, so it can swap the management one with another.
    `record_as_gateway` as on create. Making it `virtual` clears its front
    panel (layout, speed, media, PoE), and is refused while a port has a
    cable or it has a bond; making it physical clears its placement, and its
    ports' MACs and bridges. Turning a router's `integrated_ap` off removes
    the Wi-Fis it broadcasts, and is refused while an interface joins it by
    name or an access point is uplinked to it over the air.

    `public_addresses`, `way_out_network_ids` and `subnet_ids` replace the
    set, omitted or null keeps it: an address taken off stays at the site, on
    nobody, and a subnet left out goes back to "way out not recorded", or to
    no virtual network. A cloud component
    can't leave its site while another one, or a subnet, names it (409
    `cloud_component_in_use`). A router recorded on a VIP keeps an address on
    the VIP's network (409 `appliance_holds_vip`)."""
    require_write(ctx)
    data = payload.model_dump(exclude_unset=True, exclude={
        "addresses", "management_record_as_gateway", "public_addresses", "way_out_network_ids",
        "subnet_ids", "kind",
    })
    a = _hold_appliance(session, ctx, appliance_id, payload, data)
    cloud = is_cloud_kind(a.kind)
    if payload.kind not in (None, a.kind) and (cloud or is_cloud_kind(payload.kind)):
        raise api_error("appliance_kind_cloud", name=a.name)
    try:
        validate_appliance_fields(a.kind, payload.model_dump(exclude_unset=True))
    except ValueError as exc:
        raise from_value_error(exc) from exc
    if data.get("cloud_network_id") is not None:
        scoped_get(session, NetworkAppliance, data["cloud_network_id"], ctx, "cloud_network_not_found")
    moved = data.get("site_id", a.site_id) != a.site_id
    if cloud:
        data.pop("virtual", None)  # always, whatever is sent
    new_wifi_ids = data.pop("wifi_ids", None)
    placement = {k: data.pop(k) for k in ("virtual", "parent_host_ids", "parent_host_id") if k in data}
    integrated_ap = data.get("integrated_ap", a.integrated_ap)
    try:
        validate_integrated_ap(a.kind, integrated_ap, placement.get("virtual", a.virtual))
    except ValueError as exc:
        raise from_value_error(exc) from exc
    if a.integrated_ap and not integrated_ap:
        n = uplinked_to(session, a.id)
        if n:
            raise api_error(
                "integrated_ap_has_uplinks",
                count=n,
                detail=f"{n} access point{'s are' if n > 1 else ' is'} uplinked to this router over the air: move {'them' if n > 1 else 'it'} first",
            )
        if new_wifi_ids is None:
            new_wifi_ids = []  # without its radio it broadcasts nothing
    # exclude_unset is recursive: store the layout whole, defaults included,
    # so the row (and the export) never depends on the read model filling in.
    if payload.panel_layout is not None:
        if placement.get("virtual", a.virtual):
            raise api_error("appliance_virtual", name=a.name)
        try:
            refuse_empty_panel(a.kind, payload.panel_layout)
        except ValueError as exc:
            raise from_value_error(exc) from exc
        data["panel_layout"] = payload.panel_layout.model_dump()

    if payload.addresses is not None:
        further = [(x.network_id, x.ip) for x in payload.addresses]
    else:
        further = [(x.network_id, x.ip) for x in load_appliance_addresses(session, [a.id])[a.id]]

    # Unmanaged (#529) = no management address, on the merged row: the
    # update is partial, so turning it off alone must find the stored IP.
    try:
        validate_unmanaged(
            data.get("managed", a.managed),
            data.get("management_ip", a.management_ip),
            data.get("management_mac", a.management_mac),
            data.get("management_network_id", a.management_network_id),
            bool(further),
        )
    except ValueError as exc:
        raise from_value_error(exc) from exc

    if data.get("poe_needed") is not None and a.kind != "ap":
        raise api_error("poe_needed_ap_only")

    if "site_id" in data and data["site_id"] is not None:
        scoped_get(session, Site, data["site_id"], ctx, "site_not_found")
        # an AP carries its pinned clients' networks only on their site (#207)
        if data["site_id"] != a.site_id:
            n = pinned_off_site(session, ap_id=a.id, site_id=data["site_id"])
            if n:
                raise api_error(
                    "ap_clients_pinned_off_site",
                    count=n,
                    detail=f"{n} interface{'s are' if n > 1 else ' is'} pinned to this access point on a network of its site: move {'them' if n > 1 else 'it'} first",
                )

    # Re-validate the management IP whenever the IP or its network changes,
    # using the merged (effective) values.
    management = (
        data.get("management_network_id", a.management_network_id), data.get("management_ip", a.management_ip)
    )
    if "management_ip" in data or "management_network_id" in data:
        validate_management_address(session, ctx, management[1], management[0], a.id)
    if _sends_addresses(payload, data):
        refuse_same_address_twice(session, management, further)
    if payload.public_addresses is not None and a.kind in CLOUD_ADDRESS_KINDS:
        set_machine_addresses(
            session, ctx, owner_fields(ctx), a, data.get("site_id", a.site_id), payload.public_addresses,
            own_ips=[ip for _, ip in further],
        )
    if payload.addresses is not None:
        replace_addresses(session, ctx, a.id, payload.addresses)
    refuse_leaving_vips(session, a, {n for n, ip in (management, *further) if n is not None and ip is not None})
    _record_gateways(session, ctx, payload, management)

    # Replace the set of Wi-Fis it broadcasts (kind is immutable, so check the
    # row's kind).
    if new_wifi_ids is not None:
        if new_wifi_ids and a.kind != "ap" and not integrated_ap:
            raise api_error("wifi_ap_only")
        for wid in set(new_wifi_ids):
            scoped_get(session, Wifi, wid, ctx, "wifi_ref_not_found", wifi_id=wid)
        # A client pinned to this AP on a Wi-Fi it stops broadcasting (#204)
        dropped = set(_wifi_ids_for_appliance(session, a.id)) - set(new_wifi_ids)
        n = wifi_users_pinned(session, a.id, dropped)
        if n:
            raise api_error(
                "ap_clients_pinned_wifi",
                count=n,
                detail=f"{n} interface{'s are' if n > 1 else ' is'} pinned to this access point on a Wi-Fi it would stop broadcasting: move {'them' if n > 1 else 'it'} first",
            )
        _replace_appliance_wifis(session, a.id, new_wifi_ids)

    check_wireless_uplink(session, ctx, data.get("wireless_uplink_id"), kind=a.kind, ap_id=a.id)

    for key, value in data.items():
        setattr(a, key, value)
    if placement and not cloud:
        write_placement(session, ctx, a, placement)

    session.add(a)
    if cloud or moved or payload.way_out_network_ids is not None:
        session.flush()
        _write_cloud(session, ctx, payload, a, moved)
    session.commit()
    session.refresh(a)
    return _serialize_appliance(session, a)


@router.delete("/api/appliances/{appliance_id:uuid}", tags=["appliances"])
def delete_appliance(
    appliance_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB cascade removes the appliance's ports (and their links), its
    addresses and its appliance_wifi rows. The subnets that go out through it
    go back to "way out not recorded", those of a virtual network stay in
    none, and its public addresses stay at the site, on nobody."""
    require_write(ctx)
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    # The subnets that name it change with it: the site first, like whoever
    # writes a way out.
    hold_sites(session, [a.site_id])
    lock_rows(session, Network, or_(Network.way_out_id == a.id, Network.cloud_network_id == a.id))
    session.delete(a)
    session.commit()
    return {"message": "Appliance deleted"}


# ---------------------------------------------------------------------
# Ports (nested under an appliance)
# ---------------------------------------------------------------------

@router.get(
    "/api/appliances/{appliance_id}/ports",
    response_model=list[AppliancePortRead],
    tags=["appliances"],
)
def read_ports(
    appliance_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    bridges = load_port_bridges(session, [a.id])
    return [_port_read(p, bridges[p.id]) for p in _ports_for_appliance(session, a.id)]


@router.post(
    "/api/appliances/{appliance_id}/ports", status_code=201,
    response_model=AppliancePortRead,
    tags=["appliances"],
)
def create_port(
    appliance_id: UUID,
    payload: AppliancePortCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`number` is the port's place on the front panel. A virtual appliance's
    port is one of its virtual NICs: its place defaults to the next free one,
    and it has a `mac` and the bridges of its nodes it is on
    (`bridge_interface_ids`) instead of a speed, a media and PoE."""
    require_write(ctx)
    hold_nodes(session, ctx, nodes_of_bridges(session, ctx, payload.bridge_interface_ids))
    a = _held_appliance(session, ctx, appliance_id)
    values = payload.model_dump(exclude={"bridge_interface_ids"})
    _refuse_on_virtual(a, {**values, "bridge_interface_ids": payload.bridge_interface_ids})
    number = payload.number
    if number is None:
        if not a.virtual:
            raise api_error("port_number_required")
        number = values["number"] = _next_free_place(session, a.id)
    _assert_wan_allowed(a, payload.role)
    _assert_poe_needed_allowed(a, payload.poe_needed)
    # Only an AP owns port 0: its uplink is intrinsic and lives there. On a
    # switch or a router port 0 is an ordinary port — plenty of vendors number
    # their first port 0 rather than 1, and refusing it made those devices
    # impossible to inventory as labelled (#135).
    if a.kind == "ap" and number == AP_UPLINK_PORT_NUMBER:
        raise api_error("port_zero_reserved")

    existing = session.exec(
        select(AppliancePort).where(
            AppliancePort.appliance_id == a.id,
            AppliancePort.number == number,
        )
    ).first()
    if existing is not None:
        raise api_error("port_number_taken", number=number)

    # #519: a caller that only knows `number` gets it printed, unless another
    # port already prints it — never a 409 for a field it didn't send.
    if "printed_number" not in payload.model_fields_set:
        values["printed_number"] = (
            None if printed_number_taken(session, a.id, payload.number_prefix, number) else number
        )
        if values["printed_number"] is None:
            values["number_prefix"] = ""
    elif payload.printed_number is None:
        if payload.number_prefix:
            raise api_error("port_prefix_without_number")
    elif printed_number_taken(session, a.id, payload.number_prefix, payload.printed_number):
        raise api_error(
            "port_printed_number_taken", printed_number=printed_name(payload.number_prefix, payload.printed_number)
        )

    port = AppliancePort(
        **values,
        appliance_id=a.id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(port)
    session.flush()
    write_port_bridges(session, ctx, a, port, payload.bridge_interface_ids)
    session.commit()
    session.refresh(port)
    return _serialize_port(session, port)


def _next_free_place(session: Session, appliance_id: UUID) -> int:
    taken = {p.number for p in _ports_for_appliance(session, appliance_id)}
    return next(n for n in count(1) if n not in taken)


@router.put(
    "/api/appliances/{appliance_id}/ports/{port_id}",
    response_model=AppliancePortRead,
    tags=["appliances"],
)
def update_port(
    appliance_id: UUID,
    port_id: UUID,
    payload: AppliancePortUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`bridge_interface_ids` (a virtual appliance's port) replaces the
    bridges it is on, omitted or null keeps them. `whole_bond` gives the VLANs
    sent to every port of its bond."""
    require_write(ctx)
    hold_nodes(session, ctx, nodes_of_bridges(session, ctx, payload.bridge_interface_ids or ()))
    a = _held_appliance(session, ctx, appliance_id)
    port = _scoped_port_of_appliance(session, a, port_id)

    data = payload.model_dump(exclude_unset=True)
    _refuse_on_virtual(a, data)
    bridge_ids = data.pop("bridge_interface_ids", None)
    remove_uplink = data.pop("remove_uplink", False)
    whole_bond = data.pop("whole_bond", False)
    _assert_wan_allowed(a, data.get("role", port.role))
    _assert_poe_needed_allowed(a, data.get("poe_needed"))
    # The intrinsic uplink keeps its identity (number 0, role uplink, no
    # printed number: it is named "Uplink", #519); speed, media, PoE and
    # label stay editable like on any port.
    if _is_intrinsic_uplink(a, port) and (
        data.get("number", port.number) != port.number
        or data.get("role", port.role) != "uplink"
        or data.get("printed_number") is not None
        or data.get("number_prefix")
    ):
        raise api_error("ap_uplink_fixed")
    if (
        a.kind == "ap"
        and data.get("number") == AP_UPLINK_PORT_NUMBER
        and not _is_intrinsic_uplink(a, port)
    ):
        raise api_error("port_zero_reserved")

    _settle_poe(data)
    # The combination that will be stored (#295), checked only when the
    # update touches it: renaming a port whose stored combination predates
    # the rule must still work.
    if {"speed", "media", "poe", "poe_needed", "role"} & data.keys():
        error = port_combination_invalid(
            data.get("speed", port.speed),
            data.get("media", port.media),
            data.get("poe", port.poe),
            data.get("role", port.role),
            data.get("poe_needed", port.poe_needed),
        )
        if error:
            raise from_value_error(error)
    # An uplink is a WAN port's (#361): it isn't dropped behind the user, only
    # when asked, in the one transaction that changes the port (#567).
    uplink = session.exec(select(Uplink).where(Uplink.port_id == port.id)).first()
    if uplink is not None and not remove_uplink and data.get("role", port.role) != "wan":
        raise api_error("port_has_uplink")
    # A cellular port is its own modem: its line goes through nothing (#749).
    if (
        uplink is not None and not remove_uplink
        and data.get("media", port.media) in PORT_CELLULAR_MEDIA and load_path(session, uplink)
    ):
        raise api_error("port_line_has_path")

    # Enforce per-appliance number uniqueness when the number changes.
    if "number" in data and data["number"] != port.number:
        clash = session.exec(
            select(AppliancePort).where(
                AppliancePort.appliance_id == a.id,
                AppliancePort.number == data["number"],
                AppliancePort.id != port.id,
            )
        ).first()
        if clash is not None:
            raise api_error("port_number_taken", number=data["number"])
        # #519: a script renumbering "port 5" to 7 still sees "Port 7", as
        # long as the two never parted.
        if "printed_number" not in data and port.printed_number == port.number:
            data["printed_number"] = data["number"]
    # The prefix goes with the number (#636): it leaves with it, and is kept
    # when only the number changes.
    printed = data.get("printed_number", port.printed_number)
    prefix = data.get("number_prefix", port.number_prefix)
    if printed is None:
        if data.get("number_prefix"):
            raise api_error("port_prefix_without_number")
        data["number_prefix"] = ""
    elif (prefix, printed) != (port.number_prefix, port.printed_number) and printed_number_taken(
        session, a.id, prefix, printed, exclude_port_id=port.id
    ):
        raise api_error("port_printed_number_taken", printed_number=printed_name(prefix, printed))

    if uplink is not None and remove_uplink:
        session.delete(uplink)
    for key, value in data.items():
        setattr(port, key, value)

    session.add(port)
    vlans = {k: data[k] for k in ("untagged_vlan", "tagged_vlans") if k in data}
    if whole_bond and vlans and port.bond_id is not None:
        for member in session.exec(select(AppliancePort).where(AppliancePort.bond_id == port.bond_id)).all():
            for key, value in vlans.items():
                setattr(member, key, value)
            session.add(member)
    if bridge_ids is not None:
        write_port_bridges(session, ctx, a, port, bridge_ids)
    session.commit()
    session.refresh(port)
    return _serialize_port(session, port)


@router.put(
    "/api/appliances/{appliance_id}/ports-poe",
    response_model=ApplianceRead,
    tags=["appliances"],
)
def update_ports_poe(
    appliance_id: UUID,
    payload: AppliancePortsPoe,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Give a group of ports the same PoE (#583): `poe` and, when known, its
    `poe_standard`. All or nothing: a port of another appliance is a 404 and a
    port that can't supply PoE (not copper, or it takes PoE, #634) a 422, with
    nothing written."""
    require_write(ctx)
    a = _held_appliance(session, ctx, appliance_id)
    if a.virtual:
        raise api_error("appliance_virtual", name=a.name)
    by_id = {p.id: p for p in _ports_for_appliance(session, a.id)}
    for port_id in set(payload.port_ids):
        port = by_id.get(port_id)
        if port is None:
            raise api_error("port_not_found")
        if payload.poe:
            error = port_combination_invalid(None, port.media, True, poe_needed=port.poe_needed)
            if error:
                raise from_value_error(error)
        port.poe = payload.poe
        port.poe_standard = payload.poe_standard
        session.add(port)
    session.commit()
    session.refresh(a)
    return _serialize_appliance(session, a)


@router.put(
    "/api/appliances/{appliance_id}/ports-vlans",
    response_model=ApplianceRead,
    tags=["appliances"],
)
def update_ports_vlans(
    appliance_id: UUID,
    payload: AppliancePortsVlans,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Change the VLANs of a group of ports (#632). What is omitted stays as
    each port has it. The tagged ones are set (`tagged_vlans`), added to what
    each port has (`add_tagged`) or taken off it (`remove_tagged`), one of the
    three. All or nothing: a port of another appliance is a 404, with nothing
    written."""
    require_write(ctx)
    a = _held_appliance(session, ctx, appliance_id)
    if a.virtual:
        raise api_error("appliance_virtual", name=a.name)
    by_id = {p.id: p for p in _ports_for_appliance(session, a.id)}
    add, remove = vlan_ranges.parse(payload.add_tagged or ""), vlan_ranges.parse(payload.remove_tagged or "")
    for port_id in set(payload.port_ids):
        port = by_id.get(port_id)
        if port is None:
            raise api_error("port_not_found")
        if "untagged_vlan" in payload.model_fields_set:
            port.untagged_vlan = payload.untagged_vlan
        if "tagged_vlans" in payload.model_fields_set:
            port.tagged_vlans = payload.tagged_vlans
        elif add or remove:
            tagged = vlan_ranges.to_text((vlan_ranges.parse(port.tagged_vlans or "") | add) - remove)
            if tagged and len(tagged) > vlan_ranges.VLAN_RANGES_MAX:
                raise api_error("vlan_ranges_too_long", max_length=vlan_ranges.VLAN_RANGES_MAX)
            port.tagged_vlans = tagged
        session.add(port)
    session.commit()
    session.refresh(a)
    return _serialize_appliance(session, a)


@router.put(
    "/api/appliances/{appliance_id}/ports-disabled",
    response_model=ApplianceRead,
    tags=["appliances"],
)
def update_ports_disabled(
    appliance_id: UUID,
    payload: AppliancePortsDisabled,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Record a group of ports as turned off on the device, or on again
    (#707). Their cables stay. All or nothing: a port of another appliance is
    a 404, with nothing written."""
    require_write(ctx)
    a = _held_appliance(session, ctx, appliance_id)
    if a.virtual:
        raise api_error("appliance_virtual", name=a.name)
    by_id = {p.id: p for p in _ports_for_appliance(session, a.id)}
    for port_id in set(payload.port_ids):
        port = by_id.get(port_id)
        if port is None:
            raise api_error("port_not_found")
        port.disabled = payload.disabled
        session.add(port)
    session.commit()
    session.refresh(a)
    return _serialize_appliance(session, a)


@router.put(
    "/api/appliances/{appliance_id}/ports/{port_id}/uplink",
    response_model=UplinkRead,
    tags=["appliances"],
)
def set_port_uplink(
    appliance_id: UUID,
    port_id: UUID,
    payload: PortUplinkWrite,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Record the Internet line a WAN port is on (#361): its `kind`
    (`fiber`, `dsl`, `cable`, `cellular`, `satellite`, `wireless`, `other`),
    its `role` (`primary`, `failover`, `balanced`), the `carrier`, the
    `public_addresses` that come in on it (IPs and subnets, the ones machines
    have included: one left out is deleted; omitted keeps them) and the
    subscription in Mbit/s.
    An address the site already has on no line moves onto this one, with
    whoever has it.
    Replaces the port's uplink whole; 422 unless the port is a WAN port, or
    `make_wan` makes it one in the same save."""
    require_write(ctx)
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    port = _scoped_port_of_appliance(session, a, port_id)
    hold_line(session, payload, a.site_id, _line_on(session, port))
    a = _held_appliance(session, ctx, appliance_id)
    port = _scoped_port_of_appliance(session, a, port_id)
    if port.role != "wan":
        if not payload.make_wan:
            raise api_error("uplink_needs_wan")
        _assert_wan_allowed(a, "wan")
        error = port_combination_invalid(port.speed, port.media, port.poe, "wan")
        if error:
            raise from_value_error(error)
        port.role = "wan"
        session.add(port)
    if payload.path and port.media in PORT_CELLULAR_MEDIA:
        raise api_error("path_on_cellular")
    return write_line(session, ctx, owner_fields(ctx), payload, _line_on(session, port), port_id=port.id)


def _line_on(session: Session, port: AppliancePort) -> Optional[Uplink]:
    return session.exec(select(Uplink).where(Uplink.port_id == port.id)).first()


@router.delete(
    "/api/appliances/{appliance_id}/ports/{port_id}/uplink",
    tags=["appliances"],
)
def delete_port_uplink(
    appliance_id: UUID,
    port_id: UUID,
    keep_addresses: bool = Query(False),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Forget the Internet line of a WAN port (#361); the port stays. Its
    public addresses go with it, unless `keep_addresses`: then they stay
    recorded at the site, on no line and on nobody."""
    require_write(ctx)
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    port = _scoped_port_of_appliance(session, a, port_id)
    if keep_addresses:
        hold_kept_addresses(session, _line_on(session, port))
        session.expire_all()
    row = _line_on(session, port)
    if row is None:
        raise api_error("uplink_not_found")
    if keep_addresses:
        keep_line_addresses(session, ctx, row)
    session.delete(row)
    session.commit()
    return {"message": "Uplink deleted"}


@router.delete(
    "/api/appliances/{appliance_id}/ports/{port_id}",
    tags=["appliances"],
)
def delete_port(
    appliance_id: UUID,
    port_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB cascade removes any link this port is an endpoint of."""
    require_write(ctx)
    a = _held_appliance(session, ctx, appliance_id)
    port = _scoped_port_of_appliance(session, a, port_id)
    _delete_port(session, a, port)
    session.commit()
    return {"message": "Port deleted"}


# ---------------------------------------------------------------------
# Front panel: layout + the ports it draws, in one transaction (#177)
# ---------------------------------------------------------------------

@router.put(
    "/api/appliances/{appliance_id}/panel",
    response_model=ApplianceRead,
    tags=["appliances"],
)
def update_panel(
    appliance_id: UUID,
    payload: AppliancePanelUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Store the front-panel layout and make the ports match it: create
    every number inside a block that has no port yet (with the
    `range_defaults` entry holding its number, else `port_defaults`),
    delete every port outside every block. All or nothing — everything is
    checked before the first write, and a failure after it rolls the whole
    save back.

    `panel_layout: null` is the default drawing, which draws every port:
    nothing is created or deleted. An access point's intrinsic uplink is
    never touched. The port API stays the per-port path (integrations);
    this is the one the SPA uses to add and remove ports."""
    require_write(ctx)
    a = _held_appliance(session, ctx, appliance_id)
    if a.virtual:
        raise api_error("appliance_virtual", name=a.name)
    layout = payload.panel_layout
    try:
        refuse_empty_panel(a.kind, layout)
    except ValueError as exc:
        raise from_value_error(exc) from exc
    ports = _ports_for_appliance(session, a.id)

    # Renumbering first (#512): everything after goes by the FINAL numbers.
    by_id = {p.id: p for p in ports}
    final = {p.id: p.number for p in ports}
    for move in payload.port_numbers:
        port = by_id.get(move.port_id)
        if port is None:
            raise api_error("port_not_found")
        if _is_intrinsic_uplink(a, port) or (a.kind == "ap" and move.number == AP_UPLINK_PORT_NUMBER):
            raise api_error("ap_uplink_fixed")
        final[port.id] = move.number
    seen: set[int] = set()
    for n in final.values():
        if n in seen:
            raise api_error("panel_port_numbers_collide", number=n)
        seen.add(n)
    moved = [p for p in ports if final[p.id] != p.number]

    to_create: list[int] = []
    to_delete: list[AppliancePort] = []
    if layout is not None:
        wanted: set[int] = set()
        holes: set[int] = set()
        for b in layout.blocks:
            wanted.update(range(b.first, b.last + 1))
            holes.update(b.holes)
            if len(wanted) - len(holes) > PANEL_PORTS_MAX:
                raise api_error("panel_too_many_ports", max_ports=PANEL_PORTS_MAX)
        # A move lands inside a block; on a hole it is removed with the hole.
        for p in moved:
            if final[p.id] not in wanted:
                raise api_error("panel_port_move_outside_layout", number=final[p.id])
        wanted -= holes
        to_delete = [
            p for p in ports
            if final[p.id] not in wanted and not _is_intrinsic_uplink(a, p)
        ]
        # A hole removes ONE port, chosen in the editor (#511): never one that
        # is connected. Shrinking a block still deletes behind its confirm.
        for p in to_delete:
            if final[p.id] in holes and _port_is_connected(session, p):
                raise api_error("panel_hole_port_connected", number=final[p.id])
        have = {final[p.id] for p in ports}
        to_create = sorted(
            n for n in wanted - have
            if not (a.kind == "ap" and n == AP_UPLINK_PORT_NUMBER)
        )

    # Printed numbers (#519), all decided before the first write: by final
    # place, the surviving ports keep theirs, the created ones print their
    # place when nobody else does, then the listed places override.
    deleted_ids = {p.id for p in to_delete}
    survivors_by_place = {final[p.id]: p for p in ports if p.id not in deleted_ids}
    # As (prefix, number), #636; no number, no prefix.
    Printed = tuple[str, Optional[int]]
    none: Printed = ("", None)
    printed: dict[int, Printed] = {
        n: (p.number_prefix, p.printed_number) for n, p in survivors_by_place.items()
    }
    listed: dict[int, Printed] = {}
    for e in payload.printed_numbers:
        prefix = printed.get(e.number, none)[0] if e.number_prefix is None else e.number_prefix
        listed[e.number] = none if e.printed_number is None else (prefix, e.printed_number)
    for n in listed:
        port = survivors_by_place.get(n)
        if port is not None and _is_intrinsic_uplink(a, port):
            raise api_error("ap_uplink_fixed")
        if port is None and n not in to_create:
            raise api_error("panel_printed_place_empty", number=n)
    used = {v for n, v in printed.items() if n not in listed} | set(listed.values())
    for n in to_create:
        printed[n] = none if ("", n) in used else ("", n)
    printed.update(listed)
    seen_printed: set[Printed] = set()
    for value in printed.values():
        if value == none:
            continue
        if value in seen_printed:
            raise api_error("port_printed_number_taken", printed_number=printed_name(*value))
        seen_printed.add(value)

    for port in to_delete:
        _delete_port(session, a, port)
    # Deletes first: a cascade must not meet a row this save just added.
    session.flush()
    # Two steps, so a shift never meets the unique (appliance, number) halfway.
    survivors = [p for p in moved if p not in to_delete]
    for i, p in enumerate(survivors):
        p.number = -(i + 1)
        session.add(p)
    session.flush()
    for p in survivors:
        p.number = final[p.id]
        session.add(p)
    session.flush()
    # Printed numbers in two steps too: a renumbering (1, 2, 3 → 2, 3, 1)
    # never meets the unique (appliance, prefix, printed_number) halfway.
    changing = [
        p for p in survivors_by_place.values() if printed[final[p.id]] != (p.number_prefix, p.printed_number)
    ]
    for p in changing:
        p.number_prefix, p.printed_number = none
        session.add(p)
    session.flush()
    for p in changing:
        p.number_prefix, p.printed_number = printed[final[p.id]]
        session.add(p)
    session.flush()
    for n in to_create:
        defaults = next(
            (r for r in payload.range_defaults if r.first <= n <= r.last),
            payload.port_defaults,
        )
        port = _default_port(a, n, defaults, ctx)
        port.number_prefix, port.printed_number = printed[n]
        session.add(port)

    a.panel_layout = layout.model_dump() if layout is not None else None
    session.add(a)
    session.commit()
    session.refresh(a)
    return _serialize_appliance(session, a)


# ---------------------------------------------------------------------
# Links / connections
# ---------------------------------------------------------------------

@router.post(
    "/api/appliances/{appliance_id}/ports/{port_id}/link", status_code=201,
    response_model=ApplianceLinkRead,
    tags=["appliances"],
)
def create_link(
    appliance_id: UUID,
    port_id: UUID,
    payload: ApplianceLinkCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Cable `port_id` to EITHER another appliance port OR a host interface
    (the model enforces exactly one peer). Each endpoint is cabled at most
    once, and a virtual appliance's port never is. `path`: the in-line devices
    the cable passes through (#749), in order from this port outwards."""
    require_write(ctx)
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    refuse_cloud_ports(a)
    port = _scoped_port_of_appliance(session, a, port_id)
    owners = {a.id}
    if payload.peer_port_id is not None:
        owners.add(scoped_get(session, AppliancePort, payload.peer_port_id, ctx, "peer_port_not_found").appliance_id)
    # Held before the check: one of them may be on its way to virtual (#584).
    for owner_id in sorted(owners):
        lock_row(session, NetworkAppliance, owner_id, key_share=True)
    # So is the interface: another cable or a Wi-Fi may be on its way to it (#726).
    if payload.peer_interface_id is not None:
        lock_row(session, Interface, payload.peer_interface_id, key_share=True)
    session.expire_all()
    if session.exec(
        select(NetworkAppliance.id).where(NetworkAppliance.id.in_(owners), NetworkAppliance.virtual)
    ).first() is not None:
        raise api_error("port_virtual")

    if _port_is_linked(session, port.id):
        raise api_error("port_already_connected")

    if payload.peer_port_id is not None:
        if payload.peer_port_id == port.id:
            raise api_error("port_link_to_self")
        peer = scoped_get(
            session, AppliancePort, payload.peer_port_id, ctx, "peer_port_not_found"
        )
        if _port_is_linked(session, peer.id):
            raise api_error("peer_port_already_connected")
        ends = (port, peer)
    else:
        peer_iface = scoped_get(
            session,
            Interface,
            payload.peer_interface_id,
            ctx,
            "peer_interface_not_found",
        )
        if _interface_is_linked(session, peer_iface.id):
            raise api_error("peer_interface_already_connected")
        ends = (port,)
    ap_name = over_air(session, *ends)
    if ap_name is not None:
        raise api_error("uplink_over_air", name=ap_name)

    link = ApplianceLink(
        port_id=port.id,
        peer_port_id=payload.peer_port_id,
        peer_interface_id=payload.peer_interface_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(link)
    if payload.path:
        set_path(session, ctx, link, payload.path)
    session.commit()
    session.refresh(link)
    return link


def _link_on(session: Session, port: AppliancePort) -> Optional[ApplianceLink]:
    return session.exec(
        select(ApplianceLink).where(or_(ApplianceLink.port_id == port.id, ApplianceLink.peer_port_id == port.id))
    ).first()


@router.put(
    "/api/appliances/{appliance_id}/ports/{port_id}/link/path",
    response_model=PathRead,
    tags=["appliances"],
)
def set_port_link_path(
    appliance_id: UUID,
    port_id: UUID,
    payload: PathWrite,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Replace what the cable in this port passes through (#749), in order from
    this port outwards; an empty list is no path. The cable stays as it is."""
    require_write(ctx)
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    port = _scoped_port_of_appliance(session, a, port_id)
    link = _link_on(session, port)
    if link is None:
        raise api_error("port_not_connected")
    hold_and_refresh(session, link)
    turned = link.peer_port_id == port.id
    set_path(session, ctx, link, payload.path, turned=turned)
    session.commit()
    return PathRead(path=read_path(load_path(session, link, turned=turned)))


@router.delete(
    "/api/appliances/{appliance_id}/ports/{port_id}/link",
    tags=["appliances"],
)
def delete_link(
    appliance_id: UUID,
    port_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Remove the link where this port is an endpoint (port_id OR
    peer_port_id). What it passed through is free again (#749)."""
    require_write(ctx)
    a = scoped_get(session, NetworkAppliance, appliance_id, ctx, "appliance_not_found")
    port = _scoped_port_of_appliance(session, a, port_id)

    link = _link_on(session, port)
    if link is None:
        raise api_error("port_not_connected")

    session.delete(link)
    session.commit()
    return {"message": "Link removed"}


@router.get(
    "/api/appliance-links",
    response_model=list[ApplianceLinkRead],
    tags=["appliances"],
)
def read_links(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    host_id: Optional[UUID] = None,
):
    """Flat list of every link in scope, or of the ones that end at one host —
    handy for the topology diagram."""
    statement = scope_list(select(ApplianceLink), ApplianceLink, ctx)
    if host_id is not None:
        own = select(Interface.id).where(Interface.host_id == host_id)
        statement = statement.where(ApplianceLink.peer_interface_id.in_(own))
    return session.exec(statement).all()

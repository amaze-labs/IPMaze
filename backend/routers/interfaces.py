from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from api_errors import api_error, from_value_error
from sqlmodel import Session, select

from db_lock import lock_row
from db_types import select_rows
from models import (
    Bond,
    Interface,
    FirstInterface,
    InterfaceCreate,
    InterfaceRead,
    InterfaceUpdate,
    Host,
    HostInterfaceOrder,
    NETWORK_KIND_MESH,
    Network,
    PublicAddress,
    Uplink,
    UplinkRead,
    UplinkWrite,
    port_combination_invalid,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._ha import drop_stale_bridges
from routers._iface_order import interface_sort_key
from routers._iface_wifi import interface_ap_ids, set_interface_aps, validate_interface_wifi
from routers._ip_validation import hold_interface, hold_new_interface, validate_interface_placement
from routers._host_site import load_router_line_sites
from routers._public_addresses import (
    addresses_by,
    hold_kept_addresses,
    hold_line,
    hold_places,
    keep_line_addresses,
    machine_site,
    set_machine_addresses,
    take_own_ip,
    write_line,
)
from routers._scope import in_sites, owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# What a row holds itself. Given as a dict: `update=` on a row looks each field
# up through a wrapper in Python, half the time of a long list (#753).
_STORED = tuple(InterfaceRead.model_fields.keys() - {"wifi_ap_ids", "public_addresses"})


def _reads(session: Session, rows: list[Interface]) -> list[InterfaceRead]:
    """The rows as the API reads them, each with the APs it joins (#363) and
    its public addresses (#610)."""
    ids = [i.id for i in rows]
    aps = interface_ap_ids(session, ids)
    addresses = addresses_by(session, PublicAddress.interface_id, ids)
    return [
        InterfaceRead.model_validate({
            **{name: getattr(i, name) for name in _STORED},
            "wifi_ap_ids": sorted(aps[i.id], key=str), "public_addresses": addresses.get(i.id, []),
        })
        for i in rows
    ]


def _read(session: Session, row: Interface) -> InterfaceRead:
    return _reads(session, [row])[0]


def assert_interface_poe(host: Host, poe_needed: str | None, represents_bond_id: UUID | None = None) -> None:
    """PoE comes down a cable (#583): a VM's interface has none, and a bond's
    device is not a port — its members are."""
    if poe_needed is not None and (host.kind != "physical" or represents_bond_id is not None):
        raise api_error("interface_poe_not_physical")


def assert_interface_port(host: Host, has_port: bool, represents_bond_id: UUID | None = None) -> None:
    """A port's type and speed (#726) are a physical host's own network
    port's: a VM has no port, a bond's device row runs at what its members do.
    That it is not on a Wi-Fi either is `validate_interface_wifi`'s."""
    if has_port and (host.kind != "physical" or represents_bond_id is not None):
        raise api_error("interface_port_not_physical")


@router.post("/api/interfaces", status_code=201, response_model=InterfaceRead, tags=["interfaces"])
def create_interface(
    interface: InterfaceCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Add an interface to a host. `addressing` is `static` (an `ip` inside
    `network_id`), `dhcp` (a network, no `ip`: a lease that can change),
    `reserved` (on DHCP, but the server always gives it this `ip`) or `none`
    (no `ip`); omitted, it is inferred from `ip`: `static` or `none`. An
    address is unique in its network (409 `ip_used_by_*`) and never the
    network's gateway. A connection is a cable or a
    Wi-Fi (`wifi_id`, the network must be one of that Wi-Fi's), never both;
    `wifi_ap_ids` lists the APs it joins (each broadcasting the Wi-Fi on the
    network's site), empty for any of them. `poe_needed` is the PoE the device
    takes over this interface's cable, on a physical host only; `media` and
    `speed` are its port's, there too, and never with a Wi-Fi: they agree like
    an appliance port's, and PoE goes with RJ45 or with no media recorded. `public_addresses`
    are the public addresses and subnets it has: recorded at its site when they
    aren't yet."""
    require_write(ctx)
    scoped_get(session, Host, interface.host_id, ctx, "host_not_found")
    db_interface = add_interface(session, ctx, interface.host_id, interface)
    session.commit()
    session.refresh(db_interface)
    return _read(session, db_interface)


def hold_first_interface(session: Session, ctx: RequestContext, host_id: UUID, interface: FirstInterface) -> None:
    """What the first interface of a host being created needs held before the
    nodes it runs on: `add_interface` holds it again, after them."""
    if interface.public_addresses:
        _hold_addresses(session, interface.network_id, host_id, interface.public_addresses)
    if interface.network_id is not None:
        lock_row(session, Network, interface.network_id)


def add_interface(session: Session, ctx: RequestContext, host_id: UUID, interface: FirstInterface) -> Interface:
    """Checks and stores a new interface of this host, without committing. The
    host may be one this request has just made."""
    if interface.public_addresses:
        _hold_addresses(session, interface.network_id, host_id, interface.public_addresses)
    host = hold_new_interface(session, ctx, host_id, interface.network_id, set(interface.wifi_ap_ids))
    assert_interface_poe(host, interface.poe_needed)
    has_port = interface.media is not None or interface.speed is not None
    assert_interface_port(host, has_port)

    # Network optional; no network ⇒ no IP; with an IP: subnet + reserved
    # address checks and cross-table uniqueness. Shared with the bonds
    # router (a bond's device interface obeys the same rules).
    validate_interface_placement(
        session, ctx, interface.network_id, interface.ip,
        host=host, addressing=interface.addressing, public_addresses=interface.public_addresses,
    )
    validate_interface_wifi(
        session, ctx, interface_id=None, host_id=host_id,
        network_id=interface.network_id, wifi_id=interface.wifi_id,
        wifi_ap_ids=interface.wifi_ap_ids, has_port=has_port,
    )

    db_interface = Interface(
        **interface.model_dump(exclude={"host_id", "wifi_ap_ids", "wifi_ap_id", "public_addresses"}),
        host_id=host_id, tenant_id=ctx.tenant_id, **owner_fields(ctx),
    )
    session.add(db_interface)
    session.flush()
    set_interface_aps(session, db_interface.id, interface.wifi_ap_ids)
    take_own_ip(session, db_interface)
    _set_addresses(session, ctx, db_interface, interface.public_addresses)
    return db_interface


def _hold_addresses(session: Session, network_id, host_id, values: list[str]) -> None:
    """Hold the site its public addresses (#610) come in at, before anything
    the interface itself holds."""
    hold_places(session, [machine_site(session, network_id, host_id)], values, network_ids=[network_id])


def _set_addresses(session: Session, ctx: RequestContext, row: Interface, values: list[str]) -> None:
    set_machine_addresses(session, ctx, owner_fields(ctx), row, machine_site(session, row.network_id, row.host_id), values)


def _uplink(session: Session, interface_id: UUID) -> Uplink | None:
    return session.exec(select(Uplink).where(Uplink.interface_id == interface_id)).first()


def _refuse_line_on_mesh(session: Session, network_id: UUID | None) -> None:
    """An Internet line (#597) is where the Internet comes in; a mesh is a VPN
    on top of it."""
    network = session.get(Network, network_id) if network_id is not None else None
    if network is not None and network.kind == NETWORK_KIND_MESH:
        raise api_error("uplink_on_mesh_interface")


@router.put("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def update_interface(
    interface_id: UUID,
    interface: InterfaceUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    interface_db = scoped_get(
        session, Interface, interface_id, ctx, "interface_not_found"
    )

    update_data = interface.model_dump(exclude_unset=True)
    # Its public addresses (#610): replaced when given, null keeps them too.
    addresses = update_data.pop("public_addresses", None)
    # Its host too when it gets what only a physical one has (#583, #726, a
    # Wi-Fi included): it could become virtual meanwhile.
    physical_only = any(update_data.get(f) is not None for f in ("poe_needed", "media", "speed", "wifi_id"))
    interface_db = hold_interface(
        session, ctx, interface_db, update_data, with_host=addresses is not None or physical_only, with_aps=True,
        first=None if addresses is None else lambda i: _hold_addresses(
            session, update_data.get("network_id", i.network_id), update_data.get("host_id", i.host_id), addresses,
        ),
    )
    update_data.pop("wifi_ap_id", None)
    # The APs it joins (#363): replaced when given; dropped with the Wi-Fi
    # when it disconnects; else kept, and checked against the final row.
    new_aps = update_data.pop("wifi_ap_ids", None)
    final_wifi_id = update_data.get("wifi_id", interface_db.wifi_id)
    if new_aps is None:
        new_aps = [] if final_wifi_id is None else interface_ap_ids(session, [interface_db.id])[interface_db.id]

    host = session.get(Host, interface_db.host_id)
    if "host_id" in update_data:
        host = scoped_get(session, Host, update_data["host_id"], ctx, "host_not_found")

    if update_data.get("network_id") is not None and _uplink(session, interface_db.id) is not None:
        _refuse_line_on_mesh(session, update_data["network_id"])

    if {"host_id", "poe_needed"} & update_data.keys():
        assert_interface_poe(
            host,
            update_data.get("poe_needed", interface_db.poe_needed),
            interface_db.represents_bond_id,
        )
    final_media = update_data.get("media", interface_db.media)
    final_speed = update_data.get("speed", interface_db.speed)
    has_port = final_media is not None or final_speed is not None
    if {"host_id", "media", "speed"} & update_data.keys():
        assert_interface_port(host, has_port, interface_db.represents_bond_id)
    # The combination it would store, like an appliance port's: judged only
    # when the update touches it, an imported row still renames.
    if {"media", "speed", "poe_needed"} & update_data.keys():
        error = port_combination_invalid(
            final_speed, final_media, None, poe_needed=update_data.get("poe_needed", interface_db.poe_needed)
        )
        if error:
            raise from_value_error(error)

    # A bond's device interface (bond0) stays on the bond's host, and its
    # name IS the bond's name — renaming one renames the other so the pair
    # never drifts apart.
    if interface_db.represents_bond_id is not None:
        if (
            "host_id" in update_data
            and update_data["host_id"] != interface_db.host_id
        ):
            raise api_error("bond_device_host_fixed")
        if "name" in update_data and update_data["name"] != interface_db.name:
            bond = session.get(Bond, interface_db.represents_bond_id)
            if bond is not None:
                bond.name = update_data["name"]
                session.add(bond)
    # A bond's members are interfaces of the bond's host (`bonds.py`
    # `_collect_members`, and the importer): a member moved alone would split
    # the bond across two hosts (#395). Out of the bond first.
    if (
        interface_db.bond_id is not None
        and "host_id" in update_data
        and update_data["host_id"] != interface_db.host_id
    ):
        raise api_error("bond_member_host_fixed")

    final_network_id = update_data.get("network_id", interface_db.network_id)
    final_ip = update_data.get("ip", interface_db.ip)
    # Addressing follows the IP when the caller doesn't state one, so a client
    # written before the field still produces coherent rows: setting an
    # address on an addressless NIC makes it static, clearing a static one's
    # address makes it addressless. A `dhcp` or `reserved` row is never
    # re-inferred — moving it off DHCP is a decision, not a side effect: giving
    # the first an IP, or taking the second's away, is refused below.
    final_addressing = update_data.get("addressing", interface_db.addressing)
    if "addressing" not in update_data and "ip" in update_data:
        if final_ip is not None and interface_db.addressing == "none":
            final_addressing = "static"
        elif final_ip is None and interface_db.addressing == "static":
            final_addressing = "none"
        update_data["addressing"] = final_addressing
    # Same rules as create, excluding this row from the collision check so
    # an unchanged (network, ip) never collides with itself. A placement that
    # stays as it is isn't judged again: an interface the network's gateway
    # was set onto, or an old address outside the subnet, still renames (#554).
    if (final_network_id, final_ip, final_addressing) != (
        interface_db.network_id, interface_db.ip, interface_db.addressing
    ):
        validate_interface_placement(
            session, ctx, final_network_id, final_ip,
            host=host,
            exclude_interface_id=interface_db.id,
            addressing=final_addressing,
            public_addresses=addresses or (),
        )
    # The wireless connection (#204) holds against the final row: a network
    # or host change can break it as surely as a new Wi-Fi can.
    validate_interface_wifi(
        session, ctx, interface_id=interface_db.id,
        host_id=update_data.get("host_id", interface_db.host_id),
        network_id=final_network_id,
        wifi_id=final_wifi_id,
        wifi_ap_ids=new_aps,
        bond_id=interface_db.bond_id,
        represents_bond_id=interface_db.represents_bond_id,
        has_port=has_port,
    )

    # Intra-host bridge pointer (vmbr0 → vlan69): the target must be another
    # interface ON THE SAME HOST, and following the chain must not loop back.
    # Null detaches; omitted leaves the pointer untouched.
    if (
        "bridged_to_interface_id" in update_data
        and update_data["bridged_to_interface_id"] is not None
    ):
        target_id = update_data["bridged_to_interface_id"]
        if target_id == interface_db.id:
            raise api_error("bridge_to_self")
        target = scoped_get(
            session, Interface, target_id, ctx, "bridge_target_interface_not_found"
        )
        final_host_id = update_data.get("host_id", interface_db.host_id)
        if target.host_id != final_host_id:
            raise api_error("bridge_other_host")
        # Cycle walk: the NEW edge is self → target, so start from the target
        # and follow existing pointers; reaching self (or any visited node)
        # would close a loop. Also caps absurdly deep chains.
        visited = {interface_db.id}
        cursor: Interface | None = target
        for _ in range(32):
            if cursor is None:
                break
            if cursor.id in visited:
                raise api_error("bridge_chain_cycle")
            visited.add(cursor.id)
            if cursor.bridged_to_interface_id is None:
                break
            cursor = session.get(Interface, cursor.bridged_to_interface_id)
        else:
            raise api_error("bridge_chain_too_deep")

    # Moving the interface to another host invalidates same-host bridge
    # pointers: clear ours (unless an explicit one was just validated against
    # the new host above) and detach any interface bridged to this one.
    if (
        "host_id" in update_data
        and update_data["host_id"] != interface_db.host_id
    ):
        if "bridged_to_interface_id" not in update_data:
            interface_db.bridged_to_interface_id = None
        for r in session.exec(
            select(Interface).where(
                Interface.bridged_to_interface_id == interface_db.id
            )
        ).all():
            r.bridged_to_interface_id = None
            session.add(r)

    host_changes = "host_id" in update_data and update_data["host_id"] != interface_db.host_id
    for key, value in update_data.items():
        setattr(interface_db, key, value)

    session.add(interface_db)
    # Its bridge attachments held for the old host (#538).
    if host_changes:
        drop_stale_bridges(session, interface_db.host_id)
    set_interface_aps(session, interface_db.id, new_aps)
    session.flush()
    if {"ip", "network_id"} & update_data.keys():
        take_own_ip(session, interface_db)
    if addresses is not None:
        _set_addresses(session, ctx, interface_db, addresses)
    session.commit()
    session.refresh(interface_db)
    return _read(session, interface_db)


@router.get("/api/interfaces", response_model=list[InterfaceRead], tags=["interfaces"])
def read_interfaces(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    host_id: Optional[UUID] = None,
):
    statement = scope_list(select_rows(Interface), Interface, ctx)
    if host_id is not None:
        statement = statement.where(Interface.host_id == host_id)
    # Each host's interfaces in their order (#199), hosts kept together.
    return _reads(session, sorted(
        session.exec(statement).all(),
        key=lambda i: (str(i.host_id), *interface_sort_key(i)),
    ))


@router.put(
    "/api/hosts/{host_id}/interfaces/order",
    response_model=list[InterfaceRead],
    tags=["interfaces"],
)
def order_host_interfaces(
    host_id: UUID,
    payload: HostInterfaceOrder,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Put a host's interfaces in this order (#199): `interface_ids` must be
    exactly the host's interfaces, each once — a partial list would leave
    the rest's place undefined. An action, so 200."""
    require_write(ctx)
    scoped_get(session, Host, host_id, ctx, "host_not_found")
    rows = session.exec(
        scope_list(select(Interface), Interface, ctx).where(Interface.host_id == host_id)
    ).all()
    by_id = {i.id: i for i in rows}
    ids = payload.interface_ids
    if not all(in_sites(i, ctx) for i in rows):
        raise api_error("outside_your_sites")  # they can't name them all
    if len(set(ids)) != len(ids) or set(ids) != set(by_id):
        raise api_error("interface_order_incomplete")
    for position, iid in enumerate(ids):
        iface = by_id[iid]
        if iface.position != position:
            iface.position = position
            session.add(iface)
    session.commit()
    return _reads(session, [by_id[i] for i in ids])


@router.get("/api/interfaces/{interface_id}", response_model=InterfaceRead, tags=["interfaces"])
def read_interface(
    interface_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return _read(session, scoped_get(session, Interface, interface_id, ctx, "interface_not_found"))


@router.delete("/api/interfaces/{interface_id}", tags=["interfaces"])
def delete_interface(
    interface_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    interface_db = scoped_get(
        session, Interface, interface_id, ctx, "interface_not_found"
    )
    # The device row of a bond lives and dies with the bond.
    if interface_db.represents_bond_id is not None:
        raise api_error("bond_device_delete")

    session.delete(interface_db)
    session.commit()
    return {"message": "Interface deleted"}


@router.put("/api/interfaces/{interface_id}/uplink", response_model=UplinkRead, tags=["interfaces"])
def set_interface_uplink(
    interface_id: UUID,
    payload: UplinkWrite,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Record the Internet line a host's interface is on (#597): a machine
    connected directly to the Internet, a rented server or one on its own
    line. Same body as a port's line, replaced whole. In a bond the line
    belongs to the bond's own interface, not to a member; an interface on a
    mesh network has none."""
    require_write(ctx)
    interface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")
    interface = hold_interface(
        session, ctx, interface, {}, with_host=True,
        first=lambda i: hold_line(
            session, payload, load_router_line_sites(session, [i])[i.id], _uplink(session, i.id), i.network_id
        ),
    )
    if interface.bond_id is not None:
        raise api_error("uplink_on_bond_member")
    _refuse_line_on_mesh(session, interface.network_id)
    return write_line(
        session, ctx, owner_fields(ctx), payload, _uplink(session, interface.id), interface_id=interface.id
    )


@router.delete("/api/interfaces/{interface_id}/uplink", tags=["interfaces"])
def delete_interface_uplink(
    interface_id: UUID,
    keep_addresses: bool = Query(False),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Forget the Internet line of an interface (#597); the interface stays.
    Its public addresses go with it, unless `keep_addresses`: then they stay
    recorded at the site, on no line and on nobody."""
    require_write(ctx)
    interface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")
    interface = hold_interface(
        session, ctx, interface, {}, with_host=True,
        first=lambda i: hold_kept_addresses(session, _uplink(session, i.id), i.network_id) if keep_addresses else None,
    )
    row = _uplink(session, interface.id)
    if row is None:
        raise api_error("uplink_not_found")
    if keep_addresses:
        keep_line_addresses(session, ctx, row)
    session.delete(row)
    session.commit()
    return {"message": "Uplink deleted"}

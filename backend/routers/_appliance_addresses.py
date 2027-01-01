"""An appliance's addresses besides its management one (#624).

A router is `.1` in every network it routes: one `ApplianceAddress` row each.
The rules are a management address's, plus two: a network's own address and its
broadcast are refused, and the port, when recorded, is the appliance's. Whether
an address is its network's gateway is derived from `Network.gateway`, never
stored; recording it there is asked for explicitly, and only where the network
has none.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Iterable, Optional
from uuid import UUID

from sqlmodel import Session, select

from api_errors import api_error, from_value_error
from db_lock import lock_row
from db_types import ids_in
from models import (
    ApplianceAddress,
    ApplianceAddressWrite,
    AppliancePort,
    Network,
    Site,
    assert_ip_in_subnet,
    assert_network_coherent,
    find_ip_collision_in_network,
)
from routers._ip_validation import consume_reservation, validate_ip_in_network
from routers._mesh import refuse_mesh_network
from routers._public_addresses import Taker, address_sort_key
from routers._scope import scope_list, scoped_get, seen_ids


def load_appliance_addresses(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, list[ApplianceAddress]]:
    """Each appliance's further addresses, in address order: one query."""
    out: dict[UUID, list[ApplianceAddress]] = defaultdict(list)
    ids = set(appliance_ids)
    if ids:
        for row in session.exec(
            select(ApplianceAddress).where(ids_in(session, ApplianceAddress.appliance_id, ids))
        ).all():
            out[row.appliance_id].append(row)
    for rows in out.values():
        rows.sort(key=lambda r: (address_sort_key(r.ip), str(r.network_id)))
    return out


def hold_site(session: Session, ctx: Any, site_id: UUID) -> None:
    """The site an appliance is created at or moves to, before its networks:
    deleting a site holds it first, then the networks, then the appliances."""
    scoped_get(session, Site, site_id, ctx, "site_not_found")
    lock_row(session, Site, site_id, key_share=True)
    session.expire_all()
    scoped_get(session, Site, site_id, ctx, "site_not_found")


def hold_networks(
    session: Session, ctx: Any, management_id: Optional[UUID], further_ids: Iterable[UUID]
) -> None:
    """Every network a save puts an address on, before anything is read: by
    id, the one order. Only the caller's own are held; a further address on
    any other is a 404 here, the management one in its own check."""
    further = set(further_ids)
    wanted = select(Network.id).where(Network.id.in_(further | {management_id} - {None}))
    own = set(session.exec(scope_list(wanted, Network, ctx)).all())
    if further - seen_ids(session, Network, own, ctx):
        raise api_error("network_not_found")
    for network_id in sorted(own):
        lock_row(session, Network, network_id)


def _assert_free(session: Session, network: Network, ip: str, appliance_id: Optional[UUID]) -> None:
    collision = find_ip_collision_in_network(
        session, network.id, ip, exclude_appliance_id=appliance_id, taker=Taker(appliance_id=appliance_id),
    )
    if collision:
        raise collision


def validate_management_address(
    session: Session, ctx: Any, ip: Optional[str], network_id: Optional[UUID], appliance_id: Optional[UUID] = None,
) -> None:
    """With BOTH a management IP and a network: inside its subnet and free.
    The network's own address and its broadcast are not refused here."""
    if network_id is None:
        return
    network = scoped_get(session, Network, network_id, ctx, "management_network_not_found")
    refuse_mesh_network(network)
    if ip is None:
        return
    try:
        assert_ip_in_subnet(ip, network.subnet)
    except ValueError as exc:
        raise from_value_error(exc) from exc
    _assert_free(session, network, ip, appliance_id)
    consume_reservation(session, network_id, ip)


def refuse_same_address_twice(
    session: Session, management: tuple[Optional[UUID], Optional[str]], further: Iterable[tuple[UUID, str]]
) -> None:
    """Over the addresses the save would leave, so one save can swap the
    management address with a further one."""
    seen = {management} if None not in management else set()
    for pair in further:
        if pair in seen:
            network = session.get(Network, pair[0])
            raise api_error("appliance_address_twice", ip=pair[1], subnet=network.subnet if network else "")
        seen.add(pair)


def replace_addresses(
    session: Session, ctx: Any, appliance_id: UUID, addresses: list[ApplianceAddressWrite]
) -> None:
    """Make `addresses` the appliance's set. The networks are held
    (`hold_networks`), and so is the appliance. An address it already had is
    not judged again: a subnet edited since must not block the form."""
    stored = {
        (r.network_id, r.ip): r
        for r in session.exec(select(ApplianceAddress).where(ApplianceAddress.appliance_id == appliance_id)).all()
    }
    ports = set(session.exec(select(AppliancePort.id).where(AppliancePort.appliance_id == appliance_id)).all())
    for address in addresses:
        network = scoped_get(session, Network, address.network_id, ctx, "network_not_found")
        if address.port_id is not None and address.port_id not in ports:
            raise api_error("port_not_found")
        if (address.network_id, address.ip) in stored:
            continue
        refuse_mesh_network(network)
        validate_ip_in_network(address.ip, network, allow_gateway=True)
        _assert_free(session, network, address.ip, appliance_id)
        consume_reservation(session, network.id, address.ip)

    wanted = {(a.network_id, a.ip): a for a in addresses}
    for pair, row in stored.items():
        if pair not in wanted:
            session.delete(row)
    for (network_id, ip), address in wanted.items():
        row = stored.get((network_id, ip)) or ApplianceAddress(
            network_id=network_id, ip=ip, appliance_id=appliance_id
        )
        row.port_id = address.port_id
        session.add(row)


def record_gateway(session: Session, ctx: Any, network_id: Optional[UUID], ip: Optional[str]) -> None:
    """Make an address of the save its network's gateway, as the caller asked.
    One already recorded is never rewritten."""
    if network_id is None or ip is None:
        raise api_error("appliance_gateway_needs_address")
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    if network.gateway == ip:
        return
    if network.gateway is not None:
        raise api_error("network_gateway_recorded", subnet=network.subnet, gateway=network.gateway)
    try:
        assert_network_coherent(network.subnet, network.dhcp_start, network.dhcp_end, ip)
    except ValueError as exc:
        raise from_value_error(exc) from exc
    network.gateway = ip
    session.add(network)

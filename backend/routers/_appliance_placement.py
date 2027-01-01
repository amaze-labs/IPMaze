"""Where a virtual appliance runs (#584): its eligible nodes
(`appliance_parent`), the current one (`NetworkAppliance.parent_host_id`) and
the bridges of those nodes its ports are on (`appliance_port_bridge`).

The rules are a VM's and live in `_ha.py`; here is how an appliance's save
applies them. The nodes are held before the appliance (`hold_nodes`), by id: a
node's own edit holds the node, then writes the appliances placed on it.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Iterable, Optional
from uuid import UUID

from sqlmodel import Session, or_, select

from api_errors import api_error, from_value_error
from db_lock import lock_row
from db_types import ids_in
from dependencies import RequestContext
from models import (
    ApplianceLink,
    ApplianceParent,
    AppliancePort,
    AppliancePortBridge,
    Bond,
    Host,
    Interface,
    Network,
    NetworkAppliance,
    PortBridge,
    validate_virtual,
)
from routers._ha import drop_stale_port_bridges, eligible_node, placement_to_store, refuse_mixed_clusters
from routers._iface_label import interface_label
from routers._scope import scope_list, scoped_get


def load_parent_ids(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """Each appliance's eligible nodes, by hostname: one query."""
    out: dict[UUID, list[UUID]] = defaultdict(list)
    ids = set(appliance_ids)
    if ids:
        for appliance_id, host_id in session.exec(
            select(ApplianceParent.appliance_id, ApplianceParent.host_id)
            .join(Host, Host.id == ApplianceParent.host_id)
            .where(ids_in(session, ApplianceParent.appliance_id, ids))
            .order_by(Host.hostname, Host.id)
        ).all():
            out[appliance_id].append(host_id)
    return out


def load_port_bridges(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, list[PortBridge]]:
    """The bridges of these appliances' ports, by port: one query."""
    out: dict[UUID, list[PortBridge]] = defaultdict(list)
    ids = set(appliance_ids)
    if ids:
        for port_id, bridge, host, network in session.exec(
            select(AppliancePortBridge.port_id, Interface, Host, Network)
            .join(AppliancePort, AppliancePort.id == AppliancePortBridge.port_id)
            .join(Interface, Interface.id == AppliancePortBridge.bridge_interface_id)
            .join(Host, Host.id == Interface.host_id)
            .join(Network, Network.id == Interface.network_id, isouter=True)
            .where(ids_in(session, AppliancePort.appliance_id, ids))
            .order_by(Host.hostname, Interface.name, Interface.id)
        ).all():
            out[port_id].append(PortBridge(
                interface_id=bridge.id, label=interface_label(bridge, network), host_id=host.id, hostname=host.hostname,
            ))
    return out


def hold_nodes(session: Session, ctx: RequestContext, host_ids: Iterable[Optional[UUID]]) -> None:
    """Hold the nodes a save names, by id, before the appliance. Only the
    caller's own: another one is a 404 where the save reads it."""
    wanted = {h for h in host_ids if h is not None}
    if wanted:
        for host_id in sorted(session.exec(scope_list(select(Host.id).where(Host.id.in_(wanted)), Host, ctx)).all()):
            lock_row(session, Host, host_id, key_share=True)


def nodes_of_bridges(session: Session, ctx: RequestContext, interface_ids: Iterable[UUID]) -> list[UUID]:
    """The hosts these bridges are on, to hold them."""
    ids = set(interface_ids)
    if not ids:
        return []
    return list(session.exec(scope_list(select(Interface.host_id).where(Interface.id.in_(ids)), Interface, ctx)).all())


def refuse_connected(session: Session, appliance: NetworkAppliance) -> None:
    """A cable and a bond are a front panel's: an appliance with one can't
    become virtual, and nothing is dropped behind the user."""
    ports = select(AppliancePort.id).where(AppliancePort.appliance_id == appliance.id)
    for connected in (
        select(ApplianceLink.id).where(or_(ApplianceLink.port_id.in_(ports), ApplianceLink.peer_port_id.in_(ports))),
        select(Bond.id).where(Bond.appliance_id == appliance.id),
    ):
        if session.exec(connected.limit(1)).first() is not None:
            raise api_error("appliance_cabled", name=appliance.name)


def write_placement(session: Session, ctx: RequestContext, appliance: NetworkAppliance, sent: dict[str, Any]) -> None:
    """Make the appliance virtual or physical and place it as the save says
    (`virtual`, `parent_host_ids`, `parent_host_id`). It is flushed and held,
    and so are the nodes named."""
    virtual = sent.get("virtual", appliance.virtual)
    try:
        validate_virtual(
            appliance.kind, virtual, bool(sent.get("parent_host_ids")) or sent.get("parent_host_id") is not None
        )
    except ValueError as exc:
        raise from_value_error(exc) from exc
    if virtual != appliance.virtual:
        if virtual:
            refuse_connected(session, appliance)
            appliance.panel_layout = None
        for port in session.exec(select(AppliancePort).where(AppliancePort.appliance_id == appliance.id)).all():
            if virtual:
                port.speed = port.media = port.poe_standard = port.poe_needed = None
                port.poe = port.disabled = False
                port.untagged_vlan = port.tagged_vlans = None
            else:
                port.mac = None
            session.add(port)
        appliance.virtual = virtual
    nodes, current = placement_to_store(sent, appliance.parent_host_id) if virtual else ([], None)
    # Checked before the row names one: an unknown node is a 404.
    refuse_mixed_clusters([eligible_node(session, node_id, ctx) for node_id in nodes or ()])
    appliance.parent_host_id = current
    session.add(appliance)
    if nodes is None:
        return
    stored = {
        r.host_id: r
        for r in session.exec(select(ApplianceParent).where(ApplianceParent.appliance_id == appliance.id)).all()
    }
    for host_id, row in stored.items():
        if host_id not in nodes:
            session.delete(row)
    for host_id in nodes:
        if host_id not in stored:
            session.add(ApplianceParent(appliance_id=appliance.id, host_id=host_id))
    drop_stale_port_bridges(session, appliance.id)


def write_port_bridges(
    session: Session, ctx: RequestContext, appliance: NetworkAppliance, port: AppliancePort, bridge_ids: list[UUID]
) -> None:
    """Make these the bridges the port is on: interfaces of the nodes the
    appliance may run on, as for a VM's interface."""
    wanted = list(dict.fromkeys(bridge_ids))
    nodes = set(load_parent_ids(session, [appliance.id])[appliance.id]) if wanted else set()
    for bridge_id in wanted:
        bridge = scoped_get(session, Interface, bridge_id, ctx, "bridge_interface_not_found")
        if bridge.host_id not in nodes:
            raise api_error("bridge_not_on_parent")
    stored = {
        r.bridge_interface_id: r
        for r in session.exec(select(AppliancePortBridge).where(AppliancePortBridge.port_id == port.id)).all()
    }
    for bridge_id, row in stored.items():
        if bridge_id not in wanted:
            session.delete(row)
    for bridge_id in wanted:
        if bridge_id not in stored:
            session.add(AppliancePortBridge(port_id=port.id, bridge_interface_id=bridge_id))

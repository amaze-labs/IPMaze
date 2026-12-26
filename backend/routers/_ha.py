"""HA placement (VM → eligible parent nodes) is INDEPENDENT of the VM's own
cluster (#133): `Host.cluster_id` says what software a host runs, `host_parent`
says which physical nodes a VM may run on, and the two never compete for the
same field. A VM is not a member of the hypervisor cluster — it runs on top of
it — so a cluster's guests are DERIVED from the placement sets, never stored.

What must stay true is that the eligible nodes agree with EACH OTHER: they all
belong to the same cluster. That is what makes them credible failover peers for
one another, and what keeps a VM attributable to exactly one hypervisor
cluster. `routers/hosts.py` enforces it when parents are ASSIGNED.

This module keeps it true when a NODE's cluster changes afterwards. Call
`prune_inconsistent_parents` AFTER the new `cluster_id` is applied and flushed —
it can only tell what to drop once the move is visible. Deleting a whole cluster
moves every member to NULL together, so its nodes still agree and nothing is
dropped: that is deliberate, a VM keeps running where it runs even when the
cluster around it goes away.

A VM interface sits on a bridge of a node the VM may run on (`attach_bridge`).
Whatever ends that — the node leaves the placement, the VM stops being one, an
interface moves to another host — ends the attachment too: call
`drop_stale_bridges` after it. A row left behind made the workspace's own
backup refuse to import (#538).

A virtual appliance (#584) has a placement of its own (`appliance_parent`,
`appliance_port_bridge`) with these same rules, so everything here answers for
both.
"""

from typing import Optional
from uuid import UUID

from sqlalchemy.orm import aliased
from sqlmodel import Session, and_, or_, select

from api_errors import api_error
from dependencies import RequestContext
from models import (
    ApplianceParent,
    AppliancePort,
    AppliancePortBridge,
    Host,
    HostParent,
    Interface,
    InterfaceBridge,
    NetworkAppliance,
)
from routers._scope import scoped_get

# Who runs on nodes: the table of its eligible nodes, the columns that name it
# and the node there, and its own table (whose `parent_host_id` is the current
# node).
_PLACED = (
    (HostParent, HostParent.vm_host_id, HostParent.parent_host_id, Host),
    (ApplianceParent, ApplianceParent.appliance_id, ApplianceParent.host_id, NetworkAppliance),
)


def eligible_node(session: Session, node_id: UUID, ctx: RequestContext) -> Host:
    """A node something may run on: in the caller's scope, and physical."""
    node = scoped_get(session, Host, node_id, ctx, "parent_host_ref_not_found", host_id=node_id)
    if node.kind != "physical":
        raise api_error("parent_not_physical")
    return node


def refuse_mixed_clusters(nodes: list[Host]) -> None:
    """The eligible nodes agree with EACH OTHER (#133): one cluster, or none."""
    if len({n.cluster_id for n in nodes}) > 1:
        raise api_error("placement_mixed_clusters")


def placement_to_store(sent: dict, current: Optional[UUID]) -> tuple[Optional[list[UUID]], Optional[UUID]]:
    """The eligible set (None = it stays as it is) and the current node a save
    leaves, from the `parent_host_ids` / `parent_host_id` it sent and the
    `current` node stored.

    Never guesses the current node from the set: "unknown" is a real answer
    under HA, and a failover would make a guess a lie the API then presents as
    fact. Naming a node alone makes it the whole set; clearing it alone only
    forgets WHERE it runs, not where it may."""
    named = sent.get("parent_host_id")
    if sent.get("parent_host_ids") is not None:
        nodes = list(dict.fromkeys(sent["parent_host_ids"]))
        if not nodes:
            return [], None
        if "parent_host_id" in sent:
            if named is not None and named not in nodes:
                raise api_error("primary_parent_not_eligible")
            return nodes, named
        return nodes, current if current in nodes else None
    if "parent_host_id" in sent:
        return ([named] if named is not None else None), named
    return None, current


def runs_something(session: Session, node: Host) -> bool:
    """A VM or a virtual appliance may run on this node."""
    return any(
        session.exec(select(who).where(on == node.id).limit(1)).first() is not None for _, who, on, _ in _PLACED
    )


def drop_stale_bridges(session: Session, *host_ids) -> None:
    """Delete the bridge attachments of these hosts' interfaces, on either
    side, that no longer join a VM (or a virtual appliance) to one of its
    eligible nodes."""
    session.flush()
    vm_nic, bridge = aliased(Interface), aliased(Interface)
    rows = session.exec(
        select(InterfaceBridge, vm_nic.host_id, bridge.host_id)
        .join(vm_nic, vm_nic.id == InterfaceBridge.vm_interface_id)
        .join(bridge, bridge.id == InterfaceBridge.bridge_interface_id)
        .where(or_(vm_nic.host_id.in_(host_ids), bridge.host_id.in_(host_ids)))
    ).all()
    for row, vm_id, node_id in rows:
        vm = session.get(Host, vm_id)
        if vm is None or vm.kind != "virtual" or session.get(HostParent, (vm_id, node_id)) is None:
            session.delete(row)
    _drop_port_bridges(session, Interface.host_id.in_(host_ids))
    session.flush()


def drop_stale_port_bridges(session: Session, appliance_id: UUID) -> None:
    """The same, from the appliance's side: its placement changed."""
    session.flush()
    _drop_port_bridges(session, AppliancePort.appliance_id == appliance_id)
    session.flush()


def _drop_port_bridges(session: Session, which) -> None:
    for row in session.exec(
        select(AppliancePortBridge)
        .join(AppliancePort, AppliancePort.id == AppliancePortBridge.port_id)
        .join(Interface, Interface.id == AppliancePortBridge.bridge_interface_id)
        .outerjoin(ApplianceParent, and_(
            ApplianceParent.appliance_id == AppliancePort.appliance_id, ApplianceParent.host_id == Interface.host_id,
        ))
        .where(which, ApplianceParent.host_id.is_(None))
    ).all():
        session.delete(row)


def clear_ha_placement(session: Session, vm: Host) -> None:
    """Drop the whole placement: primary + eligible set. For when the host
    stops being a VM at all (kind flipped to physical) — nothing else clears a
    placement wholesale any more."""
    for r in session.exec(
        select(HostParent).where(HostParent.vm_host_id == vm.id)
    ).all():
        session.delete(r)
    vm.parent_host_id = None
    session.add(vm)


def prune_inconsistent_parents(session: Session, node: Host) -> None:
    """`node`'s cluster has just changed. Remove it from the eligible set of
    every VM and virtual appliance whose OTHER parents now sit in a different
    cluster — it stopped being a failover peer for them. One whose primary was
    this node falls back to "current node unknown", never to an arbitrary
    sibling.

    One that had this node as its ONLY parent keeps it: a lone node always
    agrees with itself, and its cluster is not the VM's business."""
    if node.kind != "physical":
        return
    pruned = False
    for model, who, on, placed_model in _PLACED:
        for r in session.exec(select(model).where(on == node.id).order_by(who)).all():
            placed_id = getattr(r, who.key)
            others = session.exec(
                select(Host).join(model, on == Host.id).where(who == placed_id, on != node.id)
            ).all()
            if all(o.cluster_id == node.cluster_id for o in others):
                continue
            session.delete(r)
            pruned = True
            placed = session.get(placed_model, placed_id)
            if placed is not None and placed.parent_host_id == node.id:
                placed.parent_host_id = None
                session.add(placed)
    session.flush()
    if pruned:
        drop_stale_bridges(session, node.id)

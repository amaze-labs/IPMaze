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
"""

from sqlmodel import Session, select

from models import Host, HostParent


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
    every VM whose OTHER parents now sit in a different cluster — it stopped
    being a failover peer for them. A VM whose primary was this node falls back
    to "current node unknown", never to an arbitrary sibling.

    A VM that had this node as its ONLY parent keeps it: a lone node always
    agrees with itself, and its cluster is not the VM's business."""
    if node.kind != "physical":
        return
    rows = session.exec(
        select(HostParent).where(HostParent.parent_host_id == node.id)
    ).all()
    for r in rows:
        siblings = session.exec(
            select(HostParent).where(
                HostParent.vm_host_id == r.vm_host_id,
                HostParent.parent_host_id != node.id,
            )
        ).all()
        others = [session.get(Host, s.parent_host_id) for s in siblings]
        if all(o is None or o.cluster_id == node.cluster_id for o in others):
            continue
        session.delete(r)
        vm = session.get(Host, r.vm_host_id)
        if vm is not None and vm.parent_host_id == node.id:
            vm.parent_host_id = None
            session.add(vm)
    session.flush()

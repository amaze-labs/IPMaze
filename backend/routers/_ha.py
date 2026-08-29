"""HA placement (VM → eligible parent nodes) is cluster-bound: a VM with
parent nodes belongs to a cluster, and every parent belongs to that same
cluster (routers/hosts.py enforces this when parents are ASSIGNED).

These helpers keep the invariant true when the cluster relationship changes
afterwards — a cluster is deleted, a host is detached from or moved between
clusters — so the database never holds a placement that the API (and the
importer) would refuse to create. Shared by routers/hosts.py and
routers/clusters.py; kept out of both to avoid a cross-router import.
"""

from sqlmodel import Session, select

from models import Host, HostParent


def clear_ha_placement(session: Session, vm: Host) -> None:
    """Drop the VM's whole placement: primary + eligible set."""
    for r in session.exec(
        select(HostParent).where(HostParent.vm_host_id == vm.id)
    ).all():
        session.delete(r)
    vm.parent_host_id = None
    session.add(vm)


def drop_parent_from_vms(session: Session, node: Host) -> None:
    """Remove a physical node from every VM's eligible set (it left the
    cluster whose VMs it hosted). A VM whose primary was this node falls
    back to another eligible node, or to none."""
    rows = session.exec(
        select(HostParent).where(HostParent.parent_host_id == node.id)
    ).all()
    vm_ids = {r.vm_host_id for r in rows}
    for r in rows:
        session.delete(r)
    session.flush()
    for vm_id in vm_ids:
        vm = session.get(Host, vm_id)
        if vm is None or vm.parent_host_id != node.id:
            continue
        vm.parent_host_id = session.exec(
            select(HostParent.parent_host_id).where(HostParent.vm_host_id == vm_id)
        ).first()
        session.add(vm)


def host_left_cluster(session: Session, host: Host) -> None:
    """Call when `host` is about to lose (or change) its cluster and the
    request didn't set parents explicitly: a VM loses its placement, a
    physical node stops being a parent."""
    if host.kind == "virtual":
        clear_ha_placement(session, host)
    else:
        drop_parent_from_vms(session, host)

"""A host's Site, derived — never stored (like the guest list of a cluster).

One rule for every caller (topology, host overview): an interface votes with
its network's site when the network is known and is not an overlay's own
range network (an overlay network lives at one arbitrary Site for schema
reasons; letting it vote makes every overlay member ambiguous). An interface
with no network votes with the site its public addresses come in at (#610: a
rented server that has nothing else). Exactly one distinct site wins, several
mean "no site".

A host with NO vote at all is where the others put it (`settle_host_sites`):
the nodes it may run on, else its cluster's other members. Never one whose own
votes disagree, and only on what those say by themselves, so nobody's guess
rests on another's.
"""

from collections import defaultdict
from typing import Iterable, Mapping, Optional
from uuid import UUID

from sqlalchemy import or_
from sqlmodel import Session, select

from db_types import ids_in
from models import (
    AppliancePort,
    Host,
    HostParent,
    Interface,
    Network,
    NetworkAppliance,
    Overlay,
    PublicAddress,
    Uplink,
)


def derive_host_sites(
    interfaces: Iterable, networks_by_id: Mapping, overlay_network_ids: set,
    address_sites: Optional[Mapping[UUID, set[UUID]]] = None,
) -> dict[UUID, UUID | None]:
    """What the hosts' own votes say: a host is absent with no vote, None when
    they disagree. `settle_host_sites` completes it. `address_sites` is
    `public_address_sites` of the same interfaces."""
    address_sites = address_sites or {}
    votes: dict[UUID, set] = defaultdict(set)
    for iface in interfaces:
        nid = iface.network_id
        if nid is None and address_sites.get(iface.id):
            votes[iface.host_id].update(address_sites[iface.id])
        if nid is None or nid in overlay_network_ids:
            continue
        net = networks_by_id.get(nid)
        if net is None:
            continue
        votes[iface.host_id].add(net.site_id)
    return {hid: (next(iter(s)) if len(s) == 1 else None) for hid, s in votes.items()}


def router_line_site(
    interface: Interface, networks_by_id: Mapping, overlay_network_ids: set, host_sites: Mapping,
) -> Optional[UUID]:
    """Where an Internet line on a host's interface is, and with it
    its public addresses: the site of the interface's network, else (none, or
    a mesh range) the host's own."""
    net = networks_by_id.get(interface.network_id)
    site_id = net.site_id if net is not None and net.id not in overlay_network_ids else None
    return site_id or host_sites.get(interface.host_id)


def public_address_sites(session: Session, interfaces: Iterable[Interface]) -> dict[UUID, set[UUID]]:
    """The sites the public addresses of the interfaces with no network come
    in at. A line of a host counts for the site that NETWORKS alone give it:
    the host's own public addresses, or where other hosts are, would make a
    circle."""
    ids = [i.id for i in interfaces if i.network_id is None]
    if not ids:
        return {}
    rows = session.exec(
        select(PublicAddress.interface_id, PublicAddress.site_id, PublicAddress.uplink_id)
        .where(ids_in(session, PublicAddress.interface_id, ids))
    ).all()
    line_ids = {uplink_id for _, _, uplink_id in rows if uplink_id is not None}
    line_sites: dict[UUID, Optional[UUID]] = {}
    if line_ids:
        line_sites.update(session.exec(
            select(Uplink.id, NetworkAppliance.site_id)
            .join(AppliancePort, AppliancePort.id == Uplink.port_id)
            .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
            .where(ids_in(session, Uplink.id, line_ids))
        ).all())
        routers = dict(session.exec(
            select(Uplink.id, Interface)
            .join(Interface, Interface.id == Uplink.interface_id)
            .where(ids_in(session, Uplink.id, line_ids))
        ).all())
        by_interface = load_router_line_sites(session, routers.values(), networks_only=True)
        line_sites.update({line: by_interface[i.id] for line, i in routers.items()})
    out: dict[UUID, set[UUID]] = defaultdict(set)
    for interface_id, site_id, uplink_id in rows:
        site_id = site_id or line_sites.get(uplink_id)
        if site_id is not None:
            out[interface_id].add(site_id)
    return dict(out)


def _networks_of(session: Session, interfaces: Iterable[Interface]) -> tuple[dict[UUID, Network], set[UUID]]:
    """Their networks by id, and which of those never vote."""
    from routers._mesh import site_excluded_network_ids  # it imports this module

    ids = {i.network_id for i in interfaces if i.network_id is not None}
    if not ids:
        return {}, set()
    networks = session.exec(select(Network).where(ids_in(session, Network.id, ids))).all()
    overlays = session.exec(select(Overlay).where(ids_in(session, Overlay.network_id, ids))).all()
    return {n.id: n for n in networks}, site_excluded_network_ids(networks, overlays)


def _direct_sites(
    session: Session, host_ids: set[UUID], *, networks_only: bool = False
) -> dict[UUID, Optional[UUID]]:
    if not host_ids:
        return {}
    interfaces = session.exec(select(Interface).where(ids_in(session, Interface.host_id, host_ids))).all()
    return derive_host_sites(
        interfaces, *_networks_of(session, interfaces),
        None if networks_only else public_address_sites(session, interfaces),
    )


def settle_host_sites(
    session: Session, direct: Mapping[UUID, Optional[UUID]], host_ids: Iterable[UUID]
) -> dict[UUID, Optional[UUID]]:
    """`direct` (`derive_host_sites`) plus the hosts nothing votes for: the one
    site of the nodes each may run on, else, when those say nothing, the one
    site of its cluster's other members."""
    silent = {hid for hid in host_ids if hid not in direct}
    if not silent:
        return dict(direct)
    clusters = dict(session.exec(
        select(Host.id, Host.cluster_id).where(ids_in(session, Host.id, silent), Host.cluster_id.is_not(None))
    ).all())
    nodes: dict[UUID, set[UUID]] = defaultdict(set)
    for vm_id, node_id in session.exec(
        select(HostParent.vm_host_id, HostParent.parent_host_id).where(ids_in(session, HostParent.vm_host_id, silent))
    ).all():
        nodes[vm_id].add(node_id)
    members: dict[UUID, set[UUID]] = defaultdict(set)
    if clusters:
        for host_id, cluster_id in session.exec(
            select(Host.id, Host.cluster_id).where(ids_in(session, Host.cluster_id, clusters.values()))
        ).all():
            members[cluster_id].add(host_id)
    evidence = _direct_sites(session, set().union(*nodes.values(), *members.values()))
    out = dict(direct)
    for host_id in silent:
        site_id = settled_site(evidence, nodes[host_id], members[clusters.get(host_id)] - {host_id})
        if site_id is not None:
            out[host_id] = site_id
    return out


def settled_site(
    evidence: Mapping[UUID, Optional[UUID]], nodes: Iterable[UUID], members: Iterable[UUID]
) -> Optional[UUID]:
    """The site of a host nothing votes for, from what the others say by
    themselves (`evidence`): its nodes, else its cluster's other members."""
    for others in (nodes, members):
        said = {evidence[other] for other in others if other in evidence}
        if said:
            return next(iter(said)) if len(said) == 1 else None
    return None


def load_host_sites(
    session: Session, host_ids: Iterable[UUID], *, networks_only: bool = False
) -> dict[UUID, Optional[UUID]]:
    """The derived Site of these hosts (absent or None = no single site).
    The caller has already scope-checked them; what they touch is in the same
    scope."""
    host_ids = set(host_ids)
    direct = _direct_sites(session, host_ids, networks_only=networks_only)
    return direct if networks_only else settle_host_sites(session, direct, host_ids)


def hosts_maybe_at(session: Session, site_ids: Iterable[UUID]) -> set[UUID]:
    """Every host these sites may be the derived Site of, and some they are
    not (#754): whoever something votes for there, the VMs that may run on
    those, and the other members of their clusters. So that one site's hosts
    are found without working out everybody's: `load_host_sites` of these then
    decides, on all their votes."""
    site_ids = set(site_ids)
    if not site_ids:
        return set()
    on_network = set(session.exec(
        select(Interface.host_id).join(Network, Network.id == Interface.network_id)
        .where(ids_in(session, Network.site_id, site_ids)).distinct()
    ).all())
    lines = (
        select(Uplink.id).join(AppliancePort, AppliancePort.id == Uplink.port_id)
        .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
        .where(ids_in(session, NetworkAppliance.site_id, site_ids))
    )
    own_lines = session.exec(
        select(Uplink.id).join(Interface, Interface.id == Uplink.interface_id)
        .where(ids_in(session, Interface.host_id, on_network))
    ).all() if on_network else ()
    voted = on_network | set(session.exec(
        select(Interface.host_id).join(PublicAddress, PublicAddress.interface_id == Interface.id)
        .where(Interface.network_id.is_(None), or_(
            ids_in(session, PublicAddress.site_id, site_ids), PublicAddress.uplink_id.in_(lines),
            ids_in(session, PublicAddress.uplink_id, own_lines),
        )).distinct()
    ).all())
    if not voted:
        return set()
    guests = session.exec(
        select(HostParent.vm_host_id).where(ids_in(session, HostParent.parent_host_id, voted)).distinct()
    ).all()
    clusters = session.exec(
        select(Host.cluster_id).where(ids_in(session, Host.id, voted), Host.cluster_id.is_not(None)).distinct()
    ).all()
    members = session.exec(
        select(Host.id).where(ids_in(session, Host.cluster_id, clusters))
    ).all() if clusters else ()
    return voted.union(guests, members)


def load_router_line_sites(
    session: Session, interfaces: Iterable[Interface], *, networks_only: bool = False
) -> dict[UUID, Optional[UUID]]:
    """`router_line_site` of these interfaces, by interface id."""
    interfaces = list(interfaces)
    networks, excluded = _networks_of(session, interfaces)
    hosts = load_host_sites(session, {i.host_id for i in interfaces}, networks_only=networks_only)
    return {i.id: router_line_site(i, networks, excluded, hosts) for i in interfaces}

"""A host's Site, derived — never stored (like the guest list of a cluster).

One rule for every caller (topology, host overview): an interface votes with
its network's site when the network is known and is not an overlay's own
range network (an overlay network lives at one arbitrary Site for schema
reasons; letting it vote makes every overlay member ambiguous). An interface
with no network votes with the site its public addresses come in at (#610: a
rented server that has nothing else). Exactly one distinct site wins; zero or
several means "no site".
"""

from collections import defaultdict
from typing import Iterable, Mapping, Optional
from uuid import UUID

from sqlmodel import Session, select

from models import AppliancePort, Interface, Network, NetworkAppliance, Overlay, PublicAddress, Uplink


def derive_host_sites(
    interfaces: Iterable, networks_by_id: Mapping, overlay_network_ids: set,
    address_sites: Optional[Mapping[UUID, set[UUID]]] = None,
) -> dict[UUID, UUID | None]:
    """`address_sites` is `public_address_sites` of the same interfaces."""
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
    """Where an Internet line on a router host's interface is, and with it
    its public addresses: the site of the interface's network, else (none, or
    a mesh range) the host's own."""
    net = networks_by_id.get(interface.network_id)
    site_id = net.site_id if net is not None and net.id not in overlay_network_ids else None
    return site_id or host_sites.get(interface.host_id)


def public_address_sites(session: Session, interfaces: Iterable[Interface]) -> dict[UUID, set[UUID]]:
    """The sites the public addresses of the interfaces with no network come
    in at. A line of a router host counts for the site that NETWORKS alone
    give it: the host's own public addresses would make a circle."""
    ids = [i.id for i in interfaces if i.network_id is None]
    if not ids:
        return {}
    rows = session.exec(
        select(PublicAddress.interface_id, PublicAddress.site_id, PublicAddress.uplink_id)
        .where(PublicAddress.interface_id.in_(ids))
    ).all()
    line_ids = {uplink_id for _, _, uplink_id in rows if uplink_id is not None}
    line_sites: dict[UUID, Optional[UUID]] = {}
    if line_ids:
        line_sites.update(session.exec(
            select(Uplink.id, NetworkAppliance.site_id)
            .join(AppliancePort, AppliancePort.id == Uplink.port_id)
            .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
            .where(Uplink.id.in_(line_ids))
        ).all())
        routers = dict(session.exec(
            select(Uplink.id, Interface)
            .join(Interface, Interface.id == Uplink.interface_id)
            .where(Uplink.id.in_(line_ids))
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
    networks = session.exec(select(Network).where(Network.id.in_(ids))).all()
    overlays = session.exec(select(Overlay).where(Overlay.network_id.in_(ids))).all()
    return {n.id: n for n in networks}, site_excluded_network_ids(networks, overlays)


def load_host_sites(
    session: Session, host_ids: Iterable[UUID], *, networks_only: bool = False
) -> dict[UUID, Optional[UUID]]:
    """The derived Site of these hosts (absent or None = no single site).
    The caller has already scope-checked them; what they touch is in the same
    scope."""
    host_ids = set(host_ids)
    if not host_ids:
        return {}
    interfaces = session.exec(select(Interface).where(Interface.host_id.in_(host_ids))).all()
    return derive_host_sites(
        interfaces, *_networks_of(session, interfaces),
        None if networks_only else public_address_sites(session, interfaces),
    )


def load_router_line_sites(
    session: Session, interfaces: Iterable[Interface], *, networks_only: bool = False
) -> dict[UUID, Optional[UUID]]:
    """`router_line_site` of these interfaces, by interface id."""
    interfaces = list(interfaces)
    networks, excluded = _networks_of(session, interfaces)
    hosts = load_host_sites(session, {i.host_id for i in interfaces}, networks_only=networks_only)
    return {i.id: router_line_site(i, networks, excluded, hosts) for i in interfaces}

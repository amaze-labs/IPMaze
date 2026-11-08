"""A mesh VPN's address range is a `mesh` Network the overlay owns (#343).

The overlay router calls these inside the request's transaction; the caller
commits. Provider-agnostic like the rest of the overlay model.
"""

from ipaddress import ip_address, ip_network
from typing import Iterable, Optional
from uuid import UUID

from sqlmodel import Session, select

from api_errors import api_error
from dependencies import RequestContext
from models import NETWORK_KIND_MESH, Host, Interface, Network, Overlay
from routers._scope import owner_fields


def mesh_network_of(session: Session, overlay: Overlay) -> Optional[Network]:
    """The mesh network the overlay owns, if it has one."""
    if overlay.network_id is None:
        return None
    return session.get(Network, overlay.network_id)


def refuse_mesh_network(network: Network) -> None:
    """422 `not_on_mesh_network`: a VIP, a management IP or a reservation
    belongs to a site network, never to a mesh's range."""
    if network.kind == NETWORK_KIND_MESH:
        raise api_error("not_on_mesh_network")


def mesh_description(name: str) -> str:
    return f"Range of mesh {name}"


def ensure_mesh_network(
    session: Session, ctx: RequestContext, overlay: Overlay, subnet: str
) -> Network:
    """Create the overlay's mesh network over `subnet`, or move the existing
    one. Moving is refused (409 `mesh_address_outside`) while any interface
    on the network (bond device rows included) holds an address the new
    range does not contain. Keeps `overlay.subnet` equal to the network's."""
    network = mesh_network_of(session, overlay)
    if network is None:
        network = Network(
            subnet=subnet,
            kind=NETWORK_KIND_MESH,
            site_id=None,
            description=mesh_description(overlay.name),
            tenant_id=ctx.tenant_id,
            **owner_fields(ctx),
        )
        session.add(network)
        session.flush()
        overlay.network_id = network.id
    else:
        if network.kind != NETWORK_KIND_MESH:
            # A legacy link to a site network (#343 M12): not ours to move.
            raise api_error("overlay_legacy_link")
        new_net = ip_network(subnet, strict=False)
        rows = session.exec(
            select(Interface, Host)
            .join(Host, Host.id == Interface.host_id)
            .where(Interface.network_id == network.id, Interface.ip.is_not(None))
        ).all()
        for iface, host in rows:
            if ip_address(iface.ip) not in new_net:
                raise api_error(
                    "mesh_address_outside", ip=iface.ip, host=host.hostname, subnet=subnet
                )
        network.subnet = subnet
        network.description = mesh_description(overlay.name)
        session.add(network)
    overlay.subnet = subnet
    return network


def site_excluded_network_ids(
    networks: Iterable[Network], overlays: Iterable[Overlay]
) -> set[UUID]:
    """Networks that never vote on a host's Site and never count as its
    address: every mesh network, plus whatever an overlay still links through
    `network_id` (a legacy link to a site network, #343 M12)."""
    ids = {n.id for n in networks if n.kind == NETWORK_KIND_MESH}
    ids.update(o.network_id for o in overlays if o.network_id is not None)
    return ids

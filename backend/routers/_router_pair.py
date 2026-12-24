"""Routers behind one gateway VIP (CARP / VRRP), derived — never stored.

A VIP that is its network's gateway and runs on no cluster stands in front of
the router appliances (virtual or not) of the network's site that have an
address on it. Which one is active is nobody's to say here: a failover would
make a lie of it. Their Internet line is recorded once, on one of them.
"""

from collections import defaultdict
from typing import Optional
from uuid import UUID

from sqlmodel import Session, and_, exists, or_, select

from dependencies import RequestContext
from models import ApplianceAddress, Network, NetworkAppliance, Vip
from routers._scope import scope_list


def routers_behind_gateway_vips(
    session: Session, ctx: RequestContext, network_id: Optional[UUID] = None
) -> dict[UUID, list[NetworkAppliance]]:
    """Those routers by network, by name; only `network_id`'s when given."""
    further = exists().where(
        ApplianceAddress.appliance_id == NetworkAppliance.id, ApplianceAddress.network_id == Network.id
    )
    query = (
        select(Network.id, NetworkAppliance)
        .join(Vip, and_(Vip.network_id == Network.id, Vip.ip == Network.gateway))
        .join(NetworkAppliance, NetworkAppliance.site_id == Network.site_id)
        .where(
            Vip.cluster_id.is_(None),
            NetworkAppliance.kind == "router",
            or_(
                and_(NetworkAppliance.management_network_id == Network.id, NetworkAppliance.management_ip.is_not(None)),
                further,
            ),
        )
        .order_by(NetworkAppliance.name, NetworkAppliance.id)
    )
    if network_id is not None:
        query = query.where(Network.id == network_id)
    out: dict[UUID, list[NetworkAppliance]] = defaultdict(list)
    for nid, appliance in session.exec(scope_list(query, NetworkAppliance, ctx)).all():
        out[nid].append(appliance)
    return dict(out)


def fronts(session: Session, vip_network_id: UUID, vip_cluster_id: Optional[UUID], appliance: NetworkAppliance) -> bool:
    """A VIP of no cluster on a network the router has an address on is its
    pair's, on whichever side: the WAN one is not its network's gateway."""
    return vip_cluster_id is None and appliance.kind == "router" and (
        (appliance.management_network_id == vip_network_id and appliance.management_ip is not None)
        or session.exec(select(ApplianceAddress.appliance_id).where(
            ApplianceAddress.appliance_id == appliance.id, ApplianceAddress.network_id == vip_network_id,
        )).first() is not None
    )


def load_router_pairs(session: Session, ctx: RequestContext) -> dict[UUID, list[NetworkAppliance]]:
    """The OTHER routers behind the same gateway VIP, by appliance: absent
    when there are none."""
    found: dict[UUID, dict[UUID, NetworkAppliance]] = defaultdict(dict)
    for routers in routers_behind_gateway_vips(session, ctx).values():
        for one in routers:
            found[one.id].update({other.id: other for other in routers if other.id != one.id})
    return {
        aid: sorted(others.values(), key=lambda a: (a.name, str(a.id))) for aid, others in found.items() if others
    }

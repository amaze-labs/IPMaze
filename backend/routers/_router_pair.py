"""The routers that hold a VIP (CARP / VRRP), recorded per VIP (#664).

`VipAppliance` rows, the alternative to the VIP's cluster: empty = not
recorded, and nothing is guessed from it. Which router is active is nobody's
to say here: a failover would make a lie of it. The routers of one VIP are a
pair, on whatever network it is; their Internet line is recorded once, on one
of them.
"""

from collections import Counter, defaultdict
from typing import Any, Iterable, Optional
from uuid import UUID

from sqlmodel import Session, and_, exists, or_, select

from api_errors import api_error
from db_lock import lock_rows
from db_types import ids_in
from dependencies import RequestContext
from models import (
    ApplianceAddress,
    AppliancePort,
    Network,
    NetworkAppliance,
    PublicAddress,
    Uplink,
    Vip,
    VipAppliance,
)
from routers._scope import scope_list, scoped_get


def _on_network(network_id: Any):
    """The appliance has an address on the network, as a query condition."""
    return or_(
        and_(NetworkAppliance.management_network_id == network_id, NetworkAppliance.management_ip.is_not(None)),
        exists().where(
            ApplianceAddress.appliance_id == NetworkAppliance.id, ApplianceAddress.network_id == network_id
        ),
    )


def vip_router_ids(session: Session, vip_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """The routers recorded on each VIP, by name."""
    out: dict[UUID, list[UUID]] = defaultdict(list)
    ids = set(vip_ids)
    if ids:
        for vip_id, appliance_id in session.exec(
            select(VipAppliance.vip_id, VipAppliance.appliance_id)
            .join(NetworkAppliance, NetworkAppliance.id == VipAppliance.appliance_id)
            .where(ids_in(session, VipAppliance.vip_id, ids))
            .order_by(NetworkAppliance.name, NetworkAppliance.id)
        ).all():
            out[vip_id].append(appliance_id)
    return out


def hold_vip_routers(session: Session, appliance_ids: Iterable[UUID]) -> None:
    """Before their addresses are read: an edit that takes one away waits
    (`refuse_leaving_vips`). After the networks and the VIP."""
    ids = set(appliance_ids)
    if ids:
        lock_rows(session, NetworkAppliance, NetworkAppliance.id.in_(ids))


def check_vip_routers(
    session: Session, ctx: RequestContext, network_id: UUID, cluster_id: Optional[UUID], appliance_ids: Iterable[UUID]
) -> None:
    """The routers a save would leave on a VIP of this network, already held."""
    ids = list(appliance_ids)
    if ids and cluster_id is not None:
        raise api_error("vip_cluster_and_routers")
    for appliance_id in ids:
        a = scoped_get(
            session, NetworkAppliance, appliance_id, ctx, "appliance_ref_not_found", appliance_id=appliance_id
        )
        if a.kind != "router":
            raise api_error("vip_router_only", name=a.name)
        if session.exec(select(NetworkAppliance.id).where(
            NetworkAppliance.id == a.id, _on_network(network_id)
        )).first() is None:
            raise api_error("vip_router_no_address", name=a.name)


def set_vip_routers(session: Session, vip_id: UUID, appliance_ids: Iterable[UUID]) -> None:
    """Replaces the set, checked before."""
    wanted = set(appliance_ids)
    for row in session.exec(select(VipAppliance).where(VipAppliance.vip_id == vip_id)).all():
        if row.appliance_id in wanted:
            wanted.discard(row.appliance_id)
        else:
            session.delete(row)
    session.add_all(VipAppliance(vip_id=vip_id, appliance_id=a) for a in wanted)
    session.flush()


def refuse_leaving_vips(session: Session, appliance: NetworkAppliance, network_ids: Iterable[UUID]) -> None:
    """`network_ids`: the networks an edit leaves the appliance, already held,
    an address on. A VIP it holds on any other would name a router that isn't there."""
    left = session.exec(
        select(Vip.hostname)
        .join(VipAppliance, VipAppliance.vip_id == Vip.id)
        .where(VipAppliance.appliance_id == appliance.id, Vip.network_id.not_in(set(network_ids)))
        .order_by(Vip.hostname)
    ).first()
    if left is not None:
        raise api_error("appliance_holds_vip", name=appliance.name, vip=left)


def load_router_pairs(
    session: Session, ctx: RequestContext, appliance_ids: Optional[Iterable[UUID]] = None,
) -> dict[UUID, list[NetworkAppliance]]:
    """The OTHER routers recorded on the same VIPs, by appliance: absent when
    there are none. With `appliance_ids`, only what is on a VIP of theirs."""
    theirs = () if appliance_ids is None else (ids_in(session, VipAppliance.vip_id, session.exec(
        select(VipAppliance.vip_id).where(ids_in(session, VipAppliance.appliance_id, appliance_ids))
    ).all()),)
    by_vip: dict[UUID, list[NetworkAppliance]] = defaultdict(list)
    for vip_id, appliance in session.exec(scope_list(
        select(VipAppliance.vip_id, NetworkAppliance).join(
            NetworkAppliance, NetworkAppliance.id == VipAppliance.appliance_id
        ).where(*theirs),
        NetworkAppliance, ctx,
    )).all():
        by_vip[vip_id].append(appliance)
    found: dict[UUID, dict[UUID, NetworkAppliance]] = defaultdict(dict)
    for routers in by_vip.values():
        for one in routers:
            found[one.id].update({other.id: other for other in routers if other.id != one.id})
    return {
        aid: sorted(others.values(), key=lambda a: (a.name, str(a.id))) for aid, others in found.items() if others
    }


def record_deduced_routers(session: Session, ctx: RequestContext, vip_ids: Iterable[UUID]) -> None:
    """What was deduced before #664, recorded once for the VIPs of an older
    document: what the upgrade does (`24a33255d725`), change both together.
    For a VIP of no cluster:
    - it is its network's gateway: the routers of the site with an address on
      the network, when they are at most two. Of more nobody can say which
      ones hold it: none is recorded;
    - its IP is also the public address of a router's line, on nobody: that
      router, when it has an address on the VIP's network. Only the router
      itself: who its partner is was never shown.
    """
    ids = set(vip_ids)
    if not ids:
        return
    line = exists().where(
        PublicAddress.address == Vip.ip, PublicAddress.uplink_id == Uplink.id,
        Uplink.port_id == AppliancePort.id, AppliancePort.appliance_id == NetworkAppliance.id,
        PublicAddress.interface_id.is_(None), PublicAddress.vip_id.is_(None),
        PublicAddress.port_id.is_(None), PublicAddress.appliance_id.is_(None),
    )
    there = (
        select(Vip.id, NetworkAppliance.id, Vip.ip == Network.gateway, line)
        .join(Network, Network.id == Vip.network_id)
        .join(NetworkAppliance, NetworkAppliance.site_id == Network.site_id)
        .where(Vip.cluster_id.is_(None), NetworkAppliance.kind == "router", _on_network(Network.id))
    )
    found = [row for row in session.exec(scope_list(there, Vip, ctx)).all() if row[0] in ids]
    routers = Counter(vip_id for vip_id, *_ in found)
    session.add_all(
        VipAppliance(vip_id=vip_id, appliance_id=appliance_id)
        for vip_id, appliance_id, gateway, on_line in found
        if on_line or (gateway and routers[vip_id] <= 2)
    )
    session.flush()

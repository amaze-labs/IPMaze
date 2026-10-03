"""An interface's wireless connection (#204) — the alternative to a cable.

`Interface.wifi_id` is the Wi-Fi it is on, `Interface.wifi_ap_id` the ONE
AP it is pinned to (NULL = through any AP broadcasting that Wi-Fi). The
rules live here once, for the interfaces router and the guards elsewhere:

- one connection: a cabled interface is not on a Wi-Fi, and the reverse
  (the cable routers refuse an interface with `wifi_id` as "already
  connected" — `interface_on_wifi`);
- the interface's network must be one of the Wi-Fi's networks
  (`Network.wifi_id`): enforced, so the network decides the Wi-Fi;
- the AP, when pinned, is an access point that broadcasts that Wi-Fi ON
  the network's site (#207): one SSID is usually broadcast at several
  sites, each delivering it on its own network, so an AP carries a
  client's subnet only where it stands;
- a VM (bridged, not on the air), a bond member and a bond's device row
  are never on a Wi-Fi.

Nothing is changed behind the user: a network's Wi-Fi can't move while an
interface is connected to the old one through it, an AP can't stop
broadcasting a Wi-Fi a client is pinned to it on, and neither an AP nor a
network can change site under a pinned client (409, `wifi_users_*` /
`pinned_off_site`).
"""

from typing import Optional
from uuid import UUID

from fastapi import HTTPException
from sqlmodel import Session, func, or_, select

from dependencies import RequestContext
from models import (
    ApplianceLink,
    ApplianceWifi,
    Host,
    HostLink,
    Interface,
    Network,
    NetworkAppliance,
    Wifi,
)
from routers._scope import scoped_get


def interface_cabled(session: Session, interface_id: UUID) -> bool:
    """True if the interface is an endpoint of any cable (appliance link as
    the host peer, or host link)."""
    if session.exec(select(ApplianceLink.id).where(ApplianceLink.peer_interface_id == interface_id)).first():
        return True
    return (
        session.exec(
            select(HostLink.id).where(or_(HostLink.interface_a_id == interface_id, HostLink.interface_b_id == interface_id))
        ).first()
        is not None
    )


def interface_on_wifi(session: Session, interface_id: UUID) -> bool:
    iface = session.get(Interface, interface_id)
    return iface is not None and iface.wifi_id is not None


def validate_interface_wifi(
    session: Session,
    ctx: RequestContext,
    *,
    interface_id: Optional[UUID],
    host_id: UUID,
    network_id: Optional[UUID],
    wifi_id: Optional[UUID],
    wifi_ap_id: Optional[UUID],
    bond_id: Optional[UUID] = None,
    represents_bond_id: Optional[UUID] = None,
) -> None:
    """Refuse a wireless connection the rules above don't allow. Called with
    the interface's FINAL values (create, or update merged over the row)."""
    if wifi_id is None:
        if wifi_ap_id is not None:
            raise HTTPException(status_code=422, detail="An access point needs a Wi-Fi")
        return
    scoped_get(session, Wifi, wifi_id, ctx, "Wi-Fi not found")
    host = session.get(Host, host_id)
    if host is not None and host.kind == "virtual":
        raise HTTPException(status_code=422, detail="A VM's interface is bridged, not on a Wi-Fi")
    if bond_id is not None or represents_bond_id is not None:
        raise HTTPException(status_code=422, detail="A bond and its members are cabled, not on a Wi-Fi")
    net = session.get(Network, network_id) if network_id is not None else None
    if net is None or net.wifi_id != wifi_id:
        raise HTTPException(
            status_code=422,
            detail="The interface's network must be one of this Wi-Fi's networks",
        )
    if wifi_ap_id is not None:
        ap = scoped_get(session, NetworkAppliance, wifi_ap_id, ctx, "Access point not found")
        if ap.kind != "ap":
            raise HTTPException(status_code=422, detail="Only an access point carries a Wi-Fi")
        if session.get(ApplianceWifi, (ap.id, wifi_id)) is None:
            raise HTTPException(status_code=422, detail="That access point does not broadcast this Wi-Fi")
        if ap.site_id != net.site_id:
            raise HTTPException(
                status_code=422,
                detail="That access point is on another site: it does not carry this network",
            )
    if interface_id is not None and interface_cabled(session, interface_id):
        raise HTTPException(
            status_code=409,
            detail="This interface is cabled: disconnect it before putting it on a Wi-Fi",
        )


def wifi_users_on_network(session: Session, network_id: UUID, wifi_id: UUID) -> int:
    """Interfaces connected to `wifi_id` through `network_id`."""
    return session.exec(
        select(func.count()).select_from(Interface).where(Interface.network_id == network_id, Interface.wifi_id == wifi_id)
    ).one()


def wifi_users_pinned(session: Session, ap_id: UUID, wifi_ids: set[UUID]) -> int:
    """Interfaces pinned to `ap_id` on one of `wifi_ids`."""
    if not wifi_ids:
        return 0
    return session.exec(
        select(func.count()).select_from(Interface).where(Interface.wifi_ap_id == ap_id, Interface.wifi_id.in_(wifi_ids))
    ).one()


def pinned_off_site(
    session: Session, *, ap_id: Optional[UUID] = None, network_id: Optional[UUID] = None, site_id: UUID
) -> int:
    """Interfaces pinned to `ap_id` (or on `network_id`) whose AP and network
    would no longer share a site once that one moves to `site_id` (#207)."""
    stmt = (
        select(func.count())
        .select_from(Interface)
        .join(Network, Network.id == Interface.network_id)
        .join(NetworkAppliance, NetworkAppliance.id == Interface.wifi_ap_id)
    )
    if ap_id is not None:
        stmt = stmt.where(Interface.wifi_ap_id == ap_id, Network.site_id != site_id)
    else:
        stmt = stmt.where(Interface.network_id == network_id, NetworkAppliance.site_id != site_id)
    return session.exec(stmt).one()

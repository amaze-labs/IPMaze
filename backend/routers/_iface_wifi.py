"""An interface's wireless connection (#204) — the alternative to a cable.

`Interface.wifi_id` is the Wi-Fi it is on, its `InterfaceWifiAp` rows the
APs it joins (#363; none = through any AP broadcasting that Wi-Fi on its
network's site). The rules live here once, for the interfaces router and
the guards elsewhere:

- one connection: a cabled interface is not on a Wi-Fi, and the reverse
  (the cable routers refuse an interface with `wifi_id` as "already
  connected" — `interface_on_wifi`);
- the interface's network must be one of the Wi-Fi's networks
  (`Network.wifi_id`): enforced, so the network decides the Wi-Fi;
- each AP it joins is an access point that broadcasts that Wi-Fi ON the
  network's site (#207): one SSID is usually broadcast at several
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

from typing import Iterable, Optional
from uuid import UUID

from api_errors import api_error
from sqlmodel import Session, func, or_, select

from dependencies import RequestContext
from models import (
    ApplianceLink,
    ApplianceWifi,
    Host,
    HostLink,
    Interface,
    InterfaceWifiAp,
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


def interface_ap_ids(session: Session, interface_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """The APs each interface joins (#363), every id present (empty = any
    AP). One query for the lot."""
    ids = list(interface_ids)
    out: dict[UUID, list[UUID]] = {i: [] for i in ids}
    if ids:
        for iid, aid in session.exec(
            select(InterfaceWifiAp.interface_id, InterfaceWifiAp.appliance_id).where(InterfaceWifiAp.interface_id.in_(ids))
        ).all():
            out[iid].append(aid)
    return out


def set_interface_aps(session: Session, interface_id: UUID, ap_ids: Iterable[UUID]) -> None:
    """Replace the APs an interface joins. Validated by the caller."""
    keep = set(ap_ids)
    for row in session.exec(select(InterfaceWifiAp).where(InterfaceWifiAp.interface_id == interface_id)).all():
        if row.appliance_id in keep:
            keep.discard(row.appliance_id)
        else:
            session.delete(row)
    for aid in keep:
        session.add(InterfaceWifiAp(interface_id=interface_id, appliance_id=aid))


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
    wifi_ap_ids: Iterable[UUID],
    bond_id: Optional[UUID] = None,
    represents_bond_id: Optional[UUID] = None,
) -> None:
    """Refuse a wireless connection the rules above don't allow. Called with
    the interface's FINAL values (create, or update merged over the row)."""
    wifi_ap_ids = list(wifi_ap_ids)
    if wifi_id is None:
        if wifi_ap_ids:
            raise api_error("wifi_ap_needs_wifi")
        return
    scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")
    host = session.get(Host, host_id)
    if host is not None and host.kind == "virtual":
        raise api_error("wifi_vm_interface")
    if bond_id is not None or represents_bond_id is not None:
        raise api_error("wifi_bond_interface")
    net = session.get(Network, network_id) if network_id is not None else None
    if net is None or net.wifi_id != wifi_id:
        raise api_error("wifi_network_mismatch")
    for ap_id in set(wifi_ap_ids):
        ap = scoped_get(session, NetworkAppliance, ap_id, ctx, "access_point_not_found")
        if ap.kind != "ap":
            raise api_error("wifi_ap_not_ap")
        if session.get(ApplianceWifi, (ap.id, wifi_id)) is None:
            raise api_error("wifi_ap_not_broadcasting")
        if ap.site_id != net.site_id:
            raise api_error("wifi_ap_other_site")
    if interface_id is not None and interface_cabled(session, interface_id):
        raise api_error("wifi_interface_cabled")


def wifi_users_on_network(session: Session, network_id: UUID, wifi_id: UUID) -> int:
    """Interfaces connected to `wifi_id` through `network_id`."""
    return session.exec(
        select(func.count()).select_from(Interface).where(Interface.network_id == network_id, Interface.wifi_id == wifi_id)
    ).one()


def wifi_users_pinned(session: Session, ap_id: UUID, wifi_ids: set[UUID]) -> int:
    """Interfaces that join `ap_id` on one of `wifi_ids`."""
    if not wifi_ids:
        return 0
    return session.exec(
        select(func.count())
        .select_from(InterfaceWifiAp)
        .join(Interface, Interface.id == InterfaceWifiAp.interface_id)
        .where(InterfaceWifiAp.appliance_id == ap_id, Interface.wifi_id.in_(wifi_ids))
    ).one()


def pinned_off_site(
    session: Session, *, ap_id: Optional[UUID] = None, network_id: Optional[UUID] = None, site_id: UUID
) -> int:
    """Interfaces joining `ap_id` (or on `network_id`) whose AP and network
    would no longer share a site once that one moves to `site_id` (#207)."""
    stmt = (
        select(func.count(func.distinct(Interface.id)))
        .select_from(InterfaceWifiAp)
        .join(Interface, Interface.id == InterfaceWifiAp.interface_id)
        .join(Network, Network.id == Interface.network_id)
        .join(NetworkAppliance, NetworkAppliance.id == InterfaceWifiAp.appliance_id)
    )
    if ap_id is not None:
        stmt = stmt.where(InterfaceWifiAp.appliance_id == ap_id, Network.site_id != site_id)
    else:
        stmt = stmt.where(Interface.network_id == network_id, NetworkAppliance.site_id != site_id)
    return session.exec(stmt).one()

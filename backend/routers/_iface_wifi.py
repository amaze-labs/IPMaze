"""An interface's wireless connection (#204) — the alternative to a cable.

`Interface.wifi_id` is the Wi-Fi it is on, its `InterfaceWifiAp` rows the
APs it joins (#363; none = through any AP broadcasting that Wi-Fi on its
network's site). The rules live here once, for the interfaces router and
the guards elsewhere:

- one connection: a cabled interface is not on a Wi-Fi, and the reverse
  (the cable routers refuse an interface with `wifi_id` as "already
  connected" — `interface_on_wifi`);
- the interface's network must be one of the Wi-Fi's networks
  (`NetworkWifi` rows, #576: a network may have several): enforced, so the
  network decides which Wi-Fis there are to pick from;
- each AP it joins is an access point (or a router with an integrated one,
  #630) that broadcasts that Wi-Fi ON the network's site (#207): one SSID is
  usually broadcast at several sites, each delivering it on its own network,
  so an AP carries a client's subnet only where it stands;
- a VM (bridged, not on the air), a bond member and a bond's device row
  are never on a Wi-Fi.

Nothing is changed behind the user: a network and a Wi-Fi can't be parted
while an interface is on that Wi-Fi through that network, whichever of the
two is edited (`set_network_wifis` / `set_wifi_networks`), an AP can't stop
broadcasting a Wi-Fi a client is pinned to it on, and neither an AP nor a
network can change site under a pinned client (409, `wifi_users_*` /
`pinned_off_site`). An interface being saved holds the APs it joins, and an
AP's edit holds that AP, so of the two the second sees the first (#630).
"""

from collections import defaultdict
from typing import Any, Iterable, Optional
from uuid import UUID

from api_errors import api_error
from sqlmodel import Session, func, or_, select

from db_lock import lock_row, lock_rows
from db_types import ids_in
from dependencies import RequestContext
from models import (
    NETWORK_KIND_MESH,
    NETWORK_KIND_SITE,
    ApplianceLink,
    ApplianceWifi,
    Host,
    HostLink,
    Interface,
    InterfaceWifiAp,
    Network,
    NetworkAppliance,
    NetworkWifi,
    Site,
    Tenant,
    Wifi,
    broadcasts,
)
from routers._scope import scope_list, scoped_get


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
            select(InterfaceWifiAp.interface_id, InterfaceWifiAp.appliance_id).where(ids_in(session, InterfaceWifiAp.interface_id, ids))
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


def network_wifi_links(session: Session, ctx: RequestContext) -> tuple[dict[UUID, list[UUID]], dict[UUID, list[UUID]]]:
    """Every network ↔ Wi-Fi link of the scope (#576), in one query: the
    Wi-Fis per network and the networks per Wi-Fi (`[]` for one without)."""
    by_network: dict[UUID, list[UUID]] = defaultdict(list)
    by_wifi: dict[UUID, list[UUID]] = defaultdict(list)
    links = session.exec(
        scope_list(
            select(NetworkWifi.network_id, NetworkWifi.wifi_id).join(Network, Network.id == NetworkWifi.network_id),
            Network,
            ctx,
        )
    ).all()
    for nid, wid in sorted(links, key=lambda link: (str(link[0]), str(link[1]))):
        by_network[nid].append(wid)
        by_wifi[wid].append(nid)
    return by_network, by_wifi


def network_wifi_ids(session: Session, network_id: UUID) -> list[UUID]:
    return sorted(session.exec(select(NetworkWifi.wifi_id).where(NetworkWifi.network_id == network_id)).all(), key=str)


def wifi_network_ids(session: Session, wifi_id: UUID) -> list[UUID]:
    return sorted(session.exec(select(NetworkWifi.network_id).where(NetworkWifi.wifi_id == wifi_id)).all(), key=str)


def set_network_wifis(session: Session, ctx: RequestContext, network: Network, wifi_ids: Iterable[UUID]) -> None:
    """Replace a network's Wi-Fis. Adding one is always allowed; taking one
    away while an interface is on it through this network is refused."""
    wanted = set(wifi_ids)
    if wanted and network.kind == NETWORK_KIND_MESH:
        raise api_error("mesh_network_fields")
    lock_row(session, Network, network.id)
    stored = set(network_wifi_ids(session, network.id))
    for wid in wanted - stored:
        scoped_get(session, Wifi, wid, ctx, "wifi_not_found")
    n = _drop_links(session, {network.id}, stored - wanted)
    if n:
        raise api_error("network_wifi_interfaces" if n > 1 else "network_wifi_interface", count=n)
    session.add_all(NetworkWifi(network_id=network.id, wifi_id=wid) for wid in wanted - stored)


def hold_wifi_links(session: Session, **owner: Any) -> None:
    """Before a request deletes or moves a scope's Wi-Fis and networks
    together: hold them all in the order every edit does, the workspace, the
    Wi-Fis, the sites (a public address holds its site, then the network its
    IP is in, #610), the networks, the hosts (a virtual appliance's save holds
    its nodes, then the appliance, #584), the appliances (an edit holds one
    before its addresses, #624), or the two could deadlock. Mesh networks
    have no Wi-Fi, and an overlay's edit holds them its own way."""
    if owner.get("tenant_id") is not None:
        lock_row(session, Tenant, owner["tenant_id"], key_share=True)
    lock_rows(session, Wifi, **owner)
    lock_rows(session, Site, **owner)
    lock_rows(session, Network, kind=NETWORK_KIND_SITE, **owner)
    lock_rows(session, Host, **owner)
    lock_rows(session, NetworkAppliance, **owner)


def set_wifi_networks(session: Session, ctx: RequestContext, wifi: Wifi, network_ids: Iterable[UUID]) -> None:
    """The same from the Wi-Fi's side: replace the networks it is on.

    The Wi-Fi is held first, so two edits of its set follow one another
    instead of adding up, then each network concerned. With `key_share`: the
    other side holds its network while it inserts a link to this Wi-Fi, and
    a full lock here would deadlock with it.

    That side doesn't hold the Wi-Fi, so it can still link a network this
    request never saw. Such a link stays (as if that request came second):
    its network isn't held, so nothing says no interface is joining there."""
    wanted = set(network_ids)
    for nid in wanted:
        if scoped_get(session, Network, nid, ctx, "network_not_found").kind == NETWORK_KIND_MESH:
            raise api_error("mesh_network_fields")
    lock_row(session, Wifi, wifi.id, key_share=True)
    held = wanted.union(wifi_network_ids(session, wifi.id))
    for nid in sorted(held, key=str):
        lock_row(session, Network, nid)
    stored = held.intersection(wifi_network_ids(session, wifi.id))
    n = _drop_links(session, stored - wanted, {wifi.id})
    if n:
        raise api_error("wifi_network_interfaces" if n > 1 else "wifi_network_interface", count=n)
    session.add_all(NetworkWifi(network_id=nid, wifi_id=wifi.id) for nid in wanted - stored)


def _drop_links(session: Session, network_ids: set[UUID], wifi_ids: set[UUID]) -> int:
    """Remove the links between the two sets, one of which is a single id —
    unless interfaces use them: then nothing is removed and their number is
    returned. The caller holds the networks: `validate_interface_wifi` takes
    the same lock before it relies on a link (#542)."""
    if not network_ids or not wifi_ids:
        return 0
    used = session.exec(
        select(func.count())
        .select_from(Interface)
        .where(ids_in(session, Interface.network_id, network_ids), ids_in(session, Interface.wifi_id, wifi_ids))
    ).one()
    if not used:
        for link in session.exec(
            select(NetworkWifi).where(
                ids_in(session, NetworkWifi.network_id, network_ids), ids_in(session, NetworkWifi.wifi_id, wifi_ids)
            )
        ).all():
            session.delete(link)
    return used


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
    has_port: bool = False,
) -> None:
    """Refuse a wireless connection the rules above don't allow. Called with
    the interface's FINAL values (create, or update merged over the row), and
    with its APs held (`hold_interface`, `hold_new_interface`)."""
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
    # A port's type or speed (#726) means a cable: whichever comes second.
    if has_port:
        raise api_error("wifi_interface_port")
    if network_id is None:
        raise api_error("wifi_network_mismatch")
    lock_row(session, Network, network_id)
    net = session.get(Network, network_id)
    if net is None or wifi_id not in network_wifi_ids(session, network_id):
        raise api_error("wifi_network_mismatch")
    for ap_id in set(wifi_ap_ids):
        ap = scoped_get(session, NetworkAppliance, ap_id, ctx, "access_point_not_found")
        if not broadcasts(ap):
            raise api_error("wifi_ap_not_ap")
        if session.get(ApplianceWifi, (ap.id, wifi_id)) is None:
            raise api_error("wifi_ap_not_broadcasting")
        if ap.site_id != net.site_id:
            raise api_error("wifi_ap_other_site")
    if interface_id is not None and interface_cabled(session, interface_id):
        raise api_error("wifi_interface_cabled")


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

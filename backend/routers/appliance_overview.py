"""GET /api/appliances/overview — one aggregated row per appliance for the
appliance cards and the answer-first appliance detail.

The row carries every port in number order with the far end of its cable
already resolved — another appliance's port, or a host interface with its
address (and, for a bond member, the host bond and the address its device row
carries) — plus the appliance's bonds in member order and the Wi-Fis it
broadcasts, so the SPA never stitches ports, links, interfaces, hosts and
bonds together. Built from a FIXED number of bulk queries whatever the
appliance count; asked for some of them, the access points they go through,
or that go through them, over the air are one more for each hop.

Every key is always present (`null` / `[]`): the frontend schema is
nullable-not-optional, so never serialize with `exclude_none`.

Mounted in main.py BEFORE the appliances router: `/api/appliances/{id}` is
UUID-typed and would otherwise answer 422 for "overview".
"""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from api_errors import api_error
from pydantic import BaseModel
from sqlalchemy import or_
from sqlmodel import Session, select

from db_types import ids_in, select_rows
from dependencies import RequestContext, get_context, get_session
from models import (
    AP_UPLINK_PORT_NUMBER,
    ApplianceLink,
    AppliancePort,
    ApplianceWifi,
    Bond,
    Cluster,
    Host,
    Interface,
    InterfaceWifiAp,
    Network,
    NetworkAppliance,
    PanelLayout,
    PathStep,
    PortBridge,
    Site,
    SiteVpn,
    Uplink,
    UplinkRead,
    Wifi,
)
from routers._appliance_addresses import load_appliance_addresses
from routers._appliance_placement import load_parent_ids, load_port_bridges
from routers._around import ById
from routers._around_site import appliances_around_site
from routers._cloud import CloudSubnet, cloud_subnets
from routers._iface_label import interface_label
from routers._iface_wifi import interface_ap_ids
from routers._in_line import PoeInjector, load_paths, poe_in, poe_out, read_path
from routers._link_speed import link_speed
from routers._poe import PoeState, port_poe_needed
from routers._port_name import unnumbered_indexes
from routers._port_peer import PortPeer, interface_peer, port_peer
from routers._public_address_rows import Around, PublicAddressLists, PublicAddressRow
from routers._public_addresses import contains, uplink_reads
from routers._router_pair import load_router_pairs
from routers._scope import scope_list
from routers._wireless_uplink import upstream

router = APIRouter(dependencies=[Depends(get_context)])


class Ref(BaseModel):
    id: UUID
    name: str


class ApplianceNetwork(BaseModel):
    id: UUID
    subnet: str
    vlan: Optional[int]
    description: Optional[str]


class OverviewAddress(BaseModel):
    """An address besides the management one (#624)."""
    network: ApplianceNetwork
    ip: str
    port_id: Optional[UUID]
    # It is the gateway its network records.
    gateway: bool


class OverviewPort(BaseModel):
    id: UUID
    appliance_id: UUID
    number: int
    # #519: the number on the device (null = none), and the rank that names
    # an unnumbered port among those of its media ("SFP+ 2").
    printed_number: Optional[int]
    number_prefix: str
    unnumbered_index: Optional[int]
    label: Optional[str]
    speed: Optional[str]
    # The one to expect on its cable (#726): the lower of the two ends. Null =
    # not cabled, or an end's is not recorded.
    link_speed: Optional[str]
    media: Optional[str]
    poe: bool
    # Null with `poe` = the standard is not recorded.
    poe_standard: Optional[str]
    # The PoE the appliance takes through this port (#634): the port's own on
    # a switch or a router, the appliance's on an access point's uplink.
    poe_needed: Optional[str]
    # #583, both derived from the cable: how this port powers the device at
    # the far end, and — on a port that takes PoE — how that end powers this
    # appliance. Null = no PoE device there.
    # An injector on the cable, nearer to the device, takes this port's place
    # (#749): `poe_out` is null, and the end it powers names it.
    poe_out: Optional[PoeState]
    poe_in: Optional[PoeState]
    poe_injector: Optional[PoeInjector]
    role: str
    # The VLANs it carries (#632), null = not recorded: an id, and text of
    # ids and ranges ("20,30,60-65").
    untagged_vlan: Optional[int]
    tagged_vlans: Optional[str]
    # Turned off on the device (#707), with a cable or without.
    disabled: bool
    # A virtual appliance's port (#584): its MAC and the bridges it is on.
    mac: Optional[str]
    bridges: list[PortBridge]
    bond_id: Optional[UUID]
    created_at: datetime
    updated_at: datetime
    peer: Optional[PortPeer]
    # What its cable passes through (#749), from this port outwards.
    path: list[PathStep]
    # A WAN port's Internet line (#361), when recorded.
    uplink: Optional[UplinkRead] = None


class WifiClient(BaseModel):
    """A host interface on one of an AP's Wi-Fis (#204): one that names this
    AP among the ones it joins (#363, `pinned`), or one through any AP
    broadcasting it on the AP's site (`pinned` false)."""

    wifi_id: UUID
    ssid: str
    pinned: bool
    host_id: UUID
    hostname: str
    interface_id: UUID
    interface: str
    ip: Optional[str]
    addressing: str


class AirHop(BaseModel):
    """An access point another one is uplinked to over the air (#580)."""

    id: UUID
    name: str
    model: Optional[str]


class AirChild(AirHop):
    """An access point uplinked to this one, and the ones behind it."""

    then: list[Ref]


class OverviewBond(BaseModel):
    id: UUID
    name: str
    mode: str
    # Port ids in bond order: first = primary for active-backup.
    member_ids: list[UUID]


class NodeRef(BaseModel):
    id: UUID
    hostname: str


class Tunnel(BaseModel):
    """A site-to-site VPN that ends on this VPN gateway (#717): its endpoint
    at this site is one of the gateway's public addresses. Matched here, never
    stored. The site is the other end's."""
    vpn_id: UUID
    site_id: UUID
    site_name: str
    local_ip: str
    peer_ip: str


class ApplianceOverview(BaseModel):
    id: UUID
    kind: str
    name: str
    model: Optional[str]
    description: Optional[str]
    site_id: UUID
    management_ip: Optional[str]
    management_mac: Optional[str]
    management_network: Optional[ApplianceNetwork]
    # The management address is the gateway its network records.
    management_gateway: bool
    # It runs as a VM (#584) on one of `parents`, `parent_host_id` when it is
    # known which; `cluster` is theirs.
    virtual: bool
    parent_host_id: Optional[UUID]
    parent_host_ids: list[UUID]
    parents: list[NodeRef]
    cluster: Optional[Ref]
    # The other routers recorded on the same VIP (#664); none is called active.
    pair: list[Ref]
    addresses: list[OverviewAddress]
    # False = unmanaged (#529): no management address is expected.
    managed: bool
    # The PoE an access point takes over its uplink (#583).
    poe_needed: Optional[str]
    integrated_ap: bool
    external_source: Optional[str]
    external_id: Optional[str]
    # NULL = the default drawing (see models.PanelLayout).
    panel_layout: Optional[PanelLayout]
    created_at: datetime
    updated_at: datetime
    wifis: list[Ref]
    # The recorded Wi-Fi clients of an AP, or of a router with an integrated
    # one (`integrated_ap`, #630); empty for every other appliance.
    wifi_clients: list[WifiClient]
    # Over the air (#580), all derived from the recorded uplinks: the access
    # points this one goes through, the nearest first (its own uplink), what
    # the last of them is cabled to, and the ones uplinked to this one.
    wireless_path: list[AirHop]
    wireless_path_peer: Optional[PortPeer]
    wireless_aps: list[AirChild]
    ports: list[OverviewPort]
    bonds: list[OverviewBond]
    # What comes in on its lines and what it has (#610).
    public_addresses: list[PublicAddressRow]
    # A cloud component's (#717): the ranges of a virtual network and its
    # subnets, the virtual network the others belong to, the
    # subnets that go out through it (a router's too), a VPN gateway's tunnels.
    ranges: Optional[list[str]]
    cloud_network: Optional[Ref]
    subnets: list[CloudSubnet]
    way_out_of: list[CloudSubnet]
    tunnels: list[Tunnel]


def _network(net: Network) -> ApplianceNetwork:
    return ApplianceNetwork(id=net.id, subnet=net.subnet, vlan=net.vlan, description=net.description)


def _load_air(session: Session, appliances: ById, target_ids: set[UUID]) -> set[UUID]:
    """Reads the access points these go through and the ones that go through
    them (#580), a trip for each hop. Returns all the ones on their way: the
    cable of the last is theirs too."""
    way, ahead = set(), target_ids
    while ahead:
        ahead = {appliances[i].wireless_uplink_id for i in ahead if i in appliances} - way - {None}
        appliances.need(ahead)
        way |= ahead
    behind, seen = target_ids, set()
    while behind:
        seen |= behind
        behind = appliances.find(ids_in(session, NetworkAppliance.wireless_uplink_id, behind)) - seen
    return way & appliances.keys()


@router.get("/api/appliances/overview", response_model=list[ApplianceOverview], tags=["appliances"])
def read_appliances_overview(
    appliance_id: Optional[UUID] = Query(None),
    around_site_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Every appliance with its management address, its other ones, ports (and what each is
    cabled to), bonds, front panel and Wi-Fis; an AP also lists its Wi-Fi
    clients. `appliance_id` narrows it to one, `around_site_id` to the ones a
    site's drawings show: its own, the far ends of their cables and wireless
    uplinks, the other routers of their pairs, who has an address on one of its
    networks or a public one that comes in there, and who routes the networks
    its virtual routers are on elsewhere. Together they narrow."""
    # Every in-scope appliance and port, once: the targets, but also the far
    # end of a cable, which can sit outside a filter. With one, each is read
    # when needed (#754).
    whole = appliance_id is None and around_site_id is None
    appliances = ById(session, ctx, NetworkAppliance, whole=whole)
    narrowed: list[set[UUID]] = []
    if appliance_id is not None:
        appliances.need([appliance_id])
        if appliance_id not in appliances:
            raise api_error("appliance_not_found")
        narrowed.append({appliance_id})
    if around_site_id is not None:
        narrowed.append(appliances_around_site(session, ctx, around_site_id))
    wanted = set.intersection(*narrowed) if narrowed else None
    if wanted is not None:
        appliances.need(wanted)
    targets = sorted(
        (a for a in appliances.values() if wanted is None or a.id in wanted), key=lambda a: (a.name, str(a.id))
    )
    if not targets:
        return []
    target_ids = {a.id for a in targets}

    ports_by_id = ById(session, ctx, AppliancePort, whole=whole)
    if not whole:
        appliances.need(a.cloud_network_id for a in targets)
        around = target_ids | _load_air(session, appliances, target_ids)
        ports_by_id.find(ids_in(session, AppliancePort.appliance_id, around))
        cabled = [
            p.id for p in ports_by_id.values()
            if p.appliance_id in target_ids or p.number == AP_UPLINK_PORT_NUMBER
        ]
    own_lines = Uplink.port_id.is_not(None) if whole else ids_in(session, Uplink.port_id, ports_by_id)
    uplink_of = {
        u.port_id: u
        for u in uplink_reads(session, session.exec(scope_list(select(Uplink), Uplink, ctx).where(own_lines)).all())
    }

    # A link is stored once, from `port_id`; either side may be ours.
    port_link: dict[UUID, tuple[str, UUID]] = {}
    cable_of: dict[UUID, tuple[UUID, bool]] = {}  # the cable, and whether it is stored from the other end
    links = scope_list(select_rows(ApplianceLink), ApplianceLink, ctx)
    if not whole:
        links = links.where(or_(
            ids_in(session, ApplianceLink.port_id, cabled), ids_in(session, ApplianceLink.peer_port_id, cabled),
        ))
    for link in session.exec(links).all():
        if link.peer_port_id is not None:
            cable_of[link.peer_port_id] = link.id, True
            port_link[link.port_id] = ("port", link.peer_port_id)
            port_link[link.peer_port_id] = ("port", link.port_id)
        elif link.peer_interface_id is not None:
            port_link[link.port_id] = ("iface", link.peer_interface_id)
        cable_of[link.port_id] = link.id, False
    if not whole:
        ports_by_id.need(peer for kind, peer in port_link.values() if kind == "port")
        far = {p.appliance_id for p in ports_by_id.values()} - around
        appliances.need(far)
        # All of them: an unnumbered port is called by its rank among them.
        ports_by_id.find(ids_in(session, AppliancePort.appliance_id, far))
    ports = {p.id: p for p in ports_by_id.values() if p.appliance_id in appliances}
    rank = unnumbered_indexes(ports.values(), {a.id: a.kind for a in appliances.values()})
    paths = load_paths(session, ApplianceLink, (
        cable for port_id, (cable, _) in cable_of.items()
        if port_id in ports and ports[port_id].appliance_id in target_ids
    ))

    iface_ids = {peer for kind, peer in port_link.values() if kind == "iface"}
    ifaces = (
        {
            i.id: i
            for i in session.exec(
                scope_list(select_rows(Interface), Interface, ctx).where(ids_in(session, Interface.id, iface_ids))
            ).all()
        }
        if iface_ids
        else {}
    )
    host_ids = {i.host_id for i in ifaces.values()}
    hosts = (
        {h.id: h for h in session.exec(scope_list(select_rows(Host), Host, ctx).where(ids_in(session, Host.id, host_ids))).all()}
        if host_ids
        else {}
    )

    # Bonds: the targets' own, and the host bonds the far interfaces belong to.
    host_bond_ids = {i.bond_id for i in ifaces.values() if i.bond_id is not None}
    bonds = scope_list(select(Bond), Bond, ctx)
    if not whole:
        bonds = bonds.where(or_(ids_in(session, Bond.appliance_id, target_ids), ids_in(session, Bond.id, host_bond_ids)))
    bonds_by_id = {
        b.id: b for b in session.exec(bonds).all() if b.appliance_id in target_ids or b.id in host_bond_ids
    }
    bond_device: dict[UUID, Interface] = {}
    if host_bond_ids:
        for dev in session.exec(
            scope_list(select(Interface), Interface, ctx).where(ids_in(session, Interface.represents_bond_id, host_bond_ids))
        ).all():
            bond_device[dev.represents_bond_id] = dev

    addresses = load_appliance_addresses(session, target_ids)
    networks = ById(session, ctx, Network, whole=whole)
    if not whole:
        networks.find(or_(ids_in(session, Network.cloud_network_id, target_ids), ids_in(session, Network.way_out_id, target_ids)))
        appliances.need(i for n in networks.values() for i in (n.cloud_network_id, n.way_out_id))
        networks.need([
            *(a.management_network_id for a in targets), *(x.network_id for rows in addresses.values() for x in rows),
            *(i.network_id for i in ifaces.values()),
        ])

    wifis_by_appliance: dict[UUID, list[Ref]] = {aid: [] for aid in target_ids}
    for aid, wifi in session.exec(
        scope_list(
            select(ApplianceWifi.appliance_id, Wifi)
            .join(Wifi, Wifi.id == ApplianceWifi.wifi_id)
            .where(ids_in(session, ApplianceWifi.appliance_id, target_ids)),
            Wifi,
            ctx,
        )
    ).all():
        wifis_by_appliance[aid].append(Ref(id=wifi.id, name=wifi.ssid))

    # Wi-Fi clients: every interface on a Wi-Fi one of the targets broadcasts,
    # kept by each AP it joins (#363), or — joining none in particular — by
    # every AP of its network's site (#207: an AP carries a subnet only where
    # it stands).
    clients_by_appliance: dict[UUID, list[WifiClient]] = {aid: [] for aid in target_ids}
    on_air = {w.id for refs in wifis_by_appliance.values() for w in refs}
    if on_air:
        clients = scope_list(select_rows(Interface), Interface, ctx).where(ids_in(session, Interface.wifi_id, on_air))
        if not whole:
            joined = select(InterfaceWifiAp.interface_id).where(ids_in(session, InterfaceWifiAp.appliance_id, target_ids))
            sites = {a.site_id for a in targets if wifis_by_appliance[a.id]}
            here = select(Network.id).where(ids_in(session, Network.site_id, sites))
            clients = clients.where(or_(Interface.id.in_(joined), Interface.network_id.in_(here)))
        wireless = session.exec(clients).all()
        networks.need(i.network_id for i in wireless)
        w_hosts = {
            h.id: h
            for h in session.exec(
                scope_list(select_rows(Host), Host, ctx).where(ids_in(session, Host.id, {i.host_id for i in wireless}))
            ).all()
        } if wireless else {}
        aps_of = interface_ap_ids(session, [i.id for i in wireless])
        on_wifi: dict[UUID, list[Interface]] = {}
        for i in wireless:
            on_wifi.setdefault(i.wifi_id, []).append(i)
        for aid in target_ids:
            ssid = {w.id: w.name for w in wifis_by_appliance[aid]}
            for i in (i for wifi_id in ssid for i in on_wifi.get(wifi_id, ())):
                h = w_hosts.get(i.host_id)
                joins = aps_of[i.id]
                if h is None or (joins and aid not in joins):
                    continue
                net = networks.get(i.network_id)
                if not joins and (net is None or net.site_id != appliances[aid].site_id):
                    continue
                clients_by_appliance[aid].append(
                    WifiClient(
                        wifi_id=i.wifi_id, ssid=ssid[i.wifi_id], pinned=aid in joins,
                        host_id=h.id, hostname=h.hostname, interface_id=i.id,
                        interface=interface_label(i, networks.get(i.network_id)),
                        ip=i.ip, addressing=i.addressing,
                    )
                )

    def _peer(port_id: UUID) -> Optional[PortPeer]:
        kind, far = port_link.get(port_id, (None, None))
        if kind == "port" and far in ports:
            return port_peer(appliances[ports[far].appliance_id], ports[far], rank.get(far))
        if kind == "iface" and far in ifaces and ifaces[far].host_id in hosts:
            i = ifaces[far]
            b = bonds_by_id.get(i.bond_id) if i.bond_id else None
            return interface_peer(i, hosts[i.host_id], networks.get(i.network_id), b, bond_device.get(b.id) if b else None)
        return None

    def _port(a: NetworkAppliance, p: AppliancePort) -> OverviewPort:
        peer = _peer(p.id)
        needed = port_poe_needed(a, p)
        cable, turned = cable_of.get(p.id, (None, False))
        path = paths.get(cable, [])
        path = path[::-1] if turned else path
        far_poe = bool(peer.port_poe) if peer is not None and peer.kind == "appliance" else None
        power, injector = poe_in(needed, path, far_poe, peer.port_poe_standard if peer else None)
        return OverviewPort(
            id=p.id,
            appliance_id=p.appliance_id,
            number=p.number,
            printed_number=p.printed_number,
            number_prefix=p.number_prefix,
            unnumbered_index=rank.get(p.id),
            label=p.label,
            speed=p.speed,
            link_speed=link_speed(p.speed, peer.speed) if peer else None,
            media=p.media,
            poe=p.poe,
            poe_standard=p.poe_standard,
            poe_out=poe_out(peer.poe_needed, path[::-1], p.poe, p.poe_standard) if peer else None,
            poe_needed=needed,
            poe_in=power,
            poe_injector=injector,
            role=p.role,
            untagged_vlan=p.untagged_vlan,
            tagged_vlans=p.tagged_vlans,
            disabled=p.disabled,
            mac=p.mac,
            bridges=bridges.get(p.id, []),
            bond_id=p.bond_id,
            created_at=p.created_at,
            updated_at=p.updated_at,
            peer=peer,
            path=read_path(path),
            uplink=uplink_of.get(p.id),
        )

    ports_by_appliance: dict[UUID, list[AppliancePort]] = {aid: [] for aid in target_ids}
    for p in ports.values():
        if p.appliance_id in target_ids:
            ports_by_appliance[p.appliance_id].append(p)

    parent_ids = load_parent_ids(session, target_ids)
    bridges = load_port_bridges(session, target_ids)
    pairs = load_router_pairs(session, ctx, None if whole else target_ids)
    node_ids = {n for ids in parent_ids.values() for n in ids}
    nodes = (
        {h.id: h for h in session.exec(scope_list(select(Host), Host, ctx).where(ids_in(session, Host.id, node_ids))).all()}
        if node_ids
        else {}
    )
    cluster_ids = {h.cluster_id for h in nodes.values() if h.cluster_id is not None}
    clusters = (
        {c.id: c for c in session.exec(scope_list(select(Cluster), Cluster, ctx).where(ids_in(session, Cluster.id, cluster_ids))).all()}
        if cluster_ids
        else {}
    )

    def _placement(a: NetworkAppliance) -> dict:
        runs_on = [nodes[n] for n in parent_ids.get(a.id, ()) if n in nodes]
        # The nodes of one placement are all in one cluster, or in none.
        cluster = clusters.get(runs_on[0].cluster_id) if runs_on else None
        return {
            "virtual": a.virtual,
            "parent_host_id": a.parent_host_id,
            "parent_host_ids": [h.id for h in runs_on],
            "parents": [NodeRef(id=h.id, hostname=h.hostname) for h in runs_on],
            "cluster": Ref(id=cluster.id, name=cluster.name) if cluster else None,
            "pair": [Ref(id=x.id, name=x.name) for x in pairs.get(a.id, ())],
        }

    lines_of: dict[UUID, set[UUID]] = {aid: set() for aid in target_ids}
    for pid, line in uplink_of.items():
        if pid in ports and ports[pid].appliance_id in lines_of:
            lines_of[ports[pid].appliance_id].add(line.id)
    public_addresses = PublicAddressLists(session, ctx, None if whole else Around(
        line_ids=set().union(*lines_of.values()), appliance_ids=target_ids,
    ))

    # Wireless uplinks (#580), read both ways.
    uplink_to = {a.id: a.wireless_uplink_id for a in appliances.values()}
    behind: dict[UUID, list[NetworkAppliance]] = {}
    for x in sorted(appliances.values(), key=lambda x: (x.name, str(x.id))):
        if x.wireless_uplink_id in appliances:
            behind.setdefault(x.wireless_uplink_id, []).append(x)
    ap_uplink_port = {
        p.appliance_id: p for p in ports.values()
        if appliances[p.appliance_id].kind == "ap" and p.number == AP_UPLINK_PORT_NUMBER
    }

    def _all_behind(aid: UUID) -> list[NetworkAppliance]:
        """Every access point that goes through `aid`, the nearest first."""
        found, queue, seen = [], list(behind.get(aid, [])), {aid}
        while queue:
            x = queue.pop(0)
            if x.id in seen:
                continue
            seen.add(x.id)
            found.append(x)
            queue += behind.get(x.id, [])
        return found

    def _air(a: NetworkAppliance) -> dict:
        path = [appliances[i] for i in upstream(a.wireless_uplink_id, uplink_to) if i in appliances]
        root = ap_uplink_port.get(path[-1].id) if path else None
        return {
            "wireless_path": [AirHop(id=x.id, name=x.name, model=x.model) for x in path],
            "wireless_path_peer": _peer(root.id) if root else None,
            "wireless_aps": [
                AirChild(id=x.id, name=x.name, model=x.model, then=[Ref(id=y.id, name=y.name) for y in _all_behind(x.id)])
                for x in behind.get(a.id, [])
            ],
        }

    subnets = cloud_subnets(networks.values(), appliances)
    inside: dict[UUID, list[CloudSubnet]] = {}
    goes_out: dict[UUID, list[CloudSubnet]] = {}
    for s in subnets.values():
        if s.cloud_network is not None:
            inside.setdefault(s.cloud_network.id, []).append(s)
        if s.way_out is not None:
            goes_out.setdefault(s.way_out.id, []).append(s)
    gateways = [a for a in targets if a.kind == "vpngw"]
    here = {a.site_id for a in gateways} - {None}
    vpns = session.exec(
        scope_list(select(SiteVpn), SiteVpn, ctx)
        .where(or_(ids_in(session, SiteVpn.site_a_id, here), ids_in(session, SiteVpn.site_b_id, here)))
    ).all() if here else []
    sites = ById(session, ctx, Site, whole=False)
    sites.need(i for v in vpns for i in (v.site_a_id, v.site_b_id))

    def _tunnels(a: NetworkAppliance) -> list[Tunnel]:
        if a.kind != "vpngw":
            return []
        own = {x.row.address for x in public_addresses.recorded if x.row.appliance_id == a.id}
        ends = [
            (v, ip, peer_site, peer_ip)
            for v in vpns
            for here, ip, peer_site, peer_ip in (
                (v.site_a_id, v.ip_a, v.site_b_id, v.ip_b), (v.site_b_id, v.ip_b, v.site_a_id, v.ip_a),
            )
            if here == a.site_id and peer_site in sites and any(x == ip or contains(x, ip) for x in own)
        ]
        return sorted(
            (
                Tunnel(vpn_id=v.id, site_id=site_id, site_name=sites[site_id].name, local_ip=ip, peer_ip=peer_ip)
                for v, ip, site_id, peer_ip in ends
            ),
            key=lambda t: (t.site_name, str(t.vpn_id)),
        )

    out = []
    for a in targets:
        own = sorted(ports_by_appliance[a.id], key=lambda p: p.number)
        own_bonds = sorted(
            (b for b in bonds_by_id.values() if b.appliance_id == a.id), key=lambda b: (b.name, str(b.id))
        )
        net = networks.get(a.management_network_id) if a.management_network_id else None
        out.append(
            ApplianceOverview(
                id=a.id,
                kind=a.kind,
                name=a.name,
                model=a.model,
                description=a.description,
                site_id=a.site_id,
                management_ip=a.management_ip,
                management_mac=a.management_mac,
                management_network=_network(net) if net else None,
                management_gateway=bool(net and a.management_ip and net.gateway == a.management_ip),
                addresses=[
                    OverviewAddress(
                        network=_network(networks[x.network_id]), ip=x.ip, port_id=x.port_id,
                        gateway=networks[x.network_id].gateway == x.ip,
                    )
                    for x in addresses.get(a.id, ())
                    if x.network_id in networks
                ],
                **_placement(a),
                managed=a.managed,
                poe_needed=a.poe_needed,
                integrated_ap=a.integrated_ap,
                external_source=a.external_source,
                external_id=a.external_id,
                panel_layout=a.panel_layout,
                created_at=a.created_at,
                updated_at=a.updated_at,
                wifis=sorted(wifis_by_appliance[a.id], key=lambda w: (w.name, str(w.id))),
                wifi_clients=sorted(clients_by_appliance[a.id], key=lambda c: (c.hostname, c.interface, str(c.interface_id))),
                **_air(a),
                ports=[_port(a, p) for p in own],
                bonds=[
                    OverviewBond(
                        id=b.id,
                        name=b.name,
                        mode=b.mode,
                        member_ids=[
                            p.id
                            for p in sorted(
                                (p for p in own if p.bond_id == b.id),
                                # Same order as routers/bonds.py: bond_order ASC NULLS LAST, then number.
                                key=lambda p: (p.bond_order is None, p.bond_order or 0, p.number),
                            )
                        ],
                    )
                    for b in own_bonds
                ],
                public_addresses=public_addresses.of(lines_of[a.id], a.id),
                ranges=a.ranges,
                cloud_network=(
                    Ref(id=a.cloud_network_id, name=appliances[a.cloud_network_id].name)
                    if a.cloud_network_id in appliances else None
                ),
                subnets=inside.get(a.id, []),
                way_out_of=goes_out.get(a.id, []),
                tunnels=_tunnels(a),
            )
        )
    return out

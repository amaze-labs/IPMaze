"""GET /api/hosts/overview — one aggregated row per host for the hosts tree.

The row is everything the list, the inline panel and the detail page render
(interfaces with their network, cabling and VM bridges, bonds in member
order, labels, cluster, derived site, HA placement and its inverse), so the
SPA never stitches seven endpoints together. Built from a FIXED number of
bulk queries whatever the host count — never one query per row.

Every key of every object is always present (`null` when not applicable):
the frontend schema is nullable-not-optional. Never serialize with
`exclude_none`.

Mounted in main.py BEFORE the hosts router: `/api/hosts/{host_id}` is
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
    ApplianceLink,
    ApplianceParent,
    AppliancePort,
    Bond,
    Cluster,
    Host,
    HostLabel,
    HostLink,
    HostParent,
    Interface,
    InterfaceBridge,
    Label,
    Network,
    NetworkAppliance,
    Overlay,
    PathStep,
    PublicAddress,
    Uplink,
    UplinkRead,
    Wifi,
    broadcasting,
)
from routers._around import ById
from routers._around_site import hosts_around_site
from routers._host_site import derive_host_sites, public_address_sites, settle_host_sites
from routers._mesh import site_excluded_network_ids
from routers._iface_label import interface_label
from routers._iface_wifi import interface_ap_ids
from routers._iface_order import first_own_address, interface_sort_key
from routers._in_line import Path, PoeInjector, load_paths, poe_in, read_path
from routers._link_speed import link_speed
from routers._poe import PoeState
from routers._port_name import load_unnumbered_indexes
from routers._public_address_rows import Around, PublicAddressLists, PublicAddressRow
from routers._public_addresses import addresses_by, uplink_reads
from routers._scope import scope_list
from ssh_options import SshConnect, ssh_connect

router = APIRouter(dependencies=[Depends(get_context)])


class Ref(BaseModel):
    id: UUID
    name: str


class OverviewNetwork(BaseModel):
    id: UUID
    subnet: str
    vlan: Optional[int]
    description: Optional[str]
    site_id: Optional[UUID]


class CabledTo(BaseModel):
    """Either end of a cable: an appliance port (the `appliance_*` / `port_*`
    keys set, `host_*` / `interface*` null) or another host's interface
    (the reverse). One shape so the frontend schema stays a single object."""

    kind: Literal["appliance", "host"]
    appliance_id: Optional[UUID]
    appliance_name: Optional[str]
    appliance_kind: Optional[str]
    port_number: Optional[int]
    port_label: Optional[str]
    port_role: Optional[str]
    # What the port's name needs (#519): its printed number, else its media
    # and its rank among the unnumbered ports of that media.
    port_printed_number: Optional[int]
    port_number_prefix: Optional[str]
    port_media: Optional[str]
    port_unnumbered_index: Optional[int]
    # The PoE the port supplies (#583); null for a host interface.
    port_poe: Optional[bool]
    port_poe_standard: Optional[str]
    # The far end's own type and speed (#726), the port's or the interface's.
    media: Optional[str]
    speed: Optional[str]
    host_id: Optional[UUID]
    hostname: Optional[str]
    interface_id: Optional[UUID]
    interface: Optional[str]


class OverviewWifi(BaseModel):
    """An interface's wireless connection (#204): the Wi-Fi, and the APs it
    joins (#363) by name — empty = through any AP broadcasting it."""

    wifi_id: UUID
    ssid: str
    aps: list[Ref]


class OverviewBridge(BaseModel):
    bridge_interface_id: UUID
    host_id: UUID
    hostname: str
    interface: str


class OverviewInterface(BaseModel):
    id: UUID
    # The recorded name, null when the device exposes none (#201); `label`
    # is what to call it on screen (`routers/_iface_label.py`).
    name: Optional[str]
    label: str
    ip: Optional[str]
    mac: Optional[str]
    addressing: str
    tagged: bool
    # The PoE it needs (#583), and how the port it is cabled to powers it
    # (null = needs none, or not cabled to an appliance).
    poe_needed: Optional[str]
    poe_in: Optional[PoeState]
    # The injector on its cable that powers it instead (#749).
    poe_injector: Optional[PoeInjector]
    # Its port's type and speed (#726), and the speed to expect on its cable:
    # the lower of the two ends (null = not cabled, or an end's is not recorded).
    media: Optional[str]
    speed: Optional[str]
    link_speed: Optional[str]
    network: Optional[OverviewNetwork]
    bond_id: Optional[UUID]
    represents_bond_id: Optional[UUID]
    bridged_to_interface_id: Optional[UUID]
    cabled_to: Optional[CabledTo]
    # What its cable passes through (#749), from this interface outwards.
    path: list[PathStep]
    wifi: Optional[OverviewWifi]
    bridges: list[OverviewBridge]
    # The Internet line it is on (#597).
    uplink: Optional[UplinkRead]
    # The public addresses and subnets it has (#610).
    public_addresses: list[str]


class OverviewBond(BaseModel):
    id: UUID
    name: str
    mode: str
    member_ids: list[UUID]
    interface_id: Optional[UUID]


class PlacedAppliance(BaseModel):
    """A virtual appliance that may run on this node (#584); `current` = it is
    known to run here."""
    id: UUID
    name: str
    kind: str
    current: bool


class HostOverview(BaseModel):
    id: UUID
    hostname: str
    description: Optional[str]
    kind: str
    role: Optional[str]
    ssh_options: Optional[str]
    ssh: SshConnect
    external_source: Optional[str]
    external_id: Optional[str]
    created_at: datetime
    updated_at: datetime
    site_id: Optional[UUID]
    cluster: Optional[Ref]
    derived_cluster: Optional[Ref]
    labels: list[Ref]
    parent_host_id: Optional[UUID]
    parent_host_ids: list[UUID]
    guest_ids: list[UUID]
    appliances: list[PlacedAppliance]
    interfaces: list[OverviewInterface]
    bonds: list[OverviewBond]
    # What comes in on its lines and what its interfaces have (#610).
    public_addresses: list[PublicAddressRow]


def _member_sort_key(i: Interface):
    """Same order as `routers/bonds.py` `_members`: bond_order ASC NULLS
    LAST, then name, then ip."""
    return (i.bond_order is None, i.bond_order or 0, i.name or "", i.ip or "")


def _around(session: Session, ctx: RequestContext, host_id: UUID) -> set[UUID]:
    """A host and the others its page shows (#754): its guests and the nodes
    they may run on, its own nodes, and who is on one of its networks."""
    def placed(column, ids) -> list[HostParent]:
        return session.exec(select(HostParent).where(ids_in(session, column, ids))).all()

    guests = {p.vm_host_id for p in placed(HostParent.parent_host_id, [host_id])}
    nodes = {p.parent_host_id for p in placed(HostParent.vm_host_id, [host_id, *guests])}
    nets = session.exec(
        scope_list(select(Interface.network_id), Interface, ctx).where(Interface.host_id == host_id)
    ).all()
    seen = ById(session, ctx, Network, whole=False)
    seen.need(nets)  # a hidden one is on nobody (#742)
    neighbours = session.exec(
        scope_list(select(Interface.host_id), Interface, ctx).where(ids_in(session, Interface.network_id, seen))
    ).all()
    return {host_id, *guests, *nodes, *neighbours}


@router.get("/api/hosts/overview", response_model=list[HostOverview], tags=["hosts"])
def read_hosts_overview(
    host_id: Optional[UUID] = None,
    network_id: Optional[UUID] = None,
    around_host_id: Optional[UUID] = None,
    around_site_id: Optional[UUID] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Every host with its interfaces (address, network, addressing, cable or
    Wi-Fi, a display `label` for an unnamed one), bonds, labels, cluster, site
    HA placement (`parent_host_ids`, `guest_ids`) and the virtual appliances
    that may run on it (`appliances`) in one call — the read
    that answers "what is on my network". `host_id` narrows it to one host,
    `network_id` to the ones with an interface on that network, `around_host_id`
    to a host and the ones its page shows: its guests and their nodes, its own
    nodes, and who is on one of its networks, `around_site_id` to the ones a
    site's drawings show: its hosts, who is on one of its networks or has a
    public address that comes in there, who is cabled to its devices, the nodes
    they run on, and the guests of these with an Internet line of their own.
    Together they all narrow."""
    # Every in-scope host, once: the target rows, but also the names of the
    # far ends (cabled peer, bridge node, guests) — those can sit outside the
    # filters while still being in scope. With one, each is read when needed
    # (#754).
    whole = host_id is None and network_id is None and around_host_id is None and around_site_id is None
    all_hosts = ById(session, ctx, Host, whole=whole)
    for asked in (host_id, around_host_id):
        if asked is not None:
            all_hosts.need([asked])
            if asked not in all_hosts:
                raise api_error("host_not_found")
    narrowed: list[set[UUID]] = []
    if host_id is not None:
        narrowed.append({host_id})
    if network_id is not None:
        seen = select(Network.id).where(Network.id == network_id)  # a hidden one is on nobody (#742)
        narrowed.append(set(session.exec(select(Interface.host_id).where(Interface.network_id.in_(seen))).all()))
    if around_host_id is not None:
        narrowed.append(_around(session, ctx, around_host_id))
    if around_site_id is not None:
        narrowed.append(hosts_around_site(session, ctx, around_site_id))
    wanted = set.intersection(*narrowed) if narrowed else None
    if wanted is not None:
        all_hosts.need(wanted)
    targets = sorted(
        (h for h in all_hosts.values() if wanted is None or h.id in wanted), key=lambda h: (h.hostname, str(h.id))
    )
    if not targets:
        return []
    target_ids = [h.id for h in targets]

    networks_by_id = ById(session, ctx, Network, whole=whole)
    clusters = ById(session, ctx, Cluster, whole=whole)
    wifis_by_id = ById(session, ctx, Wifi, whole=whole)
    aps_by_id = ById(session, ctx, NetworkAppliance, broadcasting(), whole=whole)

    def _wifi(i: Interface) -> Optional[OverviewWifi]:
        w = wifis_by_id.get(i.wifi_id) if i.wifi_id is not None else None
        if w is None:
            return None
        aps = [Ref(id=a, name=aps_by_id[a].name) for a in aps_of.get(i.id, []) if a in aps_by_id]
        return OverviewWifi(wifi_id=w.id, ssid=w.ssid, aps=sorted(aps, key=lambda r: (r.name, str(r.id))))

    labels_by_host: dict[UUID, list[Ref]] = {hid: [] for hid in target_ids}
    for hid, label_id, name in session.exec(
        scope_list(
            select(HostLabel.host_id, Label.id, Label.name)
            .join(Label, Label.id == HostLabel.label_id)
            .where(ids_in(session, HostLabel.host_id, target_ids)),
            Label,
            ctx,
        )
    ).all():
        labels_by_host[hid].append(Ref(id=label_id, name=name))

    # Placement both ways in one query: the targets' eligible nodes, and the
    # VMs placed on a target (its guests — full list even under a filter).
    parents_by_vm: dict[UUID, list[UUID]] = {hid: [] for hid in target_ids}
    guests_by_node: dict[UUID, list[UUID]] = {hid: [] for hid in target_ids}
    placements = session.exec(
        select_rows(HostParent)
        .where(or_(ids_in(session, HostParent.vm_host_id, target_ids), ids_in(session, HostParent.parent_host_id, target_ids)))
        .order_by(HostParent.created_at, HostParent.parent_host_id)
    ).all()
    all_hosts.need(i for hp in placements for i in (hp.vm_host_id, hp.parent_host_id))
    for hp in placements:
        if hp.vm_host_id not in all_hosts or hp.parent_host_id not in all_hosts:
            continue
        if hp.vm_host_id in parents_by_vm:
            parents_by_vm[hp.vm_host_id].append(hp.parent_host_id)
        if hp.parent_host_id in guests_by_node:
            guests_by_node[hp.parent_host_id].append(hp.vm_host_id)

    appliances_by_node: dict[UUID, list[PlacedAppliance]] = {hid: [] for hid in target_ids}
    for node_id, a in session.exec(
        scope_list(
            select(ApplianceParent.host_id, NetworkAppliance)
            .join(NetworkAppliance, NetworkAppliance.id == ApplianceParent.appliance_id)
            .where(ids_in(session, ApplianceParent.host_id, target_ids))
            .order_by(NetworkAppliance.name, NetworkAppliance.id),
            NetworkAppliance,
            ctx,
        )
    ).all():
        appliances_by_node[node_id].append(
            PlacedAppliance(id=a.id, name=a.name, kind=a.kind, current=a.parent_host_id == node_id)
        )

    ifaces = session.exec(
        scope_list(select_rows(Interface), Interface, ctx).where(ids_in(session, Interface.host_id, target_ids))
    ).all()
    iface_ids = [i.id for i in ifaces]
    ifaces_by_id = {i.id: i for i in ifaces}
    networks_by_id.need(i.network_id for i in ifaces)
    wifis_by_id.need(i.wifi_id for i in ifaces)
    clusters.need([*(h.cluster_id for h in targets), *(all_hosts[p[0]].cluster_id for p in parents_by_vm.values() if p)])
    overlays = scope_list(select(Overlay), Overlay, ctx)
    if not whole:
        overlays = overlays.where(ids_in(session, Overlay.network_id, networks_by_id))
    overlay_network_ids = site_excluded_network_ids(networks_by_id.values(), session.exec(overlays).all())

    bonds = session.exec(
        scope_list(select(Bond), Bond, ctx).where(ids_in(session, Bond.host_id, target_ids))
    ).all()

    appliance_cable: dict[UUID, CabledTo] = {}
    host_peer: dict[UUID, UUID] = {}
    bridges_raw: list[InterfaceBridge] = []
    path_of: dict[UUID, Path] = {}  # by interface, from it outwards
    if iface_ids:
        # The link AND the appliance it reaches are scoped: a link row can
        # never point across scopes today, but the name we print must not
        # depend on that (defence in depth, same statement — no extra query).
        cable_rows = session.exec(
            scope_list(
                scope_list(
                    select(ApplianceLink, AppliancePort, NetworkAppliance)
                    .join(AppliancePort, AppliancePort.id == ApplianceLink.port_id)
                    .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
                    .where(ids_in(session, ApplianceLink.peer_interface_id, iface_ids)),
                    ApplianceLink,
                    ctx,
                ),
                NetworkAppliance,
                ctx,
            )
        ).all()
        rank = load_unnumbered_indexes(session, {appliance.id for _, _, appliance in cable_rows})
        link_ids = {link.id: link.peer_interface_id for link in session.exec(
            scope_list(select_rows(ApplianceLink), ApplianceLink, ctx).where(ids_in(session, ApplianceLink.peer_interface_id, iface_ids))
        ).all()}
        for link_id, path in load_paths(session, ApplianceLink, link_ids).items():
            path_of[link_ids[link_id]] = path[::-1]
        for link, port, appliance in cable_rows:
            appliance_cable[link.peer_interface_id] = CabledTo(
                kind="appliance",
                appliance_id=appliance.id,
                appliance_name=appliance.name,
                appliance_kind=appliance.kind,
                port_number=port.number,
                port_label=port.label,
                port_role=port.role,
                port_printed_number=port.printed_number,
                port_number_prefix=port.number_prefix,
                port_media=port.media,
                port_unnumbered_index=rank.get(port.id),
                port_poe=port.poe,
                port_poe_standard=port.poe_standard,
                media=port.media,
                speed=port.speed,
                host_id=None,
                hostname=None,
                interface_id=None,
                interface=None,
            )
        host_cables = session.exec(
            scope_list(select_rows(HostLink), HostLink, ctx).where(
                or_(ids_in(session, HostLink.interface_a_id, iface_ids), ids_in(session, HostLink.interface_b_id, iface_ids))
            )
        ).all()
        host_paths = load_paths(session, HostLink, [hl.id for hl in host_cables])
        for hl in host_cables:
            # Canonical order in storage: either side may be ours (both, for
            # two interfaces of the same host).
            if hl.interface_a_id in ifaces_by_id:
                host_peer[hl.interface_a_id] = hl.interface_b_id
                path_of[hl.interface_a_id] = host_paths.get(hl.id, [])
            if hl.interface_b_id in ifaces_by_id:
                host_peer[hl.interface_b_id] = hl.interface_a_id
                path_of[hl.interface_b_id] = host_paths.get(hl.id, [])[::-1]
        bridges_raw = session.exec(
            scope_list(select_rows(InterfaceBridge), InterfaceBridge, ctx).where(
                ids_in(session, InterfaceBridge.vm_interface_id, iface_ids)
            )
        ).all()

    # Far-end interfaces (cabled peer, bridge) not already loaded: one query.
    far_ids = ({*host_peer.values()} | {b.bridge_interface_id for b in bridges_raw}) - ifaces_by_id.keys()
    far_ifaces = dict(ifaces_by_id)
    if far_ids:
        for i in session.exec(
            scope_list(select_rows(Interface), Interface, ctx).where(ids_in(session, Interface.id, far_ids))
        ).all():
            far_ifaces[i.id] = i
        networks_by_id.need(far_ifaces[i].network_id for i in far_ids if i in far_ifaces)
        all_hosts.need(far_ifaces[i].host_id for i in far_ids if i in far_ifaces)

    def _host_cable(peer_id: UUID) -> Optional[CabledTo]:
        peer = far_ifaces.get(peer_id)
        peer_host = all_hosts.get(peer.host_id) if peer is not None else None
        if peer_host is None:
            return None
        return CabledTo(
            kind="host",
            appliance_id=None,
            appliance_name=None,
            appliance_kind=None,
            port_number=None,
            port_label=None,
            port_role=None,
            port_printed_number=None,
            port_number_prefix=None,
            port_media=None,
            port_unnumbered_index=None,
            port_poe=None,
            port_poe_standard=None,
            media=peer.media,
            speed=peer.speed,
            host_id=peer_host.id,
            hostname=peer_host.hostname,
            interface_id=peer.id,
            interface=interface_label(peer, networks_by_id.get(peer.network_id)),
        )

    bridges_by_iface: dict[UUID, list[OverviewBridge]] = {}
    for b in bridges_raw:
        br = far_ifaces.get(b.bridge_interface_id)
        br_host = all_hosts.get(br.host_id) if br is not None else None
        if br_host is None:
            continue
        bridges_by_iface.setdefault(b.vm_interface_id, []).append(
            OverviewBridge(
                bridge_interface_id=br.id,
                host_id=br_host.id,
                hostname=br_host.hostname,
                interface=interface_label(br, networks_by_id.get(br.network_id)),
            )
        )
    for lst in bridges_by_iface.values():
        lst.sort(key=lambda x: (x.hostname, x.interface, str(x.bridge_interface_id)))

    own_lines = Uplink.interface_id.is_not(None) if whole else ids_in(session, Uplink.interface_id, iface_ids)
    uplink_of = {
        u.interface_id: u
        for u in uplink_reads(session, session.exec(scope_list(select(Uplink), Uplink, ctx).where(own_lines)).all())
    }

    sites = settle_host_sites(
        session,
        derive_host_sites(ifaces, networks_by_id, overlay_network_ids, public_address_sites(session, ifaces)),
        target_ids,
    )
    addresses = PublicAddressLists(session, ctx, None if whole else Around(
        line_ids=[u.id for u in uplink_of.values()], host_ids=target_ids,
    ))
    addresses_of = addresses_by(session, PublicAddress.interface_id, [i.id for i in ifaces])

    aps_of = interface_ap_ids(session, [i.id for i in ifaces if i.wifi_id is not None])
    aps_by_id.need(a for aps in aps_of.values() for a in aps)
    ifaces_by_host: dict[UUID, list[Interface]] = {hid: [] for hid in target_ids}
    members_by_bond: dict[UUID, list[Interface]] = {}
    device_by_bond: dict[UUID, UUID] = {}
    for i in ifaces:
        ifaces_by_host[i.host_id].append(i)
        if i.bond_id is not None:
            members_by_bond.setdefault(i.bond_id, []).append(i)
        if i.represents_bond_id is not None:
            device_by_bond[i.represents_bond_id] = i.id
    bonds_by_host: dict[UUID, list[OverviewBond]] = {hid: [] for hid in target_ids}
    for b in sorted(bonds, key=lambda b: (b.name, str(b.id))):
        bonds_by_host[b.host_id].append(
            OverviewBond(
                id=b.id,
                name=b.name,
                mode=b.mode,
                member_ids=[m.id for m in sorted(members_by_bond.get(b.id, []), key=_member_sort_key)],
                interface_id=device_by_bond.get(b.id),
            )
        )

    def _ref(cluster_id: Optional[UUID]) -> Optional[Ref]:
        c = clusters.get(cluster_id) if cluster_id is not None else None
        return Ref(id=c.id, name=c.name) if c is not None else None

    def _network(nid: Optional[UUID]) -> Optional[OverviewNetwork]:
        n = networks_by_id.get(nid) if nid is not None else None
        if n is None:
            return None
        return OverviewNetwork(
            id=n.id, subnet=n.subnet, vlan=n.vlan, description=n.description, site_id=n.site_id
        )

    out: list[HostOverview] = []
    for h in targets:
        parent_ids = parents_by_vm[h.id]
        # Every eligible node of one VM sits in the same cluster
        # (`_replace_host_parents`), so the first one speaks for all.
        derived = _ref(all_hosts[parent_ids[0]].cluster_id) if parent_ids else None
        guests = sorted(guests_by_node[h.id], key=lambda g: (all_hosts[g].hostname, str(g)))
        cabled_to = {
            i.id: appliance_cable.get(i.id) or (_host_cable(host_peer[i.id]) if i.id in host_peer else None)
            for i in ifaces_by_host[h.id]
        }
        power = {
            i.id: poe_in(
                i.poe_needed, path_of.get(i.id, []),
                bool(cable.port_poe) if (cable := appliance_cable.get(i.id)) is not None else None,
                cable.port_poe_standard if cable is not None else None,
            )
            for i in ifaces_by_host[h.id]
        }
        interfaces = [
            OverviewInterface(
                id=i.id,
                name=i.name,
                label=interface_label(i, networks_by_id.get(i.network_id)),
                ip=i.ip,
                mac=i.mac,
                addressing=i.addressing,
                tagged=i.tagged,
                poe_needed=i.poe_needed,
                poe_in=power[i.id][0],
                poe_injector=power[i.id][1],
                media=i.media,
                speed=i.speed,
                link_speed=link_speed(i.speed, far.speed) if (far := cabled_to[i.id]) is not None else None,
                network=_network(i.network_id),
                bond_id=i.bond_id,
                represents_bond_id=i.represents_bond_id,
                bridged_to_interface_id=i.bridged_to_interface_id,
                cabled_to=cabled_to[i.id],
                path=read_path(path_of.get(i.id, [])),
                wifi=_wifi(i),
                bridges=bridges_by_iface.get(i.id, []),
                uplink=uplink_of.get(i.id),
                public_addresses=addresses_of.get(i.id, []),
            )
            for i in sorted(ifaces_by_host[h.id], key=interface_sort_key)
        ]
        out.append(
            HostOverview(
                id=h.id,
                hostname=h.hostname,
                description=h.description,
                kind=h.kind,
                role=h.role,
                ssh_options=h.ssh_options,
                ssh=ssh_connect(h.ssh_options, first_own_address(ifaces_by_host[h.id], networks_by_id, overlay_network_ids)),
                external_source=h.external_source,
                external_id=h.external_id,
                created_at=h.created_at,
                updated_at=h.updated_at,
                site_id=sites.get(h.id),
                cluster=_ref(h.cluster_id),
                derived_cluster=derived,
                labels=sorted(labels_by_host[h.id], key=lambda r: (r.name, str(r.id))),
                parent_host_id=h.parent_host_id,
                parent_host_ids=parent_ids,
                guest_ids=guests,
                appliances=appliances_by_node[h.id],
                interfaces=interfaces,
                bonds=bonds_by_host[h.id],
                public_addresses=addresses.of(
                    {uplink_of[i.id].id for i in ifaces_by_host[h.id] if i.id in uplink_of}, h.id
                ),
            )
        )
    return out

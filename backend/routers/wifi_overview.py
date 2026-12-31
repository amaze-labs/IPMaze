"""GET /api/wifis/overview — one aggregated row per Wi-Fi for the Wi-Fi cards
and the answer-first Wi-Fi detail.

A Wi-Fi row has no site of its own: it REACHES a site through the networks
it is on (`NetworkWifi`) and through the access points broadcasting
it (`ApplianceWifi`), and every site says which — `via_ap_ids` /
`via_network_ids` — so the SPA never re-derives it. Built from a fixed
number of bulk queries whatever the Wi-Fi count.

Every key is always present (`null` / `[]` / `0`): the frontend schema is
nullable-not-optional, so never serialize with `exclude_none`.

Mounted in main.py BEFORE the wifis router: `/api/wifis/{wifi_id}` is
UUID-typed and would otherwise answer 422 for "overview".
"""

from collections import defaultdict
from ipaddress import ip_network
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from api_errors import api_error
from db_types import ids_in
from pydantic import BaseModel
from sqlmodel import Session, select

from dependencies import RequestContext, get_context, get_session
from models import ApplianceWifi, Host, Interface, Network, NetworkAppliance, NetworkWifi, Site, Wifi
from routers._iface_label import interface_label
from routers._iface_wifi import interface_ap_ids
from routers._scope import scope_list

router = APIRouter(dependencies=[Depends(get_context)])


class WifiSite(BaseModel):
    site_id: UUID
    name: str
    via_ap_ids: list[UUID]
    via_network_ids: list[UUID]


class WifiNetwork(BaseModel):
    id: UUID
    subnet: str
    description: Optional[str]
    vlan: Optional[int]
    site_id: UUID


class WifiAp(BaseModel):
    id: UUID
    name: str
    model: Optional[str]
    site_id: UUID
    management_ip: Optional[str]


class ApRef(BaseModel):
    id: UUID
    name: str


class WifiClient(BaseModel):
    """A host interface recorded on this Wi-Fi (#204), and the APs it joins
    (#363) — empty = through any AP broadcasting it on its network's site."""

    host_id: UUID
    hostname: str
    interface_id: UUID
    interface: str
    ip: Optional[str]
    addressing: str
    network_id: Optional[UUID]
    aps: list[ApRef]


class WifiOverview(BaseModel):
    wifi_id: UUID
    sites: list[WifiSite]
    networks: list[WifiNetwork]
    aps: list[WifiAp]
    clients: list[WifiClient]


def _subnet_key(subnet: str):
    n = ip_network(subnet, strict=False)
    return (n.version, int(n.network_address), n.prefixlen)


@router.get("/api/wifis/overview", response_model=list[WifiOverview], tags=["wifis"])
def read_wifis_overview(
    wifi_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Per Wi-Fi: the sites it is broadcast at, its networks, the APs that
    broadcast it and the interfaces connected to it. `wifi_id` narrows it to one."""
    wifis = {w.id: w for w in session.exec(scope_list(select(Wifi), Wifi, ctx)).all()}
    if wifi_id is not None:
        if wifi_id not in wifis:
            raise api_error("wifi_not_found")
        targets = [wifis[wifi_id]]
    else:
        targets = sorted(wifis.values(), key=lambda w: (w.ssid, str(w.id)))
    if not targets:
        return []
    target_ids = [w.id for w in targets]

    sites = {s.id: s for s in session.exec(scope_list(select(Site), Site, ctx)).all()}

    net_by_id: dict[UUID, Network] = {}
    nets_by_wifi: dict[UUID, list[Network]] = defaultdict(list)
    for wid, n in session.exec(
        scope_list(
            select(NetworkWifi.wifi_id, Network).join(Network, Network.id == NetworkWifi.network_id),
            Network,
            ctx,
        ).where(ids_in(session, NetworkWifi.wifi_id, target_ids))
    ).all():
        net_by_id[n.id] = n
        nets_by_wifi[wid].append(n)

    appliances = {
        a.id: a
        for a in session.exec(scope_list(select(NetworkAppliance), NetworkAppliance, ctx)).all()
    }
    aps_by_wifi: dict[UUID, list[NetworkAppliance]] = defaultdict(list)
    for appliance_id, wid in session.exec(
        select(ApplianceWifi.appliance_id, ApplianceWifi.wifi_id).where(
            ids_in(session, ApplianceWifi.wifi_id, target_ids)
        )
    ).all():
        if appliance_id in appliances:
            aps_by_wifi[wid].append(appliances[appliance_id])

    clients_by_wifi: dict[UUID, list[WifiClient]] = defaultdict(list)
    wireless = session.exec(
        scope_list(select(Interface), Interface, ctx).where(ids_in(session, Interface.wifi_id, target_ids))
    ).all()
    if wireless:
        hosts = {
            h.id: h
            for h in session.exec(
                scope_list(select(Host), Host, ctx).where(ids_in(session, Host.id, {i.host_id for i in wireless}))
            ).all()
        }
        aps_of = interface_ap_ids(session, [i.id for i in wireless])
        for i in wireless:
            h = hosts.get(i.host_id)
            if h is None:
                continue
            joined = sorted((appliances[a] for a in aps_of[i.id] if a in appliances), key=lambda a: (a.name, str(a.id)))
            clients_by_wifi[i.wifi_id].append(
                WifiClient(
                    host_id=h.id, hostname=h.hostname, interface_id=i.id,
                    interface=interface_label(i, net_by_id.get(i.network_id)),
                    ip=i.ip, addressing=i.addressing, network_id=i.network_id,
                    aps=[ApRef(id=a.id, name=a.name) for a in joined],
                )
            )

    out = []
    for w in targets:
        nets = sorted(nets_by_wifi[w.id], key=lambda n: _subnet_key(n.subnet))
        aps = sorted(aps_by_wifi[w.id], key=lambda a: (a.name, str(a.id)))
        via: dict[UUID, dict[str, list[UUID]]] = defaultdict(lambda: {"aps": [], "nets": []})
        for a in aps:
            via[a.site_id]["aps"].append(a.id)
        for n in nets:
            if n.site_id is None:
                continue
            via[n.site_id]["nets"].append(n.id)
        reached = [
            WifiSite(
                site_id=sid,
                name=sites[sid].name,
                via_ap_ids=v["aps"],
                via_network_ids=v["nets"],
            )
            for sid, v in via.items()
            if sid in sites
        ]
        reached.sort(key=lambda s: (s.name, str(s.site_id)))
        out.append(
            WifiOverview(
                wifi_id=w.id,
                sites=reached,
                networks=[
                    WifiNetwork(
                        id=n.id,
                        subnet=n.subnet,
                        description=n.description,
                        vlan=n.vlan,
                        site_id=n.site_id,
                    )
                    for n in nets
                ],
                aps=[
                    WifiAp(
                        id=a.id,
                        name=a.name,
                        model=a.model,
                        site_id=a.site_id,
                        management_ip=a.management_ip,
                    )
                    for a in aps
                ],
                clients=sorted(clients_by_wifi[w.id], key=lambda c: (c.hostname, c.interface, str(c.interface_id))),
            )
        )
    return out

"""GET /api/wifis/overview — one aggregated row per Wi-Fi for the Wi-Fi cards
and the answer-first Wi-Fi detail.

A Wi-Fi row has no site of its own: it REACHES a site through the networks
mapped to it (`Network.wifi_id`) and through the access points broadcasting
it (`ApplianceWifi`), and every site says which — `via_ap_ids` /
`via_network_ids` — so the SPA never re-derives it. `clients` counts the
distinct hosts with an interface on the Wi-Fi's networks (static or DHCP):
a host on two of them is one client. Built from a fixed number of bulk
queries whatever the Wi-Fi count.

Every key is always present (`null` / `[]` / `0`): the frontend schema is
nullable-not-optional, so never serialize with `exclude_none`.

Mounted in main.py BEFORE the wifis router: `/api/wifis/{wifi_id}` is
UUID-typed and would otherwise answer 422 for "overview".
"""

from collections import defaultdict
from ipaddress import ip_network
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import Session, select

from dependencies import RequestContext, get_context, get_session
from models import ApplianceWifi, Host, Interface, Network, NetworkAppliance, Site, Wifi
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
    hosts: int


class WifiAp(BaseModel):
    id: UUID
    name: str
    model: Optional[str]
    site_id: UUID
    management_ip: Optional[str]


class WifiOverview(BaseModel):
    wifi_id: UUID
    sites: list[WifiSite]
    networks: list[WifiNetwork]
    aps: list[WifiAp]
    clients: int


def _subnet_key(subnet: str):
    n = ip_network(subnet, strict=False)
    return (n.version, int(n.network_address), n.prefixlen)


@router.get("/api/wifis/overview", response_model=list[WifiOverview], tags=["wifis"])
def read_wifis_overview(
    wifi_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    wifis = {w.id: w for w in session.exec(scope_list(select(Wifi), Wifi, ctx)).all()}
    if wifi_id is not None:
        if wifi_id not in wifis:
            raise HTTPException(status_code=404, detail="Wifi not found")
        targets = [wifis[wifi_id]]
    else:
        targets = sorted(wifis.values(), key=lambda w: (w.ssid, str(w.id)))
    if not targets:
        return []
    target_ids = [w.id for w in targets]

    sites = {s.id: s for s in session.exec(scope_list(select(Site), Site, ctx)).all()}

    networks = session.exec(
        scope_list(select(Network), Network, ctx).where(Network.wifi_id.in_(target_ids))
    ).all()
    nets_by_wifi: dict[UUID, list[Network]] = defaultdict(list)
    for n in networks:
        nets_by_wifi[n.wifi_id].append(n)

    # Hosts per network, and per Wi-Fi as a set so a host on two of its
    # networks counts once. Only hosts in scope vote.
    hosts_by_net: dict[UUID, set[UUID]] = defaultdict(set)
    net_ids = [n.id for n in networks]
    if net_ids:
        scoped_hosts = {h for h in session.exec(scope_list(select(Host.id), Host, ctx)).all()}
        for host_id, network_id in session.exec(
            select(Interface.host_id, Interface.network_id).where(Interface.network_id.in_(net_ids))
        ).all():
            if host_id in scoped_hosts:
                hosts_by_net[network_id].add(host_id)

    appliances = {
        a.id: a
        for a in session.exec(scope_list(select(NetworkAppliance), NetworkAppliance, ctx)).all()
    }
    aps_by_wifi: dict[UUID, list[NetworkAppliance]] = defaultdict(list)
    for appliance_id, wid in session.exec(
        select(ApplianceWifi.appliance_id, ApplianceWifi.wifi_id).where(
            ApplianceWifi.wifi_id.in_(target_ids)
        )
    ).all():
        if appliance_id in appliances:
            aps_by_wifi[wid].append(appliances[appliance_id])

    out = []
    for w in targets:
        nets = sorted(nets_by_wifi[w.id], key=lambda n: _subnet_key(n.subnet))
        aps = sorted(aps_by_wifi[w.id], key=lambda a: (a.name, str(a.id)))
        via: dict[UUID, dict[str, list[UUID]]] = defaultdict(lambda: {"aps": [], "nets": []})
        for a in aps:
            via[a.site_id]["aps"].append(a.id)
        for n in nets:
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
                        hosts=len(hosts_by_net[n.id]),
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
                clients=len(set().union(*(hosts_by_net[n.id] for n in nets))),
            )
        )
    return out

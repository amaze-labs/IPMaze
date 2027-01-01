"""The rows `GET /api/topology` draws from: the whole scope, or only what a
site's or a network's graph can touch (#754). What is IN the graph is decided
by the route alone, on these rows: here they may be more, never fewer."""

from typing import Any, Optional
from uuid import UUID

from sqlalchemy import or_
from sqlmodel import Session, select

from api_errors import api_error
from db_types import ids_in
from dependencies import RequestContext
from models import (
    ApplianceAddress,
    ApplianceLink,
    AppliancePort,
    Bond,
    Host,
    HostLink,
    Interface,
    InterfaceBridge,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
    SiteVpn,
    Vip,
)
from routers._around import ById
from routers._host_site import hosts_maybe_at, public_address_sites

_MODELS = {
    "sites": Site, "networks": Network, "appliances": NetworkAppliance, "hosts": Host, "vips": Vip,
    "interfaces": Interface, "ports": AppliancePort, "links": ApplianceLink, "host_links": HostLink,
    "interface_bridges": InterfaceBridge, "vpns": SiteVpn, "bonds": Bond, "overlays": Overlay,
    "overlay_members": OverlayMember, "overlay_routes": OverlayRoute,
}


class TopologyRows:
    sites: ById
    networks: ById
    appliances: ById
    hosts: ById
    vips: ById
    interfaces: ById
    ports: ById
    links: ById
    host_links: ById
    interface_bridges: ById
    vpns: ById
    bonds: ById
    overlays: ById
    overlay_members: ById
    overlay_routes: ById

    def __init__(self, session: Session, ctx: RequestContext, *, whole: bool):
        self._session, self._whole = session, whole
        for name, model in _MODELS.items():
            setattr(self, name, ById(session, ctx, model, whole=whole))

    def listed(self, name: str) -> list[Any]:
        """One kind's rows, with a filter in the order they were recorded in:
        the graph's follows it, and they were not read in one go."""
        rows = getattr(self, name).values()
        return list(rows) if self._whole else sorted(rows, key=lambda r: (r.created_at, str(r.id)))

    def _in(self, column: Any, ids: Any) -> Any:
        return ids_in(self._session, column, ids)

    def around_site(self, site_id: UUID) -> None:
        self.sites.need([site_id])
        if site_id not in self.sites:
            raise api_error("site_not_found")
        self.networks.find(Network.site_id == site_id)
        self.appliances.find(NetworkAppliance.site_id == site_id)
        self.vips.find(self._in(Vip.network_id, self.networks))
        here = self.interfaces.find(or_(
            self._in(Interface.network_id, self.networks),
            # Its public addresses come in here (#610), or may.
            Interface.network_id.is_(None) & self._in(Interface.host_id, hosts_maybe_at(self._session, [site_id])),
        ))
        self.hosts.need(self.interfaces[i].host_id for i in here)
        self.vpns.find(or_(SiteVpn.site_a_id == site_id, SiteVpn.site_b_id == site_id))
        self.sites.need(i for v in self.vpns.values() for i in (v.site_a_id, v.site_b_id))
        # The overlays that touch it bring every member, with all its
        # interfaces, and every site they route to.
        self._overlays_of(OverlayRoute.site_id == site_id)
        members = self.overlay_members.values()
        self.appliances.need(x.appliance_id for x in members)
        self.hosts.need(x.host_id for x in members)
        self.interfaces.find(self._in(Interface.host_id, {x.host_id for x in members if x.host_id is not None}))
        self.networks.need(i.network_id for i in self.interfaces.values())
        come_in_at = public_address_sites(self._session, self.interfaces.values())
        self.sites.need([
            *(r.site_id for r in self.overlay_routes.values()), *(a.site_id for a in self.appliances.values()),
            *(n.site_id for n in self.networks.values()), *(i for at in come_in_at.values() for i in at),
        ])
        self._complete()

    def around_network(self, network_id: UUID) -> None:
        self.networks.need([network_id])
        if network_id not in self.networks:
            raise api_error("network_not_found")
        self.interfaces.find(Interface.network_id == network_id)
        self.vips.find(Vip.network_id == network_id)
        self.hosts.need(i.host_id for i in self.interfaces.values())
        self.appliances.find(or_(
            NetworkAppliance.management_network_id == network_id,
            NetworkAppliance.id.in_(select(ApplianceAddress.appliance_id).where(ApplianceAddress.network_id == network_id)),
        ))
        cabled = self.links.find(self._in(ApplianceLink.peer_interface_id, self.interfaces))
        self.ports.need(self.links[i].port_id for i in cabled)
        self.appliances.need(p.appliance_id for p in self.ports.values())
        for network in self.networks.values():
            self.sites.need([network.site_id])
            self.appliances.need([network.cloud_network_id, network.way_out_id])
        self._complete()

    def _overlays_of(self, *routes: Any) -> None:
        """The overlays with one of these routes, or a member that is a host or
        an appliance already here: each with all its members and routes."""
        found = [
            *(self.overlay_members[i] for i in self.overlay_members.find(or_(
                self._in(OverlayMember.host_id, self.hosts), self._in(OverlayMember.appliance_id, self.appliances),
            ))),
            *(self.overlay_routes[i] for i in self.overlay_routes.find(or_(*routes))),
        ]
        ids = {x.overlay_id for x in found}
        self.overlays.need(ids)
        self.overlay_members.find(self._in(OverlayMember.overlay_id, ids))
        self.overlay_routes.find(self._in(OverlayRoute.overlay_id, ids))

    def _complete(self) -> None:
        """What hangs off the sites, networks, hosts and appliances found."""
        self._overlays_of(self._in(OverlayRoute.site_id, self.sites), self._in(OverlayRoute.network_id, self.networks))
        self.overlay_members.need(r.router_member_id for r in self.overlay_routes.values())
        self.overlays.find(self._in(Overlay.network_id, self.networks))  # their networks don't vote
        in_graph = set(self.appliances)
        self.appliances.need(x.appliance_id for x in self.overlay_members.values())  # where those members stand
        self.ports.find(self._in(AppliancePort.appliance_id, in_graph))
        self.links.find(self._in(ApplianceLink.port_id, self.ports))
        self.host_links.find(self._in(HostLink.interface_a_id, self.interfaces))
        self.interface_bridges.find(self._in(InterfaceBridge.vm_interface_id, self.interfaces))
        self.bonds.need(x.bond_id for x in [*self.ports.values(), *self.interfaces.values()])


def load_rows(
    session: Session, ctx: RequestContext, site_id: Optional[UUID], network_id: Optional[UUID]
) -> TopologyRows:
    rows = TopologyRows(session, ctx, whole=site_id is None and network_id is None)
    if site_id is not None:
        rows.around_site(site_id)
    elif network_id is not None:
        rows.around_network(network_id)
    return rows

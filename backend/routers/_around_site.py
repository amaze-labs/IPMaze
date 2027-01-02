"""Who a site's drawings show (#754): what `around_site_id` narrows the two
overviews to. The Infrastructure page draws one site from these rows alone, so
a row missing here is a box or a cable missing there; one too many only costs,
as long as how many they are doesn't depend on the rest of the workspace.

Every step starts from rows the caller sees: an interface on a hidden network,
or a cable to a hidden host, brings nobody (#742)."""

from typing import Any, Iterable, Optional
from uuid import UUID

from sqlalchemy import or_
from sqlmodel import Session, select

from api_errors import api_error
from db_types import ids_in
from dependencies import RequestContext
from models import (
    ApplianceAddress, ApplianceLink, ApplianceParent, AppliancePort, Host, HostLink, HostParent, Interface, Network,
    NetworkAppliance, PublicAddress, Site, Uplink,
)
from routers._around import ById
from routers._host_site import hosts_maybe_at, load_host_sites
from routers._public_addresses import come_in_at, load_recorded
from routers._router_pair import load_router_pairs
from routers._scope import scope_list


class _Site:
    def __init__(self, session: Session, ctx: RequestContext, site_id: UUID):
        self.session, self.ctx, self.id = session, ctx, site_id
        sites = ById(session, ctx, Site, whole=False)
        sites.need([site_id])
        if site_id not in sites:
            raise api_error("site_not_found")
        self._addresses: Optional[list[PublicAddress]] = None
        self.networks = self.ids(Network.id, Network, Network.site_id == site_id)
        self.appliances = self.ids(NetworkAppliance.id, NetworkAppliance, NetworkAppliance.site_id == site_id)
        # A virtual router with no line goes out through the router of one of
        # its networks, at another site too: who routes that one is asked there.
        self.onward = self._networks_of(self.ids(
            NetworkAppliance.id, NetworkAppliance, NetworkAppliance.site_id == site_id,
            NetworkAppliance.kind == "router", NetworkAppliance.virtual.is_(True),
        )) - self.networks

    def ids(self, column: Any, model: type, *where: Any) -> set[UUID]:
        """One column of the scope's rows that answer a condition."""
        return set(self.session.exec(scope_list(select(column), model, self.ctx).where(*where)).all()) - {None}

    def among(self, column: Any, ids: Iterable[UUID]) -> Any:
        return ids_in(self.session, column, ids)

    def _networks_of(self, appliance_ids: set[UUID]) -> set[UUID]:
        if not appliance_ids:
            return set()
        on = self.ids(
            NetworkAppliance.management_network_id, NetworkAppliance, self.among(NetworkAppliance.id, appliance_ids),
        ) | set(self.session.exec(
            select(ApplianceAddress.network_id).where(self.among(ApplianceAddress.appliance_id, appliance_ids))
        ).all())
        return self.ids(Network.id, Network, self.among(Network.id, on))

    def _with_address(self, column: Any) -> set[UUID]:
        """Who has a public address that comes in at the site, by the column
        that says it: one inside a network of the site is listed there, its
        owner being on none of them (#610)."""
        if self._addresses is None:
            found = load_recorded(self.session, self.ctx, come_in_at(self.session, [self.id]))
            self._addresses = [r.row for r in found if r.site_id == self.id]
        return {getattr(row, column.key) for row in self._addresses} - {None}

    def appliances_around(self) -> set[UUID]:
        nets = self.networks | self.onward
        ports = self.ids(AppliancePort.id, AppliancePort, self.among(AppliancePort.appliance_id, self.appliances))
        ends = self.session.exec(
            scope_list(select(ApplianceLink.port_id, ApplianceLink.peer_port_id), ApplianceLink, self.ctx)
            .where(or_(self.among(ApplianceLink.port_id, ports), self.among(ApplianceLink.peer_port_id, ports)))
        ).all()
        far = {p for pair in ends for p in pair} - ports - {None}
        onward_sites = self.ids(Network.site_id, Network, self.among(Network.id, self.onward))
        return self.appliances.union(
            self.ids(AppliancePort.appliance_id, AppliancePort, self.among(AppliancePort.id, far)),
            # Over the air, both ways (#580).
            self.ids(NetworkAppliance.wireless_uplink_id, NetworkAppliance, NetworkAppliance.site_id == self.id),
            self.ids(NetworkAppliance.id, NetworkAppliance, or_(
                self.among(NetworkAppliance.wireless_uplink_id, self.appliances),
                self.among(NetworkAppliance.management_network_id, nets),
                # A site's only router routes what nobody is recorded for.
                self.among(NetworkAppliance.site_id, onward_sites) & NetworkAppliance.kind.in_(("router", "vnet")),
            )),
            self.session.exec(
                select(ApplianceAddress.appliance_id).where(self.among(ApplianceAddress.network_id, nets))
            ).all(),
            self._with_address(PublicAddress.appliance_id),
            self.ids(AppliancePort.appliance_id, AppliancePort, self.among(
                AppliancePort.id, self._with_address(PublicAddress.port_id),
            )),
            # The line of one router of a pair is the line of them all.
            (x.id for pair in load_router_pairs(self.session, self.ctx, self.appliances).values() for x in pair),
        )

    def _sites_of(self, host_ids: set[UUID]) -> dict:
        return load_host_sites(self.session, host_ids) if host_ids else {}

    def _hosts_with(self, *where: Any) -> set[UUID]:
        """The hosts of the interfaces that answer a condition."""
        return self.ids(Interface.host_id, Interface, *where)

    def _cabled_to(self, host_ids: set[UUID], *where: Any) -> set[UUID]:
        """The hosts at the other end of these hosts' cables."""
        own = self.ids(Interface.id, Interface, self.among(Interface.host_id, host_ids), *where)
        ends = self.session.exec(
            scope_list(select(HostLink.interface_a_id, HostLink.interface_b_id), HostLink, self.ctx)
            .where(or_(self.among(HostLink.interface_a_id, own), self.among(HostLink.interface_b_id, own)))
        ).all() if own else ()
        far = {i for pair in ends for i in pair} - own - {None}
        return self._hosts_with(self.among(Interface.id, far), *where) if far else set()

    def _placed(self, column: Any, by: Any, ids: set[UUID]) -> set[UUID]:
        """The seen ones only: what runs on a hidden node doesn't tell it."""
        rows = self.session.exec(select(column).where(self.among(by, ids))).all()
        return self.ids(Host.id, Host, self.among(Host.id, set(rows)))

    def hosts_around(self) -> set[UUID]:
        maybe = hosts_maybe_at(self.session, [self.id])
        ports = select(AppliancePort.id).where(self.among(AppliancePort.appliance_id, self.appliances))
        cabled = self.ids(ApplianceLink.peer_interface_id, ApplianceLink, ApplianceLink.port_id.in_(ports))
        lines = select(Uplink.interface_id).where(Uplink.interface_id.is_not(None))
        found = {h for h, site_id in self._sites_of(maybe).items() if site_id == self.id} | self._hosts_with(or_(
            self.among(Interface.network_id, self.networks),
            self.among(Interface.id, cabled),
            self.among(Interface.network_id, self.onward) & Interface.id.in_(lines),
        ))

        # A cable between two hosts that are at no site, on networks that are
        # at none, is drawn where a cable leads to it from: followed on, a few
        # queries for each hop. Wide on purpose: a host of this site that is
        # cabled at another one too brings what hangs there, which is drawn
        # only there. Where a cable is depends on both its ends and, with no
        # network, on both hosts' sites; a row too many costs, one missing
        # loses a cable.
        placed = select(Network.id).where(Network.site_id.is_not(None))
        nowhere = or_(Interface.network_id.is_(None), Interface.network_id.not_in(placed))
        reached = self._cabled_to(found) - found
        while reached:
            found |= reached
            sites = self._sites_of(reached)
            reached = self._cabled_to({h for h in reached if sites.get(h) is None}, nowhere) - found

        found |= self._hosts_with(self.among(Interface.id, self._with_address(PublicAddress.interface_id)))

        # A machine is drawn on its node, and a node shows the lines of the
        # ones that run on it.
        found |= self._placed(ApplianceParent.host_id, ApplianceParent.appliance_id, self.appliances_around())
        found |= self._placed(HostParent.parent_host_id, HostParent.vm_host_id, found)
        guests = self._placed(HostParent.vm_host_id, HostParent.parent_host_id, found)
        found |= self._hosts_with(self.among(Interface.host_id, guests), Interface.id.in_(lines))
        return found | self._placed(HostParent.parent_host_id, HostParent.vm_host_id, found)


def hosts_around_site(session: Session, ctx: RequestContext, site_id: UUID) -> set[UUID]:
    """The site's hosts, who is on one of its networks or has a public address
    that comes in there, the ones cabled to its appliances or to its hosts, the
    nodes they all run on, and the guests of these that have an Internet line
    of their own."""
    return _Site(session, ctx, site_id).hosts_around()


def appliances_around_site(session: Session, ctx: RequestContext, site_id: UUID) -> set[UUID]:
    """The site's appliances, who has an address on one of its networks or a
    public one that comes in there, the far ends of their cables and wireless
    uplinks, the other routers of their pairs, and who routes the networks its
    virtual routers are on elsewhere."""
    return _Site(session, ctx, site_id).appliances_around()

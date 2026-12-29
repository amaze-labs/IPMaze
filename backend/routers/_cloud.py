"""The rules of what a provider runs at a cloud site (#717), once: which
virtual network a subnet is in, what it goes out through, and what a save or
an import may leave. Shared by the appliances, the networks, the sites, the
overviews and the importer.

A subnet belongs to the virtual network whose range contains it: derived here,
never stored, and one at most because the ranges of a site never overlap. The
check looks at a whole site as a write would leave it, so it is the same
whichever side the write came from; a writer holds the site
(`hold_site`) before it reads.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Hashable, Iterable, Mapping, Optional
from uuid import UUID

from pydantic import BaseModel
from sqlmodel import Session, or_, select

from api_errors import api_error
from db_lock import lock_row
from models import (
    CLOUD_APPLIANCE_KINDS,
    WAY_OUT_KINDS,
    Network,
    NetworkAppliance,
    Site,
    is_cloud_kind,
)
from routers._public_addresses import Subnets, address_sort_key
from routers._scope import scoped_get


@dataclass(frozen=True)
class Component:
    """An appliance as these rules see it: a row, or a document's (`id` and
    the references are then its refs)."""
    id: Hashable
    kind: str
    name: str
    site: Hashable
    ranges: tuple[str, ...] = ()
    cloud_network: Optional[Hashable] = None


@dataclass(frozen=True)
class Subnet:
    subnet: str
    way_out: Optional[Hashable]
    no_way_out: bool


def component(a: NetworkAppliance) -> Component:
    return Component(a.id, a.kind, a.name, a.site_id, tuple(a.ranges or ()), a.cloud_network_id)


class CloudNetworks:
    """The virtual network of each subnet, per site."""

    def __init__(self, appliances: Iterable[Any]):
        self._by_site: dict[Any, Subnets] = defaultdict(Subnets)
        for a in appliances:
            site = a.site if isinstance(a, Component) else a.site_id
            for value in (a.ranges or ()) if a.kind == "vnet" else ():
                self._by_site[site].add(address_sort_key(value), a)

    def of(self, site_id: Any, subnet: str) -> Optional[Any]:
        ranges = self._by_site.get(site_id)
        return next(ranges.around(address_sort_key(subnet), itself=True), None) if ranges else None


class CloudRef(BaseModel):
    id: UUID
    name: str


class WayOut(BaseModel):
    """The Internet gateway, the NAT gateway or the router (`kind`) a subnet
    goes out through."""
    id: UUID
    name: str
    kind: str


class CloudSubnet(BaseModel):
    """A subnet of a cloud site: the virtual network whose range contains it
    (derived; null = none does) and what it goes out through. `way_out` null
    with `no_way_out` false = not recorded."""
    id: UUID
    subnet: str
    vlan: Optional[int]
    description: Optional[str]
    cloud_network: Optional[CloudRef]
    way_out: Optional[WayOut]
    no_way_out: bool


def cloud_subnets(networks: Iterable[Network], appliances: Mapping[UUID, NetworkAppliance]) -> dict[UUID, CloudSubnet]:
    """The scope's networks as a cloud site shows them, in address order."""
    virtual_networks = CloudNetworks(appliances.values())
    out = {}
    for n in sorted((n for n in networks if n.site_id is not None), key=lambda n: (address_sort_key(n.subnet), str(n.id))):
        of, way_out = virtual_networks.of(n.site_id, n.subnet), appliances.get(n.way_out_id)
        out[n.id] = CloudSubnet(
            id=n.id, subnet=n.subnet, vlan=n.vlan, description=n.description,
            cloud_network=CloudRef(id=of.id, name=of.name) if of else None,
            way_out=WayOut(id=way_out.id, name=way_out.name, kind=way_out.kind) if way_out else None,
            no_way_out=n.no_way_out,
        )
    return out


# ---------------------------------------------------------------------
#  Checking
# ---------------------------------------------------------------------

def _refuse_overlaps(virtual_networks: Iterable[Component], subject: Optional[Hashable]) -> None:
    """Two CIDRs are apart or one holds the other, so in address order one
    that overlaps is inside the last widest."""
    ranges = sorted(
        ((address_sort_key(value), value, v) for v in virtual_networks for value in v.ranges),
        key=lambda r: (r[0], str(r[2].id)),
    )
    outer = None
    for key, value, v in ranges:
        if outer is not None:
            (_, start, length, _), outer_value, outer_v = outer
            if key[1] >> (32 - length) == start >> (32 - length):
                mine, other = (outer, (key, value, v)) if outer_v.id == subject else ((key, value, v), outer)
                raise api_error("cloud_ranges_overlap", range=mine[1], other=other[1], name=other[2].name)
        outer = (key, value, v)


def check_site(
    site: Hashable, site_name: str, cloud: bool, appliances: Mapping[Hashable, Component], subnets: Iterable[Subnet],
    *, subject: Optional[Hashable] = None,
) -> None:
    """What a site would hold. `appliances`: its own, and whatever the others
    name, wherever that is. `subnets`: its own, the ones with a way out or
    with none at least. `subject`: the appliance being saved, for a message
    that names the other one."""
    subnets = [s for s in subnets if s.way_out is not None or s.no_way_out]
    here = [a for a in appliances.values() if a.site == site]
    components = [a for a in here if is_cloud_kind(a.kind)]
    if not cloud:
        if components or subnets:
            raise api_error("cloud_site_required", site=site_name)
        return
    _refuse_overlaps((a for a in components if a.kind == "vnet"), subject)
    for a in components:
        if a.cloud_network is not None:
            of = appliances[a.cloud_network]
            if of.kind != "vnet" or of.site != site:
                raise api_error("cloud_network_invalid", name=of.name)
    networks = CloudNetworks(here)
    for s in subnets:
        if s.way_out is None:
            continue
        out = appliances[s.way_out]
        if out.kind not in WAY_OUT_KINDS or out.site != site:
            raise api_error("way_out_invalid", subnet=s.subnet, name=out.name)
        network = networks.of(site, s.subnet)
        if network is not None and out.cloud_network is not None and out.cloud_network != network.id:
            raise api_error(
                "way_out_other_network", subnet=s.subnet, network=network.name, name=out.name,
                other=appliances[out.cloud_network].name,
            )


def _ways_out(session: Session, *where: Any) -> list[Network]:
    return list(session.exec(select(Network).where(*where).order_by(Network.subnet, Network.id)).all())


def check_stored_site(session: Session, site: Site, *, subject: Optional[UUID] = None) -> None:
    """`check_site` on the rows of a site this request holds, after the flush
    of what it writes: an error leaves nothing, the request never commits."""
    session.flush()
    networks = _ways_out(
        session, Network.site_id == site.id, or_(Network.way_out_id.is_not(None), Network.no_way_out.is_(True))
    )
    rows = {a.id: a for a in session.exec(select(NetworkAppliance).where(
        NetworkAppliance.site_id == site.id, NetworkAppliance.kind.in_(CLOUD_APPLIANCE_KINDS | WAY_OUT_KINDS),
    )).all()}
    named = {n.way_out_id for n in networks} | {a.cloud_network_id for a in rows.values()}
    elsewhere = named - rows.keys() - {None}
    if elsewhere:
        rows |= {a.id: a for a in session.exec(
            select(NetworkAppliance).where(NetworkAppliance.id.in_(elsewhere))
        ).all()}
    # The virtual network of a way out that is at another site is never asked
    # for: that way out is refused first.
    check_site(
        site.id, site.name, site.cloud, {k: component(a) for k, a in rows.items()},
        [Subnet(n.subnet, n.way_out_id, n.no_way_out) for n in networks], subject=subject,
    )


def refuse_left_behind(session: Session, appliance: NetworkAppliance) -> None:
    """It changed site: a component or a subnet of the old one that still
    names it would be left with a virtual network, or a way out, elsewhere."""
    session.flush()
    user = session.exec(select(NetworkAppliance.name).where(
        NetworkAppliance.cloud_network_id == appliance.id, NetworkAppliance.site_id != appliance.site_id,
    ).order_by(NetworkAppliance.name)).first()
    if user is None:
        user = next((n.subnet for n in _ways_out(
            session, Network.way_out_id == appliance.id, Network.site_id != appliance.site_id,
        )), None)
    if user is not None:
        raise api_error("cloud_component_in_use", name=appliance.name, user=user)


def refuse_cloud_in_use(session: Session, site: Site) -> None:
    """The site, held, stops being a cloud one: not while something there is
    only a cloud site's."""
    component_id = session.exec(select(NetworkAppliance.id).where(
        NetworkAppliance.site_id == site.id, NetworkAppliance.kind.in_(CLOUD_APPLIANCE_KINDS),
    )).first()
    if component_id is not None or _ways_out(
        session, Network.site_id == site.id, or_(Network.way_out_id.is_not(None), Network.no_way_out.is_(True)),
    ):
        raise api_error("site_cloud_in_use", name=site.name)


def refuse_cloud_ports(appliance: NetworkAppliance) -> None:
    """409: a cloud component has no port, so no cable and no bond either."""
    if is_cloud_kind(appliance.kind):
        raise api_error("appliance_cloud_port", name=appliance.name)


# ---------------------------------------------------------------------
#  Writing
# ---------------------------------------------------------------------

def way_out_network_ids(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """The subnets that go out through each, by subnet: one query."""
    ids, out = list(appliance_ids), defaultdict(list)
    if ids:
        for n in _ways_out(session, Network.way_out_id.in_(ids)):
            out[n.way_out_id].append(n)
    return {
        key: [n.id for n in sorted(rows, key=lambda n: (address_sort_key(n.subnet), str(n.id)))]
        for key, rows in out.items()
    }


def set_way_out_networks(session: Session, ctx: Any, appliance: NetworkAppliance, network_ids: Iterable[UUID]) -> None:
    """The way out of these subnets, from the gateway's side: one that goes
    out through something else moves here, as `way_out_id` on the network
    would; one left out goes back to "not recorded". One recorded with no way
    out is refused like there: the caller says so on the network. The networks
    are held."""
    wanted = set(network_ids)
    for network_id in sorted(wanted):
        network = scoped_get(session, Network, network_id, ctx, "network_not_found")
        if network.no_way_out:
            raise api_error("way_out_both")
        if network.site_id != appliance.site_id:
            raise api_error("way_out_invalid", subnet=network.subnet, name=appliance.name)
        network.way_out_id = appliance.id
        session.add(network)
    for network in _ways_out(session, Network.way_out_id == appliance.id):
        if network.id not in wanted:
            network.way_out_id = None
            session.add(network)


def hold_sites(session: Session, site_ids: Iterable[Optional[UUID]]) -> None:
    """The sites whose components or ways out a save changes, before their
    networks: by id, the one order."""
    for site_id in sorted({s for s in site_ids if s is not None}):
        lock_row(session, Site, site_id, key_share=True)

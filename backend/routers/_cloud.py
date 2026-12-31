"""The rules of what a provider runs at a cloud site (#717), once: which
virtual network a subnet is in, what it goes out through, and what a save or
an import may leave. Shared by the appliances, the networks, the sites, the
overviews and the importer.

A subnet belongs to the virtual network it names (`Network.cloud_network_id`),
never to the one its address falls in: private ranges repeat, so two virtual
networks of one site may have the same. The ranges, when recorded, only say
which subnets fit. The check looks at a whole site as a write would leave it,
so it is the same whichever side the write came from; a writer holds the site
(`hold_site`) before it reads.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from ipaddress import ip_network
from typing import Any, Hashable, Iterable, Mapping, Optional
from uuid import UUID

from pydantic import BaseModel
from sqlmodel import Session, or_, select

from api_errors import api_error
from db_lock import lock_row
from db_types import ids_in
from models import (
    CLOUD_APPLIANCE_KINDS,
    WAY_OUT_KINDS,
    Network,
    NetworkAppliance,
    Site,
    is_cloud_kind,
)
from routers._public_addresses import address_sort_key
from routers._scope import scoped_get
from routers._subnet_place import refuse_subnet_twice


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
    cloud_network: Optional[Hashable] = None


def component(a: NetworkAppliance) -> Component:
    return Component(a.id, a.kind, a.name, a.site_id, tuple(a.ranges or ()), a.cloud_network_id)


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
    """A subnet of a cloud site: the virtual network it belongs to (null = not
    recorded) and what it goes out through. `way_out` null with `no_way_out`
    false = not recorded."""
    id: UUID
    subnet: str
    vlan: Optional[int]
    description: Optional[str]
    cloud_network: Optional[CloudRef]
    way_out: Optional[WayOut]
    no_way_out: bool


def cloud_subnets(networks: Iterable[Network], appliances: Mapping[UUID, NetworkAppliance]) -> dict[UUID, CloudSubnet]:
    """The scope's networks as a cloud site shows them, in address order."""
    out = {}
    for n in sorted((n for n in networks if n.site_id is not None), key=lambda n: (address_sort_key(n.subnet), str(n.id))):
        of, way_out = appliances.get(n.cloud_network_id), appliances.get(n.way_out_id)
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

def _fits(subnet: str, ranges: Iterable[str]) -> bool:
    inner = ip_network(subnet)
    return any(inner.subnet_of(ip_network(value)) for value in ranges)


def check_site(
    site: Hashable, site_name: str, cloud: bool, appliances: Mapping[Hashable, Component], subnets: Iterable[Subnet],
) -> None:
    """What a site would hold. `appliances`: its own, and whatever the others
    name, wherever that is. `subnets`: its own, the ones with a virtual
    network, a way out or none at least."""
    subnets = [s for s in subnets if s.cloud_network is not None or s.way_out is not None or s.no_way_out]
    components = [a for a in appliances.values() if a.site == site and is_cloud_kind(a.kind)]
    if not cloud:
        if components or subnets:
            raise api_error("cloud_site_required", site=site_name)
        return
    for x in (*components, *subnets):
        if x.cloud_network is not None:
            of = appliances[x.cloud_network]
            if of.kind != "vnet" or of.site != site:
                raise api_error("cloud_network_invalid", name=of.name)
    for s in subnets:
        network = appliances[s.cloud_network] if s.cloud_network is not None else None
        if network is not None and network.ranges and not _fits(s.subnet, network.ranges):
            raise api_error("cloud_subnet_outside", subnet=s.subnet, name=network.name)
        if s.way_out is None:
            continue
        out = appliances[s.way_out]
        if out.kind not in WAY_OUT_KINDS or out.site != site:
            raise api_error("way_out_invalid", subnet=s.subnet, name=out.name)
        if network is not None and out.cloud_network is not None and out.cloud_network != network.id:
            raise api_error(
                "way_out_other_network", subnet=s.subnet, network=network.name, name=out.name,
                other=appliances[out.cloud_network].name,
            )


# What only a cloud site's subnet has, as a condition.
_CLOUD_SUBNET = or_(
    Network.cloud_network_id.is_not(None), Network.way_out_id.is_not(None), Network.no_way_out.is_(True)
)


def _networks(session: Session, *where: Any) -> list[Network]:
    return list(session.exec(select(Network).where(*where).order_by(Network.subnet, Network.id)).all())


def check_stored_site(session: Session, site: Site) -> None:
    """`check_site` on the rows of a site this request holds, after the flush
    of what it writes: an error leaves nothing, the request never commits."""
    session.flush()
    networks = _networks(session, Network.site_id == site.id, _CLOUD_SUBNET)
    rows = {a.id: a for a in session.exec(select(NetworkAppliance).where(
        NetworkAppliance.site_id == site.id, NetworkAppliance.kind.in_(CLOUD_APPLIANCE_KINDS | WAY_OUT_KINDS),
    )).all()}
    named = {x for n in networks for x in (n.way_out_id, n.cloud_network_id)}
    named |= {a.cloud_network_id for a in rows.values()}
    elsewhere = named - rows.keys() - {None}
    if elsewhere:
        rows |= {a.id: a for a in session.exec(
            select(NetworkAppliance).where(NetworkAppliance.id.in_(elsewhere))
        ).all()}
    # The virtual network of a way out that is at another site is never asked
    # for: that way out is refused first.
    check_site(
        site.id, site.name, site.cloud, {k: component(a) for k, a in rows.items()},
        [Subnet(n.subnet, n.way_out_id, n.no_way_out, n.cloud_network_id) for n in networks],
    )


def refuse_left_behind(session: Session, appliance: NetworkAppliance) -> None:
    """It changed site: a component or a subnet of the old one that still
    names it would be left with a virtual network, or a way out, elsewhere."""
    session.flush()
    user = session.exec(select(NetworkAppliance.name).where(
        NetworkAppliance.cloud_network_id == appliance.id, NetworkAppliance.site_id != appliance.site_id,
    ).order_by(NetworkAppliance.name)).first()
    if user is None:
        user = next((n.subnet for n in _networks(
            session, or_(Network.way_out_id == appliance.id, Network.cloud_network_id == appliance.id),
            Network.site_id != appliance.site_id,
        )), None)
    if user is not None:
        raise api_error("cloud_component_in_use", name=appliance.name, user=user)


def refuse_cloud_in_use(session: Session, site: Site) -> None:
    """The site, held, stops being a cloud one: not while something there is
    only a cloud site's."""
    component_id = session.exec(select(NetworkAppliance.id).where(
        NetworkAppliance.site_id == site.id, NetworkAppliance.kind.in_(CLOUD_APPLIANCE_KINDS),
    )).first()
    if component_id is not None or _networks(session, Network.site_id == site.id, _CLOUD_SUBNET):
        raise api_error("site_cloud_in_use", name=site.name)


def refuse_cloud_ports(appliance: NetworkAppliance) -> None:
    """409: a cloud component has no port, so no cable and no bond either."""
    if is_cloud_kind(appliance.kind):
        raise api_error("appliance_cloud_port", name=appliance.name)


# ---------------------------------------------------------------------
#  Writing
# ---------------------------------------------------------------------

def _network_ids(session: Session, column: Any, appliance_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """The subnets whose `column` names each, in address order: one query."""
    ids, out = list(appliance_ids), defaultdict(list)
    if ids:
        for n in _networks(session, ids_in(session, column, ids)):
            out[getattr(n, column.key)].append(n)
    return {
        key: [n.id for n in sorted(rows, key=lambda n: (address_sort_key(n.subnet), str(n.id)))]
        for key, rows in out.items()
    }


def way_out_network_ids(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """The subnets that go out through each."""
    return _network_ids(session, Network.way_out_id, appliance_ids)


def cloud_subnet_ids(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, list[UUID]]:
    """The subnets of each virtual network."""
    return _network_ids(session, Network.cloud_network_id, appliance_ids)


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
    for network in _networks(session, Network.way_out_id == appliance.id):
        if network.id not in wanted:
            network.way_out_id = None
            session.add(network)


def set_cloud_subnets(session: Session, ctx: Any, appliance: NetworkAppliance, network_ids: Iterable[UUID]) -> None:
    """The subnets of a virtual network, from its side: one of another moves
    here, as `cloud_network_id` on the network would; one left out is in none.
    The networks are held."""
    wanted = set(network_ids)
    moved: list[Network] = []
    for network_id in sorted(wanted):
        network = scoped_get(session, Network, network_id, ctx, "network_not_found")
        if network.site_id != appliance.site_id:
            raise api_error("cloud_network_invalid", name=appliance.name)
        if network.cloud_network_id != appliance.id:
            network.cloud_network_id = appliance.id
            session.add(network)
            moved.append(network)
    for network in _networks(session, Network.cloud_network_id == appliance.id):
        if network.id not in wanted:
            network.cloud_network_id = None
            session.add(network)
            moved.append(network)
    refuse_subnet_twice(session, moved)


def hold_sites(session: Session, site_ids: Iterable[Optional[UUID]]) -> None:
    """The sites whose components or ways out a save changes, before their
    networks: by id, the one order."""
    for site_id in sorted({s for s in site_ids if s is not None}):
        lock_row(session, Site, site_id, key_share=True)

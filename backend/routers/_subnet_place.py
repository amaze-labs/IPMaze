"""A subnet is unique in its place, not in the whole scope (#724).

The place of a site network is the virtual network it names, else its site:
the subnets of a site that name none share one place, at a cloud site too. A
mesh's range has no place and is never judged.

Code and not a unique index: a workspace may hold duplicates older than the
rule, and an index would stop its upgrade.
"""

from __future__ import annotations

from typing import Iterable

from sqlmodel import Session, select

from api_errors import api_error
from models import NETWORK_KIND_SITE, Network, NetworkAppliance, Site


def refuse_subnet_twice(session: Session, networks: Iterable[Network]) -> None:
    """409 when one of `networks`, which this save puts in a place, finds its
    subnet there. Judged on what the save leaves: call it once everything is
    set, with the site held (`hold_sites`) since before the rows were read."""
    session.flush()
    for network in networks:
        twin = session.exec(
            select(Network.id).where(
                Network.subnet == network.subnet,
                Network.kind == NETWORK_KIND_SITE,
                Network.site_id == network.site_id,
                Network.cloud_network_id == network.cloud_network_id,
                Network.id != network.id,
            )
        ).first()
        if twin is not None:
            in_vnet = network.cloud_network_id is not None
            place = session.get(NetworkAppliance, network.cloud_network_id) if in_vnet else session.get(Site, network.site_id)
            raise api_error("subnet_exists", subnet=network.subnet, place=place.name)

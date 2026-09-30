"""A host's Site, derived — never stored (like the guest list of a cluster).

One rule for every caller (topology, host overview): an interface votes with
its network's site when the network is known and is not an overlay's own
range network (an overlay network lives at one arbitrary Site for schema
reasons; letting it vote makes every overlay member ambiguous). Exactly one
distinct site wins; zero or several means "no site".
"""

from collections import defaultdict
from typing import Iterable, Mapping
from uuid import UUID


def derive_host_sites(interfaces: Iterable, networks_by_id: Mapping, overlay_network_ids: set) -> dict[UUID, UUID | None]:
    votes: dict[UUID, set] = defaultdict(set)
    for iface in interfaces:
        nid = iface.network_id
        if nid is None or nid in overlay_network_ids:
            continue
        net = networks_by_id.get(nid)
        if net is None:
            continue
        votes[iface.host_id].add(net.site_id)
    return {hid: (next(iter(s)) if len(s) == 1 else None) for hid, s in votes.items()}

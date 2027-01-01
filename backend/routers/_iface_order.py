"""The order of a host's interfaces (#199): the one the user saved, then
the old rule for everything never placed — IP (as an integer, IP-less
last), then name. Shared by every reader that lists a host's interfaces,
so the host page, the Hosts list and the editor never disagree."""

from collections.abc import Container, Iterable
from ipaddress import ip_address
from typing import Optional
from uuid import UUID

from models import Interface


def interface_sort_key(i: Interface):
    """`position` ASC NULLS LAST, then integer IP (IP-less last), then name."""
    return (
        i.position is None,
        i.position if i.position is not None else 0,
        i.ip is None,
        int(ip_address(i.ip)) if i.ip else 0,
        i.name or "",
    )


def first_own_address(
    interfaces: Iterable[Interface], networks: Container[UUID], overlay_nets: set[UUID],
) -> Optional[str]:
    """The address a host is reached by: its first static or DHCP-reserved
    (#607) one, in its own order, outside the meshes (`overlay_nets`, from
    `site_excluded_network_ids`) and on a network the caller sees (`networks`).
    The rule MazeDNS publishes by, so a name resolves to the address SSH gets."""
    for i in sorted(interfaces, key=interface_sort_key):
        if i.network_id is not None and (i.network_id not in networks or i.network_id in overlay_nets):
            continue
        if i.addressing in ("static", "reserved") and i.ip:
            return i.ip
    return None

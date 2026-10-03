"""The order of a host's interfaces (#199): the one the user saved, then
the old rule for everything never placed — IP (as an integer, IP-less
last), then name. Shared by every reader that lists a host's interfaces,
so the host page, the Hosts list and the editor never disagree."""

from ipaddress import ip_address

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

"""Shared IP-vs-Network validation helpers used by hosts/interfaces/vips.

Both routers used to carry an identical `_validate_ip_in_network` that
only checked CIDR containment. The check is now consolidated here and
extended with a gateway rejection: a Network's `gateway` IP is already
in use by the router itself and must not be reassigned to a host
interface or a VIP, regardless of whether the IP falls inside the
subnet (it always does).

The helper raises FastAPI `HTTPException(422)` for both classes of
failure, matching the previous behaviour of `_validate_ip_in_network`
in `vips.py` / `interfaces.py` — caller-visible status codes do not
change with the consolidation.
"""

from fastapi import HTTPException, status

from models import Network, assert_ip_in_subnet


def validate_ip_in_network(ip: str, network: Network) -> None:
    """Reject the IP if it does not belong on this Network.

    Two checks, in order:
      1. CIDR containment — the IP must fall inside `network.subnet`.
         Delegates to `assert_ip_in_subnet` (models.py) so the IP /
         CIDR parsing rules stay in one place.
      2. Gateway equality — the IP must NOT equal `network.gateway`.
         The gateway is already in use by the router; assigning it
         to a host interface or a VIP would create an obvious
         layer-3 collision that the UI can't visualise after the
         fact.

    Both classes of failure surface as a 422 with a human-readable
    `detail`. The frontend's `formatApiError` helpers render the
    `detail` verbatim, so the message has to be self-contained.
    """
    try:
        assert_ip_in_subnet(ip, network.subnet)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    if network.gateway and ip == network.gateway:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"IP {ip} is the gateway of network {network.subnet} "
                "and cannot be reassigned to a host or VIP"
            ),
        )

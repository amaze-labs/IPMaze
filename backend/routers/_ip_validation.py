"""Shared IP-vs-Network validation helpers used by hosts/interfaces/vips.

Both routers used to carry an identical `_validate_ip_in_network` that
only checked CIDR containment. The check is now consolidated here and
extended with three rejections for IPs that are never legitimately
assignable to a host interface or a VIP, regardless of whether they
technically fall inside the subnet:

  - The `gateway` of the network (already in use by the router).
  - The network address (the subnet identifier itself).
  - The broadcast address (the last address of the subnet).

The helper raises FastAPI `HTTPException(422)` for every class of
failure, matching the previous behaviour of `_validate_ip_in_network`
in `vips.py` / `interfaces.py` — caller-visible status codes do not
change with the consolidation.
"""

from ipaddress import ip_address, ip_network

from fastapi import HTTPException

from models import Network, assert_ip_in_subnet


def _reserved_endpoints(subnet: str) -> tuple[str, str] | None:
    """Return `(network_addr, broadcast_addr)` for `subnet`, both as
    canonical strings, OR `None` when the subnet has no reserved
    endpoints to enforce.

    Exemptions:
      - IPv4 `/31` (RFC 3021 — two-host point-to-point links) and
        `/32` (single-host route): both addresses are usable, so we
        do NOT reject the network or broadcast address.
      - IPv6 `/127` (point-to-point) and `/128` (single host):
        likewise. IPv6 has no broadcast in the classical sense — the
        last address is the subnet-router anycast / reserved range
        — so blocking it on a `/127` is still a net win for hosts,
        but on a `/128` there is only one address to begin with.

    Returning `None` short-circuits both checks in `validate_ip_in_network`.
    """
    net = ip_network(subnet, strict=False)
    if net.version == 4 and net.prefixlen >= 31:
        return None
    if net.version == 6 and net.prefixlen >= 127:
        return None
    return str(net.network_address), str(net.broadcast_address)


def validate_ip_in_network(ip: str, network: Network) -> None:
    """Reject the IP if it does not belong on this Network.

    Four checks, in order:
      1. CIDR containment — the IP must fall inside `network.subnet`.
         Delegates to `assert_ip_in_subnet` (models.py) so the IP /
         CIDR parsing rules stay in one place.
      2. Gateway equality — the IP must NOT equal `network.gateway`.
         The gateway is already in use by the router; assigning it
         to a host interface or a VIP would create an obvious
         layer-3 collision that the UI can't visualise after the
         fact.
      3. Network-address equality — the IP must NOT be the subnet
         identifier (e.g. `10.0.0.0` on `10.0.0.0/24`). This address
         is reserved by definition.
      4. Broadcast-address equality — the IP must NOT be the last
         address of the subnet (e.g. `10.0.0.255` on `10.0.0.0/24`).
         For IPv6 this is the subnet-router anycast / reserved
         range; same treatment.

    Checks 3 and 4 are skipped on RFC-3021-style `/31` and on `/32`
    (and `/127`, `/128` for IPv6) where both endpoints are
    legitimately usable host addresses. See `_reserved_endpoints`.

    Every failure surfaces as a 422 with a human-readable `detail`.
    The frontend's `formatApiError` helpers render the `detail`
    verbatim, so the message has to be self-contained.
    """
    try:
        assert_ip_in_subnet(ip, network.subnet)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc

    if network.gateway and ip == network.gateway:
        raise HTTPException(
            status_code=422,
            detail=(
                f"IP {ip} is the gateway of network {network.subnet} "
                "and cannot be reassigned to a host or VIP"
            ),
        )

    endpoints = _reserved_endpoints(network.subnet)
    if endpoints is None:
        # /31, /32, /127, /128 — no reserved endpoints to enforce.
        return

    # Normalise the candidate IP to its canonical string form before
    # comparing. `ipaddress` guarantees the same canonical form on
    # both sides ("10.0.0.0", not "10.000.0.000"; "2001:db8::" not
    # "2001:0db8:0:0:0:0:0:0"), so a literal `==` is enough — no
    # `hmac.compare_digest` needed here, these aren't secrets.
    try:
        canonical = str(ip_address(ip))
    except ValueError as exc:
        # Should not happen: `assert_ip_in_subnet` above already
        # parsed `ip` successfully. Surface as 422 anyway so the
        # caller never sees a 500 from this path.
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc

    network_addr, broadcast_addr = endpoints
    if canonical == network_addr:
        raise HTTPException(
            status_code=422,
            detail=(
                f"IP {ip} is the network address of {network.subnet} "
                "and cannot be reassigned to a host or VIP"
            ),
        )
    if canonical == broadcast_addr:
        raise HTTPException(
            status_code=422,
            detail=(
                f"IP {ip} is the broadcast address of {network.subnet} "
                "and cannot be reassigned to a host or VIP"
            ),
        )


def validate_interface_placement(
    session,
    ctx,
    network_id,
    ip: str | None,
    *,
    exclude_interface_id=None,
    addressing: str = "static",
) -> None:
    """Everything an interface-shaped row (a host interface, or a bond's
    device interface) must satisfy before it lands on `(network_id, ip)`.
    Shared by the interfaces and bonds routers so the rules never drift:

      - `dhcp` ⇒ a network and no IP (422 otherwise): the address exists but
        a server on that network owns it, so there is nothing for us to
        record or de-duplicate — and nothing to pin, since the lease moves;
      - `none` ⇒ no IP (422 otherwise): this NIC has no address at all;
      - no network ⇒ no IP (422): there is nothing to validate or
        de-duplicate against;
      - the network must exist in the caller's scope (404 otherwise);
      - with an IP: subnet / gateway / reserved-address checks (422, see
        `validate_ip_in_network`) and cross-table uniqueness against
        interfaces, VIPs and appliance management IPs (409). Pass
        `exclude_interface_id` on update so the row doesn't collide with
        itself.

    An IP-less row on a network is always fine — SQLite/Postgres treat a
    NULL ip as distinct, so many IP-less interfaces per network coexist.
    That is what lets every DHCP client on a subnet sit in the same table
    without a uniqueness fight.
    """
    # Local imports keep this module's top-level dependency on models.py
    # minimal (it is imported by every router).
    from models import find_ip_collision_in_network
    from routers._scope import scoped_get

    if addressing == "dhcp":
        if network_id is None:
            raise HTTPException(
                status_code=422,
                detail="A DHCP interface must be on a network",
            )
        if ip is not None:
            raise HTTPException(
                status_code=422,
                detail=(
                    "A DHCP interface cannot carry a static IP — the address "
                    "belongs to the DHCP server"
                ),
            )
    elif addressing == "none" and ip is not None:
        raise HTTPException(
            status_code=422,
            detail="An interface with no addressing cannot carry an IP",
        )

    if network_id is None:
        if ip is not None:
            raise HTTPException(
                status_code=422,
                detail="An IP requires a network",
            )
        return
    network = scoped_get(session, Network, network_id, ctx, "Network not found")
    if ip is None:
        return
    validate_ip_in_network(ip, network)
    collision = find_ip_collision_in_network(
        session, network_id, ip, exclude_interface_id=exclude_interface_id
    )
    if collision:
        raise HTTPException(status_code=409, detail=collision)

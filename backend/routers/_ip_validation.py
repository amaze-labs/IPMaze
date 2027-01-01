"""Shared IP-vs-Network validation helpers used by hosts/interfaces/vips.

Both routers used to carry an identical `_validate_ip_in_network` that
only checked CIDR containment. The check is now consolidated here and
extended with three rejections for IPs that are never legitimately
assignable to a host interface or a VIP, regardless of whether they
technically fall inside the subnet:

  - The `gateway` of the network (already in use by the router), unless
    the address goes to the router: a VIP (a CARP/VRRP VIP at the gateway
    address is the normal HA-router setup) or an interface of a host whose
    role is `router` (#590).
  - The network address (the subnet identifier itself).
  - The broadcast address (the last address of the subnet).

The helper raises a 422 `api_error` for every class of
failure, matching the previous behaviour of `_validate_ip_in_network`
in `vips.py` / `interfaces.py` — caller-visible status codes do not
change with the consolidation.
"""

from dataclasses import dataclass, field
from ipaddress import IPv4Network, IPv6Network, ip_address, ip_network
from typing import Optional
from uuid import UUID

from api_errors import api_error, from_value_error
from db_lock import lock_row
from db_types import ids_in
from sqlmodel import Session, select

from models import (
    ApplianceAddress,
    Host,
    Interface,
    IpReservation,
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    Vip,
    assert_ip_in_subnet,
)
from routers._public_addresses import Recorded, Taker, owner_kind, public_ips_by_network
from site_access import everywhere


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


@dataclass
class NetworkAllocation:
    """Everything `next-ip` and `/usage` need to agree on: which addresses
    are taken, which the DHCP server owns, and how to walk the rest.

    The DHCP pool is CAPACITY, not usage (#163): what uses it is the
    interfaces on the network with `addressing = "dhcp"` (`dhcp_clients`,
    counted by the caller — they have no address, so they are not in
    `owned`). `used()`, `dhcp_free()` and `is_full()` are the one rule every
    caller shares; `free()` / `first_free()` stay the static addresses
    `next-ip` can hand out, never inside the pool."""

    network: IPv4Network | IPv6Network
    owned: set[str]                  # interface + VIP + appliance management IPs
    gateway: Optional[str]
    endpoints: tuple[str, ...]       # network / broadcast, () on point-to-point
    pool: Optional[tuple[int, int]]  # inclusive int range, never materialised
    point_to_point: bool
    # Addresses that answered the last scan (#595): offered last.
    answered: set[str] = field(default_factory=set)

    def usable(self) -> int:
        return self.network.num_addresses - len(self.endpoints)

    def pool_size(self) -> int:
        return 0 if self.pool is None else self.pool[1] - self.pool[0] + 1

    def _taken(self) -> set[str]:
        taken = set(self.owned) | set(self.endpoints)
        if self.gateway:
            taken.add(self.gateway)
        return taken

    def _candidate_range(self) -> tuple[int, int]:
        """Inclusive int bounds of the addresses `first_free()` may offer:
        the whole network on point-to-point (/31, /32, v6 /127, /128),
        otherwise everything between network and broadcast."""
        lo, hi = int(self.network.network_address), int(self.network.broadcast_address)
        return (lo, hi) if not self.endpoints else (lo + 1, hi - 1)

    def _pool_candidates(self) -> Optional[tuple[int, int]]:
        """The pool clipped to the candidate range. The pool is only checked
        for containment, so it may start on the network address or end on
        the broadcast; those are not addresses `next-ip` could offer."""
        if self.pool is None:
            return None
        c_lo, c_hi = self._candidate_range()
        lo, hi = max(self.pool[0], c_lo), min(self.pool[1], c_hi)
        return (lo, hi) if lo <= hi else None

    def _allocated(self) -> set[int]:
        """Taken addresses that are also candidates. A used address outside
        the network (a row left behind by a subnet edit) or on an endpoint
        (an appliance management IP is only checked for containment) is
        already out of `usable()` and must not be subtracted twice."""
        c_lo, c_hi = self._candidate_range()
        out: set[int] = set()
        for s in self._taken():
            a = ip_address(s)
            if a.version == self.network.version and c_lo <= int(a) <= c_hi:
                out.add(int(a))
        return out

    def pool_free(self) -> int:
        """Pool addresses nobody has allocated by hand: the ones `free`
        must NOT count, because the DHCP server will lease them."""
        pool = self._pool_candidates()
        if pool is None:
            return 0
        lo, hi = pool
        inside = sum(1 for i in self._allocated() if lo <= i <= hi)
        return hi - lo + 1 - inside

    def free(self) -> int:
        """How many addresses `first_free()` could hand out: candidates that
        are neither taken nor in the pool. Arithmetic on counts, never an
        enumeration of the network. `pool_free()` already leaves out the pool
        addresses that are allocated, so every allocated candidate is
        subtracted exactly once, inside the pool or not."""
        return self.usable() - len(self._allocated()) - self.pool_free()

    def dhcp_leased(self, dhcp_clients: int) -> int:
        """Pool addresses the DHCP clients hold: one each, capped at the
        pool's unallocated addresses (#163). More clients than the pool can
        lease is an over-subscribed pool, not more usage than exists."""
        return min(max(0, dhcp_clients), self.pool_free())

    def dhcp_free(self, dhcp_clients: int) -> int:
        """Leases the pool can still hand out: its unallocated addresses
        minus the DHCP clients already on the network, never negative (#163)."""
        return max(0, self.pool_free() - max(0, dhcp_clients))

    def used(self, dhcp_clients: int) -> int:
        """Utilization numerator (#163): every allocated candidate (hosts,
        VIPs, appliances, gateway — each address once) plus the DHCP clients,
        capped at the unallocated pool. The pool itself is not usage, so
        `used() + free() + dhcp_free() == usable()` always holds."""
        return len(self._allocated()) + self.dhcp_leased(dhcp_clients)

    def is_full(self, dhcp_clients: int) -> bool:
        """Full (#163) means nothing is left to give out, static or leased:
        `next-ip` has no static address outside the pool AND the DHCP
        clients are at least as many as the pool's unallocated addresses.
        A pool with free leases never makes a network full on its own."""
        return self.first_free() is None and self.dhcp_free(dhcp_clients) == 0

    def gateway_is_free(self) -> bool:
        """The gateway is set, is a candidate address, and no interface/VIP/
        appliance owns it (a CARP VIP at the gateway already counts it as a
        VIP). A gateway typed as the network or broadcast address is already
        one of the `reserved` endpoints, outside `usable()`: counting it again
        would make allocated + free exceed usable."""
        if not self.gateway or self.gateway in self.owned:
            return False
        a = ip_address(self.gateway)
        c_lo, c_hi = self._candidate_range()
        return a.version == self.network.version and c_lo <= int(a) <= c_hi

    def first_free(self) -> Optional[str]:
        """The lowest candidate that is neither taken nor in the DHCP pool, and
        that nobody answered at in the last scan (#595). Where somebody did at
        every free one (a firewall that answers for all), the lowest of them:
        a scan takes no address, so it never makes a network full. Walks integers and jumps over the pool in one step: a /16 pool would
        otherwise be 65k iterations on every `/usage` call."""
        taken = self._taken()
        addr_type = type(self.network.network_address)
        i, hi = self._candidate_range()
        answered = None
        while i <= hi:
            if self.pool is not None and self.pool[0] <= i <= self.pool[1]:
                i = self.pool[1] + 1
                continue
            s = str(addr_type(i))
            if s not in taken:
                if s not in self.answered:
                    return s
                answered = answered or s
            i += 1
        return answered


def load_used_ips(session: Session, network_id: UUID) -> set[str]:
    """Every address claimed on this network by an interface, a VIP, an
    appliance (its management IP or a further one, #624), a reservation
    (#246) or a hostless mesh member (#401). Keyed on network_id,
    which the caller has already scope-checked (mirrors
    find_ip_collision_in_network)."""
    used: set[str] = {
        str(ip_address(ip))
        for ip in session.exec(everywhere(select(IpReservation.ip).where(IpReservation.network_id == network_id))).all()
    }
    for ip in session.exec(everywhere(
        select(Interface.ip).where(Interface.network_id == network_id, Interface.ip.is_not(None))
    )).all():
        used.add(str(ip_address(ip)))
    for ip in session.exec(everywhere(select(Vip.ip).where(Vip.network_id == network_id))).all():
        if ip:
            used.add(str(ip_address(ip)))
    for ip in session.exec(everywhere(
        select(NetworkAppliance.management_ip).where(
            NetworkAppliance.management_network_id == network_id,
            NetworkAppliance.management_ip.is_not(None),
        )
    )).all():
        if ip:
            used.add(str(ip_address(ip)))
    for ip in session.exec(everywhere(select(ApplianceAddress.ip).where(ApplianceAddress.network_id == network_id))).all():
        used.add(str(ip_address(ip)))
    # A hostless mesh member's address (#401): an appliance or a roaming
    # device on the overlay that owns this network.
    for ip in session.exec(everywhere(
        select(OverlayMember.overlay_ip)
        .join(Overlay, Overlay.id == OverlayMember.overlay_id)
        .where(
            Overlay.network_id == network_id,
            OverlayMember.host_id.is_(None),
            OverlayMember.overlay_ip.is_not(None),
        )
    )).all():
        used.add(str(ip_address(ip)))
    return used


@dataclass
class InUse:
    """The addresses of one network in use, by the kind of their owner, and
    its DHCP clients (which have none)."""
    hosts: set[str] = field(default_factory=set)
    vips: set[str] = field(default_factory=set)
    appliances: set[str] = field(default_factory=set)
    reservations: set[str] = field(default_factory=set)
    dhcp_clients: int = 0
    # The part of `hosts` a DHCP server always gives the same address (#607).
    dhcp_reserved: int = 0

    @property
    def ips(self) -> set[str]:
        return self.hosts | self.vips | self.appliances | self.reservations


def load_addresses_in_use(session: Session, networks: list[Network], recorded: list[Recorded]) -> dict[UUID, InUse]:
    """`load_used_ips` for many networks at once, by kind, with the recorded
    public addresses (#610): one query per kind, whatever the networks."""
    ids = [n.id for n in networks]
    out = {i: InUse() for i in ids}
    if not ids:
        return out
    for nid, ip, addressing in session.exec(everywhere(
        select(Interface.network_id, Interface.ip, Interface.addressing).where(ids_in(session, Interface.network_id, ids))
    )).all():
        if addressing == "dhcp":
            out[nid].dhcp_clients += 1
        elif ip:
            out[nid].hosts.add(str(ip_address(ip)))
            if addressing == "reserved":
                out[nid].dhcp_reserved += 1
    for nid, ip in session.exec(everywhere(
        select(Vip.network_id, Vip.ip).where(ids_in(session, Vip.network_id, ids))
    )).all():
        if ip:
            out[nid].vips.add(str(ip_address(ip)))
    for nid, ip in session.exec(everywhere(
        select(NetworkAppliance.management_network_id, NetworkAppliance.management_ip).where(
            ids_in(session, NetworkAppliance.management_network_id, ids), NetworkAppliance.management_ip.is_not(None),
        )
    )).all():
        if ip:
            out[nid].appliances.add(str(ip_address(ip)))
    for nid, ip in session.exec(everywhere(
        select(ApplianceAddress.network_id, ApplianceAddress.ip).where(ids_in(session, ApplianceAddress.network_id, ids))
    )).all():
        out[nid].appliances.add(str(ip_address(ip)))
    for nid, ip in session.exec(everywhere(
        select(IpReservation.network_id, IpReservation.ip).where(ids_in(session, IpReservation.network_id, ids))
    )).all():
        out[nid].reservations.add(str(ip_address(ip)))
    # A hostless mesh member's address (#401) is a node on the mesh, like a
    # host's interface: it counts with the hosts.
    for nid, ip in session.exec(everywhere(
        select(Overlay.network_id, OverlayMember.overlay_ip)
        .join(Overlay, Overlay.id == OverlayMember.overlay_id)
        .where(
            ids_in(session, Overlay.network_id, ids),
            OverlayMember.host_id.is_(None),
            OverlayMember.overlay_ip.is_not(None),
        )
    )).all():
        out[nid].hosts.add(str(ip_address(ip)))
    public = public_ips_by_network(recorded, networks)
    for net in networks:
        use = out[net.id]
        kinds = {"host": use.hosts, "vip": use.vips, "appliance": use.appliances, "reservation": use.reservations}
        # Already counted: somebody's own IP, and the network's own addresses.
        counted = use.ips | set(_reserved_endpoints(net.subnet) or ()) | {net.gateway}
        for ip, r in public[net.id].items():
            if ip not in counted:
                kinds[owner_kind(r)].add(ip)
    return out


def consume_reservation(session: Session, network_id: Optional[UUID], ip: Optional[str]) -> None:
    """An owner (interface, bond device, VIP, appliance) taking
    a reserved address uses the reservation up (#246): it is deleted in the
    owner's own transaction, so a failed save keeps it. Called where each
    owner kind is validated, after its own checks passed."""
    if network_id is None or ip is None:
        return
    for r in session.exec(
        select(IpReservation).where(IpReservation.network_id == network_id, IpReservation.ip == ip)
    ).all():
        session.delete(r)


def network_allocation(net: Network, used: set[str], answered: Optional[set[str]] = None) -> NetworkAllocation:
    """Build the allocation view of `net` from the addresses already in use
    (`load_used_ips`, or a bulk equivalent) and, where an address is offered,
    those that answered its last scan (`answered_ips`). The DHCP pool is kept as an
    inclusive integer range: a /16 pool would be 65k strings otherwise."""
    netw = ip_network(net.subnet, strict=False)
    endpoints = _reserved_endpoints(net.subnet)
    pool: Optional[tuple[int, int]] = None
    if net.dhcp_start and net.dhcp_end:
        lo, hi = int(ip_address(net.dhcp_start)), int(ip_address(net.dhcp_end))
        if lo <= hi:
            pool = (lo, hi)
    point_to_point = (netw.version == 4 and netw.prefixlen >= 31) or (
        netw.version == 6 and netw.prefixlen >= 127
    )
    return NetworkAllocation(
        network=netw,
        owned=used,
        gateway=str(ip_address(net.gateway)) if net.gateway else None,
        endpoints=tuple(str(ip_address(e)) for e in endpoints) if endpoints else (),
        pool=pool,
        point_to_point=point_to_point,
        answered=answered or set(),
    )


def validate_ip_in_network(
    ip: str, network: Network, *, allow_gateway: bool = False
) -> None:
    """Reject the IP if it does not belong on this Network.

    Four checks, in order:
      1. CIDR containment — the IP must fall inside `network.subnet`.
         Delegates to `assert_ip_in_subnet` (models.py) so the IP /
         CIDR parsing rules stay in one place.
      2. Gateway equality — the IP must NOT equal `network.gateway`.
         The gateway is already in use by the router; assigning it
         to a host interface or a VIP would create an obvious
         layer-3 collision that the UI can't visualise after the
         fact. Skipped with `allow_gateway=True`, for what may own the
         gateway: a VIP (the router's floating CARP/VRRP address) and an
         interface of a host that is a router (#590).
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
        raise from_value_error(exc) from exc

    if not allow_gateway and network.gateway and ip == network.gateway:
        raise api_error("ip_is_gateway", ip=ip, subnet=network.subnet)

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
        raise from_value_error(exc) from exc

    network_addr, broadcast_addr = endpoints
    if canonical == network_addr:
        raise api_error("ip_is_network_address", ip=ip, subnet=network.subnet)
    if canonical == broadcast_addr:
        raise api_error("ip_is_broadcast_address", ip=ip, subnet=network.subnet)


def _hold_joined_aps(session, ap_ids) -> None:
    """The access points a client is about to join, or stays on (#630): one
    may be dropping the Wi-Fi, its radio or the site meanwhile. The caller
    reads them again after this."""
    for aid in sorted(ap_ids):
        lock_row(session, NetworkAppliance, aid, key_share=True)


def hold_interface(session, ctx, interface, sent: dict, *, with_host: bool = False, with_aps: bool = False, first=None):
    """An interface about to be edited with the fields `sent`, held and read
    again (#588): its rules are judged on the whole row, so of two edits at
    once the second is checked against what the first stored.

    Its network comes first, the order whatever deletes or edits a network
    takes the two in. An edit that names a host holds that one and the
    interface's own, and `with_host` the interface's own (#597): an Internet
    line depends on the interface staying there and on it joining no bond.
    `with_aps` holds the access points it joins, the ones sent or else its
    own (#630), before the interface: deleting a network holds the appliances
    managed on it, then its interfaces.

    `first(interface)` holds what comes before the network in the one order
    (the site of the public addresses it is given, #610).

    Moved by another edit meanwhile, it would need a network, a host or an
    access point held after it, and two edits would wait for each other.
    Nothing is written yet: let go of everything and start again from where
    it is now."""
    from routers._iface_wifi import interface_ap_ids
    from routers._scope import scoped_get

    interface_id = interface.id

    def joined() -> set[UUID]:
        if not with_aps:
            return set()
        if sent.get("wifi_ap_ids") is not None:
            return set(sent["wifi_ap_ids"])
        return set(interface_ap_ids(session, [interface_id])[interface_id])

    while True:
        host_id = interface.host_id
        network_id = sent.get("network_id", interface.network_id)
        aps = joined()
        if first is not None:
            first(interface)
        if network_id is not None:
            lock_row(session, Network, network_id)
        # The host it is already on counts as named too: another edit may have
        # moved the interface since, and this one then moves it back.
        hosts = {host_id, sent.get("host_id", host_id)} if with_host or "host_id" in sent else set()
        for hid in sorted(hosts):
            lock_row(session, Host, hid, key_share=True)
        _hold_joined_aps(session, aps)
        lock_row(session, Interface, interface_id, key_share=True)
        session.expire_all()
        interface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")
        same_network = sent.get("network_id", interface.network_id) == network_id
        if same_network and (not hosts or interface.host_id in hosts) and joined() <= aps:
            return interface
        session.rollback()
        interface = scoped_get(session, Interface, interface_id, ctx, "interface_not_found")


def hold_new_interface(session, ctx, host_id, network_id, ap_ids=()) -> Host:
    """The host an interface (or a bond, which has one) is about to be added
    to, held and read again, its network first, then the access points it
    joins: `hold_interface`'s order. What gives a bond's member an Internet
    line (#597) holds the host too."""
    from routers._scope import scoped_get

    if network_id is not None:
        lock_row(session, Network, network_id)
    lock_row(session, Host, host_id, key_share=True)
    _hold_joined_aps(session, ap_ids)
    session.expire_all()
    return scoped_get(session, Host, host_id, ctx, "host_not_found")


def validate_interface_placement(
    session,
    ctx,
    network_id,
    ip: str | None,
    *,
    host=None,
    exclude_interface_id=None,
    addressing: str = "static",
    public_addresses=(),
) -> None:
    """Everything an interface-shaped row (a host interface, or a bond's
    device interface) must satisfy before it lands on `(network_id, ip)`.
    Shared by the interfaces and bonds routers so the rules never drift:

      - `dhcp` ⇒ a network and no IP (422 otherwise): the address exists but
        a server on that network owns it, so there is nothing for us to
        record or de-duplicate — and nothing to pin, since the lease moves;
      - `reserved` ⇒ a network and an IP (422 otherwise): the server always
        hands out the same address (#607). Whether it is in the pool is the
        server's business, so it isn't checked;
      - `none` ⇒ no IP (422 otherwise): this NIC has no address at all;
      - no network ⇒ no IP (422): there is nothing to validate or
        de-duplicate against;
      - the network must exist in the caller's scope (404 otherwise);
      - with an IP: subnet / gateway / reserved-address checks (422, see
        `validate_ip_in_network`) and cross-table uniqueness against
        interfaces, VIPs and appliances (409). Pass
        `exclude_interface_id` on update so the row doesn't collide with
        itself. The gateway is an appliance's or a VIP's, never an
        interface's. An IP recorded as a
        public address is for whoever has it (#610); `public_addresses` are
        the ones the same request gives the interface.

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
            raise api_error("dhcp_requires_network")
        if ip is not None:
            raise api_error("dhcp_forbids_ip")
    elif addressing == "reserved":
        if network_id is None:
            raise api_error("reserved_requires_network")
        if ip is None:
            raise api_error("reserved_requires_ip")
    elif addressing == "none" and ip is not None:
        raise api_error("no_addressing_forbids_ip")

    if network_id is None:
        if ip is not None:
            raise api_error("ip_requires_network")
        return
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    if ip is None:
        return
    validate_ip_in_network(ip, network)
    collision = find_ip_collision_in_network(
        session, network_id, ip, exclude_interface_id=exclude_interface_id,
        taker=Taker(interface_id=exclude_interface_id, host_id=host.id if host is not None else None),
        public_addresses=public_addresses,
    )
    if collision:
        raise collision
    consume_reservation(session, network_id, ip)

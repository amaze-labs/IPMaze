"""NetBird → IPMaze mapping: every rule core refuses to know.

Core stores resolved facts and validates invariants; it has no idea what a
NetBird group is called or how a peer becomes a Host. All of that lives here,
as pure functions over the NetBird reads so it can be tested without either
endpoint:

  * resolve_site      — a NetBird label becomes an IPMaze Site name (or is
                        skipped, never guessed)
  * classify_peer     — setup-key peers are servers, user-enrolled peers are
                        user devices
  * router_peer_ids   — a router bound to peer_groups expands to one route per
                        peer, which is what makes redundancy visible in core
  * network_decision  — whether an advertised CIDR may become a Network

Design: docs/superpowers/specs/2026-09-08-netbird-integration-design.md
"""
from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import IPv4Network
from typing import Iterable, Optional, Sequence

from .config import Config
from .logging_config import get_logger
from .netbird_client import NetBirdNetwork, NetBirdPeer, NetBirdRouter

log = get_logger("mapping")

KIND_SERVER = "server"
KIND_USER_DEVICE = "user_device"


# ---------------------------------------------------------------------
#  Desired state
# ---------------------------------------------------------------------

@dataclass(frozen=True)
class DesiredMember:
    external_id: str                 # the NetBird peer id
    name: str
    kind: str                        # KIND_SERVER | KIND_USER_DEVICE
    # The peer's address in the mesh. WHERE it gets recorded — an interface
    # on the overlay's network, or the member row — is the reconciler's
    # decision, because only it knows whether that network really
    # materialised. Carrying a pre-nulled copy here let the config's intent
    # diverge from reality and silently lost the address.
    mesh_ip: Optional[str]
    is_router: bool
    connected: bool
    last_seen: Optional[str]
    client_version: Optional[str]
    # The Host this member should point at, by hostname. None for a user
    # device: it joins the overlay without entering the inventory.
    hostname: Optional[str]


@dataclass(frozen=True)
class DesiredRoute:
    # "<network id>:<resource id>:<router peer id>" — stable across cycles and
    # unique per advertising peer, so a redundant pair is two rows.
    external_id: str
    subnet: str
    site_name: str                   # resolved NAME; the reconciler maps it
    router_peer_id: str
    metric: int
    masquerade: bool
    enabled: bool


@dataclass
class DesiredState:
    members: list[DesiredMember] = field(default_factory=list)
    routes: list[DesiredRoute] = field(default_factory=list)
    # Operator-facing reasons, logged once per cycle. Skipping is normal —
    # a badly named network must not stop the rest of the mesh syncing.
    skipped: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------
#  Peer classification
# ---------------------------------------------------------------------

def classify_peer(peer: NetBirdPeer) -> str:
    """A peer enrolled from a setup key has no `user_id` and is treated as a
    server; one a person enrolled carries theirs and is a user device.

    That is NetBird's own provenance signal, and it is the only one that
    survives a rename — matching on hostname patterns or groups would break
    the moment someone tidies their account."""
    return KIND_USER_DEVICE if peer.user_id else KIND_SERVER


# ---------------------------------------------------------------------
#  Site resolution
# ---------------------------------------------------------------------

def resolve_site(
    group_names: Sequence[str],
    network_name: Optional[str],
    site_names: Sequence[str],
) -> tuple[Optional[str], Optional[str]]:
    """Resolve a NetBird label to an IPMaze Site NAME.

    Returns `(site_name, None)` on success, `(None, reason)` when the route
    must be skipped. Order, first hit wins:

      1. the routing peer's group names, matched case-insensitively;
      2. the NetBird network name — exact, then as a `-`-boundary prefix, so
         `azzate-net` finds `azzate` and `oracle-vcn` finds `oracle`. The
         suffix is not constant in practice, which is why this is a prefix
         rule rather than a configurable suffix.

    Ambiguity is a skip, never a guess: two Sites matching at the same
    precedence means the operator has to disambiguate, and picking one would
    silently place a whole site's subnets in the wrong place.
    """
    by_lower: dict[str, list[str]] = {}
    for s in site_names:
        by_lower.setdefault(s.strip().lower(), []).append(s)

    # --- 1. groups win ---
    matched: list[str] = []
    for g in group_names:
        for s in by_lower.get(g.strip().lower(), []):
            if s not in matched:
                matched.append(s)
    if len(matched) == 1:
        return matched[0], None
    if len(matched) > 1:
        return None, (
            f"group names {sorted(group_names)!r} match more than one IPMaze "
            f"site ({sorted(matched)!r}) — rename so exactly one matches"
        )

    # --- 2. the network name ---
    name = (network_name or "").strip()
    if not name:
        return None, (
            "no group matches an IPMaze site name and the NetBird network has "
            "no name to fall back on"
        )

    exact = by_lower.get(name.lower(), [])
    if len(exact) == 1:
        return exact[0], None
    if len(exact) > 1:
        return None, (
            f"NetBird network {name!r} matches more than one IPMaze site "
            f"({sorted(exact)!r}) — site names differing only in case are "
            f"ambiguous here"
        )

    lowered = name.lower()
    best_len = 0
    best: list[str] = []
    for slower, originals in by_lower.items():
        # A `-` boundary keeps `azz` from matching `azzate-net`.
        if lowered.startswith(slower + "-"):
            if len(slower) > best_len:
                best_len, best = len(slower), list(originals)
            elif len(slower) == best_len:
                best.extend(originals)
    if len(best) == 1:
        return best[0], None
    if len(best) > 1:
        return None, (
            f"NetBird network {name!r} prefix-matches more than one IPMaze "
            f"site ({sorted(best)!r})"
        )

    return None, (
        f"neither the routing peer's groups {sorted(group_names)!r} nor the "
        f"NetBird network name {name!r} match an IPMaze site — create or "
        f"rename a site so one of them does"
    )


# ---------------------------------------------------------------------
#  Router expansion
# ---------------------------------------------------------------------

def router_peer_ids(
    router: NetBirdRouter, group_peers: dict[str, list[str]]
) -> list[str]:
    """Every peer that advertises through this router.

    NetBird binds a router either to one peer or to peer GROUPS. A group of
    two gateways is high availability, and core represents that as one route
    row per peer — so the expansion happens here, and the redundancy becomes
    visible without core knowing anything about NetBird."""
    ids: list[str] = []
    if router.peer_id:
        ids.append(router.peer_id)
    for gid in router.peer_group_ids:
        for pid in group_peers.get(gid, []):
            if pid not in ids:
                ids.append(pid)
    return ids


def group_peer_index(groups: dict[str, dict]) -> dict[str, list[str]]:
    """Group id -> peer ids, from `GET /api/groups`."""
    index: dict[str, list[str]] = {}
    for gid, g in groups.items():
        peers: list[str] = []
        for p in g.get("peers") or []:
            if isinstance(p, dict) and p.get("id"):
                peers.append(p["id"])
            elif isinstance(p, str):
                peers.append(p)
        index[gid] = peers
    return index


# ---------------------------------------------------------------------
#  Advertised subnet -> Network
# ---------------------------------------------------------------------

def network_decision(
    cidr: str, site_network_subnets: dict[str, str]
) -> tuple[str, Optional[str]]:
    """Decide what to do with an advertised CIDR at a resolved Site.

    `site_network_subnets` is {network_id: subnet} for the in-scope Networks
    AT THAT SITE. Returns one of:

      ("link", network_id)  an existing Network has exactly this CIDR
      ("summary", None)     the CIDR CONTAINS existing Networks — it is a
                            summary route, so store it with network_id NULL
                            and create nothing
      ("create", None)      unknown to IPMaze; safe to create

    The "summary" case is the common one and the reason this function exists:
    a router advertising 10.10.0.0/16 for a site whose /24s IPMaze already
    holds must NOT have that /16 created, or IPAM and subnet-usage are
    polluted with a network nobody asked for.
    """
    advertised = IPv4Network(cidr, strict=False)
    for nid, subnet in site_network_subnets.items():
        try:
            existing = IPv4Network(subnet, strict=False)
        except ValueError:  # pragma: no cover - IPMaze validates on write
            continue
        if existing == advertised:
            return "link", nid
    for subnet in site_network_subnets.values():
        try:
            existing = IPv4Network(subnet, strict=False)
        except ValueError:  # pragma: no cover
            continue
        if existing.subnet_of(advertised):
            return "summary", None
    return "create", None


# ---------------------------------------------------------------------
#  Desired state
# ---------------------------------------------------------------------

def _valid_cidr(address: str) -> Optional[str]:
    try:
        return str(IPv4Network(address, strict=False))
    except ValueError:
        return None


def build_desired_state(
    cfg: Config,
    peers: Iterable[NetBirdPeer],
    networks: Iterable[NetBirdNetwork],
    groups: dict[str, dict],
    site_names: Sequence[str],
) -> DesiredState:
    """Turn one NetBird read into the state IPMaze should hold."""
    state = DesiredState()
    peers_by_id = {p.id: p for p in peers}
    group_peers = group_peer_index(groups)

    # --- which peers route, and for which network ---
    # A peer can route for several networks; keep the first network it routes
    # for as its Site-name fallback candidate.
    router_ids: set[str] = set()
    for net in networks:
        for router in net.routers:
            router_ids.update(router_peer_ids(router, group_peers))

    # --- members ---
    for peer in peers_by_id.values():
        kind = classify_peer(peer)
        if kind == KIND_USER_DEVICE and not cfg.sync_user_devices:
            continue

        is_router = peer.id in router_ids
        if is_router and kind == KIND_USER_DEVICE:
            # Core refuses a router without a Host, and filing someone's
            # laptop as infrastructure is worse than dropping the route.
            state.skipped.append(
                f"peer {peer.name or peer.id!r} is a NetBird routing peer but "
                f"is enrolled to a user, so it is mirrored as a user device "
                f"without routes (enrol it with a setup key to route)"
            )
            is_router = False

        label = peer.name or peer.hostname or peer.id
        state.members.append(
            DesiredMember(
                external_id=peer.id,
                name=label,
                kind=kind,
                mesh_ip=peer.ip,
                is_router=is_router,
                connected=peer.connected,
                last_seen=peer.last_seen,
                client_version=peer.version,
                hostname=(
                    (peer.hostname or peer.name or peer.id)
                    if kind == KIND_SERVER
                    else None
                ),
            )
        )

    routed_peer_ids = {
        m.external_id for m in state.members if m.is_router
    }

    # --- routes ---
    for net in networks:
        for resource in net.resources:
            if resource.type != "subnet":
                log.info(
                    "Skipping NetBird resource %r in network %r: type %r has "
                    "no IPMaze equivalent (only subnets become routes)",
                    resource.name or resource.id, net.name, resource.type,
                )
                continue
            cidr = _valid_cidr(resource.address)
            if cidr is None:
                state.skipped.append(
                    f"resource {resource.name or resource.id!r} in network "
                    f"{net.name!r} has address {resource.address!r}, which is "
                    f"not an IPv4 CIDR"
                )
                continue

            for router in net.routers:
                for peer_id in router_peer_ids(router, group_peers):
                    peer = peers_by_id.get(peer_id)
                    if peer is None:
                        state.skipped.append(
                            f"network {net.name!r} names routing peer "
                            f"{peer_id!r}, which is not in the peer list"
                        )
                        continue
                    if peer_id not in routed_peer_ids:
                        # Dropped above (a user device, or filtered out).
                        continue
                    site_name, reason = resolve_site(
                        peer.group_names, net.name, site_names
                    )
                    if site_name is None:
                        state.skipped.append(
                            f"route {cidr} via {peer.name or peer_id!r}: {reason}"
                        )
                        continue
                    state.routes.append(
                        DesiredRoute(
                            external_id=f"{net.id}:{resource.id}:{peer_id}",
                            subnet=cidr,
                            site_name=site_name,
                            router_peer_id=peer_id,
                            metric=router.metric,
                            masquerade=router.masquerade,
                            # A disabled resource means the subnet is not
                            # actually reachable; carry that through rather
                            # than dropping the row, so the UI can show it.
                            enabled=router.enabled and resource.enabled,
                        )
                    )
    return state

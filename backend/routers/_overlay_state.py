"""An overlay route set's state, derived — never stored.

A route set is every OverlayRoute advertising one subnet at one site in one
overlay (several routers = redundancy). One rule for every caller (topology,
sites overview): a row is usable when it is enabled and its router member is
`connected`; the set is `up` when every row is usable, `degraded` when some
are, `down` when none is. The active router is the usable row with the best
metric. Provider-agnostic: nothing here may branch on `Overlay.provider`.
"""

from typing import Iterable, Literal, Mapping, Optional
from uuid import UUID

RouteSetState = Literal["up", "degraded", "down"]


def route_usable(route, members_by_id: Mapping) -> bool:
    m = members_by_id.get(route.router_member_id)
    return bool(route.enabled and m is not None and m.connected)


def route_set_state(rows: Iterable, members_by_id: Mapping) -> RouteSetState:
    rows = list(rows)
    usable = [r for r in rows if route_usable(r, members_by_id)]
    if not usable:
        return "down"
    return "up" if len(usable) == len(rows) else "degraded"


def route_set_redundant(rows) -> bool:
    return len(rows) > 1


def ordered_route_set(rows: Iterable) -> list:
    """Deterministic order: metric first, then member id, so two readers of
    the same data always agree on the representative."""
    return sorted(rows, key=lambda r: (r.metric, str(r.router_member_id)))


def active_router_member_id(rows: Iterable, members_by_id: Mapping) -> Optional[UUID]:
    for r in ordered_route_set(rows):
        if route_usable(r, members_by_id):
            return r.router_member_id
    return None

"""An overlay route set's state, derived — never stored.

A route set is every OverlayRoute advertising one subnet at one site in one
overlay (several routers = redundancy). One rule for every caller (topology,
sites overview): a row is usable when it is enabled and its router member is
`connected`; the set is `up` when every row is usable, `degraded` when some
are, `down` when none is. A set whose routers have never reported (every
router member has `last_seen is None`) is untracked: its state is `None`,
because nobody is watching it (a hand-made mesh), not because it is down. The active router is the usable row with the best
metric. Provider-agnostic: nothing here may branch on `Overlay.provider`.
"""

from typing import Iterable, Literal, Mapping, Optional
from uuid import UUID

RouteSetState = Literal["up", "degraded", "down"]


def route_usable(route, members_by_id: Mapping) -> bool:
    m = members_by_id.get(route.router_member_id)
    return bool(route.enabled and m is not None and m.connected)


def route_set_state(
    rows: Iterable, members_by_id: Mapping
) -> Optional[RouteSetState]:
    rows = list(rows)
    if all(
        getattr(members_by_id.get(r.router_member_id), "last_seen", None) is None
        for r in rows
    ):
        return None
    usable = [r for r in rows if route_usable(r, members_by_id)]
    if not usable:
        return "down"
    return "up" if len(usable) == len(rows) else "degraded"


_STATE_RANK = {"up": 0, "degraded": 1, "down": 2}


def worst_state(
    states: Iterable[Optional[RouteSetState]],
) -> Optional[RouteSetState]:
    """down > degraded > up, ignoring untracked (None); None when nothing
    is tracked."""
    known = [s for s in states if s is not None]
    return max(known, key=_STATE_RANK.__getitem__) if known else None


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

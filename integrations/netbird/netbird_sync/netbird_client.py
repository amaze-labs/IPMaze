"""httpx client for the NetBird API — read-only.

Auth is `Authorization: Token <token>` (a personal access token or a service
user token). This integration never writes to NetBird: it mirrors the account
into IPMaze and nothing else, so every method here is a GET.

It reads NetBird's **Networks** model (networks → resources + routers), not
the legacy `/api/routes` API. A deployment still using legacy routes gets no
routes, and `fetch_networks` says so in the log rather than silently
returning nothing.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

import httpx

from .logging_config import get_logger

log = get_logger("netbird")


class NetBirdError(Exception):
    """Any non-success response from the NetBird API."""


class NetBirdAuthError(NetBirdError):
    """401/403 — the token is missing, wrong, or lacks read access. Fatal."""


@dataclass(frozen=True)
class NetBirdPeer:
    id: str
    name: str
    hostname: str
    ip: Optional[str]
    connected: bool
    last_seen: Optional[str]
    version: Optional[str]
    os: Optional[str]
    # Empty for a peer enrolled with a setup key (a server); set for a peer a
    # person enrolled (their laptop / phone). This is how the two populations
    # are told apart — see mapping.classify_peer.
    user_id: Optional[str]
    group_names: tuple[str, ...] = ()
    group_ids: tuple[str, ...] = ()


@dataclass(frozen=True)
class NetBirdResource:
    id: str
    name: str
    type: str          # "subnet" | "host" | "domain"
    address: str
    enabled: bool


@dataclass(frozen=True)
class NetBirdRouter:
    id: str
    peer_id: Optional[str]
    peer_group_ids: tuple[str, ...]
    metric: int
    masquerade: bool
    enabled: bool


@dataclass(frozen=True)
class NetBirdNetwork:
    id: str
    name: str
    description: Optional[str]
    resources: list[NetBirdResource] = field(default_factory=list)
    routers: list[NetBirdRouter] = field(default_factory=list)


class NetBirdClient:
    def __init__(
        self,
        base_url: str,
        token: str,
        verify_tls: bool = True,
        timeout: float = 30.0,
    ) -> None:
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"),
            headers={
                # NetBird's scheme is `Token`, not `Bearer`.
                "Authorization": f"Token {token}",
                "Accept": "application/json",
            },
            timeout=timeout,
            verify=verify_tls,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "NetBirdClient":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # ---- core request ----

    def _get(self, path: str) -> Any:
        resp = self._http.get(path)
        if resp.status_code in (401, 403):
            raise NetBirdAuthError(
                f"NetBird rejected the token ({resp.status_code}) on GET "
                f"{path}. Check NETBIRD_TOKEN and that the token's user has "
                f"read access to the account."
            )
        if resp.status_code >= 400:
            raise NetBirdError(
                f"NetBird GET {path} failed: HTTP {resp.status_code} "
                f"{_safe_detail(resp)}"
            )
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json()

    def _get_list(self, path: str) -> list:
        """A list endpoint's rows. NetBird answers `[]` when there are none:
        an empty body or a 204 is a broken answer, never "zero rows" — read
        as such, the next delete pass would remove everything (#449)."""
        rows = self._get(path)
        if not isinstance(rows, list):
            raise NetBirdError(f"NetBird GET {path} returned no list")
        return rows

    # ---- reads ----

    def fetch_groups(self) -> dict[str, dict]:
        """Group id -> group. Used to expand a router's `peer_groups` into
        peers, and to give each peer its group NAMES for Site resolution."""
        rows = self._get_list("/api/groups")
        return {g["id"]: g for g in rows if g.get("id")}

    def fetch_peers(self, groups: Optional[dict[str, dict]] = None) -> list[NetBirdPeer]:
        rows = self._get_list("/api/peers")
        out: list[NetBirdPeer] = []
        for p in rows:
            pid = p.get("id")
            if not pid:
                continue
            # A peer embeds its groups, but only as {id, name} stubs — enough
            # for Site resolution without a second lookup.
            gids: list[str] = []
            gnames: list[str] = []
            for g in p.get("groups") or []:
                if isinstance(g, dict):
                    if g.get("id"):
                        gids.append(g["id"])
                    if g.get("name"):
                        gnames.append(g["name"])
                elif isinstance(g, str) and groups and g in groups:
                    gids.append(g)
                    gnames.append(groups[g].get("name", ""))
            out.append(
                NetBirdPeer(
                    id=pid,
                    name=(p.get("name") or "").strip(),
                    hostname=(p.get("hostname") or "").strip(),
                    ip=(p.get("ip") or "").strip() or None,
                    connected=bool(p.get("connected")),
                    last_seen=(p.get("last_seen") or "").strip() or None,
                    version=(p.get("version") or "").strip() or None,
                    os=(p.get("os") or "").strip() or None,
                    user_id=(p.get("user_id") or "").strip() or None,
                    group_names=tuple(n for n in gnames if n),
                    group_ids=tuple(gids),
                )
            )
        return out

    def fetch_networks(self) -> list[NetBirdNetwork]:
        """Networks with their resources and routers resolved.

        One extra pair of calls per network; accounts have a handful, so this
        is not worth batching or caching between cycles."""
        rows = self._get_list("/api/networks")
        if not rows:
            log.warning(
                "NetBird reports no networks. Routed subnets are read from "
                "the Networks model (networks → resources + routers); the "
                "legacy /api/routes API is not used, so a deployment still "
                "on legacy routes will produce no overlay routes."
            )
            return []

        out: list[NetBirdNetwork] = []
        for n in rows:
            nid = n.get("id")
            if not nid:
                continue
            out.append(
                NetBirdNetwork(
                    id=nid,
                    name=(n.get("name") or "").strip(),
                    description=(n.get("description") or "").strip() or None,
                    resources=self._fetch_resources(nid),
                    routers=self._fetch_routers(nid),
                )
            )
        return out

    def _fetch_resources(self, network_id: str) -> list[NetBirdResource]:
        rows = self._get_list(f"/api/networks/{network_id}/resources")
        return [
            NetBirdResource(
                id=r["id"],
                name=(r.get("name") or "").strip(),
                type=(r.get("type") or "").strip().lower(),
                address=(r.get("address") or "").strip(),
                enabled=bool(r.get("enabled", True)),
            )
            for r in rows
            if r.get("id")
        ]

    def _fetch_routers(self, network_id: str) -> list[NetBirdRouter]:
        rows = self._get_list(f"/api/networks/{network_id}/routers")
        out: list[NetBirdRouter] = []
        for r in rows:
            if not r.get("id"):
                continue
            out.append(
                NetBirdRouter(
                    id=r["id"],
                    peer_id=(r.get("peer") or "").strip() or None,
                    peer_group_ids=tuple(
                        g for g in (r.get("peer_groups") or []) if isinstance(g, str)
                    ),
                    metric=int(r.get("metric") or 9999),
                    masquerade=bool(r.get("masquerade", True)),
                    enabled=bool(r.get("enabled", True)),
                )
            )
        return out


def _safe_detail(resp: httpx.Response) -> str:
    """Best-effort message extraction for error logs."""
    try:
        body = resp.json()
    except ValueError:
        return ""
    if isinstance(body, dict):
        for key in ("message", "detail", "error"):
            if isinstance(body.get(key), str):
                return f"- {body[key]}"
    return ""

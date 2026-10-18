"""httpx client for the IPMaze API — read-only.

Auth: `Authorization: Bearer <token>` (a per-user `ipmz_` or a tenant
service-account `ipmzt_` token) plus an optional `X-Tenant-ID` header for user
tokens. The sync only reads, so a tenant `viewer` token is enough. A 401/403
is FATAL and surfaced as IPMazeAuthError so the caller exits with a clear
message rather than publishing an empty zone.

Everything comes from the read models the SPA uses: hosts and appliances from
their overviews (a host's interfaces already in the host's own order), and
the overlays only for their `network_id`, which the overviews don't flag.
"""
from __future__ import annotations

from typing import Any, Optional

import httpx

from .logging_config import get_logger

log = get_logger("ipmaze")


class IPMazeError(Exception):
    """Any non-success response from the IPMaze API."""


class IPMazeAuthError(IPMazeError):
    """401/403 — the token is missing, wrong, or out of scope. Fatal."""


class IPMazeClient:
    def __init__(
        self,
        base_url: str,
        token: str,
        tenant_id: Optional[str] = None,
        timeout: float = 30.0,
    ) -> None:
        headers = {"Authorization": f"Bearer {token}"}
        if tenant_id:
            headers["X-Tenant-ID"] = tenant_id
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"), headers=headers, timeout=timeout
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "IPMazeClient":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def _get(self, path: str, *, auth_required: bool = True) -> Any:
        resp = self._http.get(path)
        if auth_required and resp.status_code in (401, 403):
            raise IPMazeAuthError(
                f"IPMaze rejected the token ({resp.status_code}) on GET {path}."
            )
        if resp.status_code >= 400:
            raise IPMazeError(
                f"IPMaze GET {path} failed: HTTP {resp.status_code} "
                f"{_safe_detail(resp)}"
            )
        return resp.json()

    def health(self) -> Any:
        return self._get("/health", auth_required=False)

    def version(self) -> Any:
        return self._get("/api/version", auth_required=False)

    def hosts_overview(self) -> list[dict]:
        return self._get("/api/hosts/overview")

    def appliances_overview(self) -> list[dict]:
        return self._get("/api/appliances/overview")

    def vips(self) -> list[dict]:
        return self._get("/api/vips")

    def overlay_network_ids(self) -> set[str]:
        """The networks some overlay lives on. An address there is a VPN
        address, not where the host is reached on its LAN — skipped, as it is
        for a host's Site."""
        return {
            str(o["network_id"])
            for o in self._get("/api/overlays")
            if o.get("network_id")
        }


def _safe_detail(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return resp.text[:200]
    if isinstance(body, dict) and "detail" in body:
        return str(body["detail"])[:300]
    return str(body)[:300]

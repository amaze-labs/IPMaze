"""httpx client for the MazeDNS admin API (Local DNS rewrites).

Auth: `Authorization: Bearer mzd_…` (an API token; writing rewrites needs the
`admin` role). A 401/403 is FATAL (MazeDNSAuthError).

Ownership is MazeDNS's (amaze-labs/MazeDNS#38): every rewrite carries
`source` + `external_id`, a POST never takes over a row of another owner and
answers 409 instead, and a PUT / DELETE on an owned row names its source. A
409 is MazeDNSConflict, which the reconcile reports and skips.

A MazeDNS without #38 ignores `source` and upserts over anything with the
same name. `list_rewrites` refuses to work against one (MazeDNSTooOld) BEFORE
the reconcile can write: rows without a `source` key mean the server can't
tell manual rows from ours.
"""
from __future__ import annotations

from typing import Any, Optional

import httpx

from .logging_config import get_logger

log = get_logger("mazedns")


class MazeDNSError(Exception):
    """Any non-success response from the MazeDNS API."""


class MazeDNSAuthError(MazeDNSError):
    """401/403 — the token is missing, revoked, expired or lacks the role. Fatal."""


class MazeDNSConflict(MazeDNSError):
    """409 — another owner (a manual row, another source) holds that name."""


class MazeDNSTooOld(MazeDNSError):
    """The server has no rewrite ownership (MazeDNS#38). Fatal: writing to it
    could overwrite manual rewrites."""


class MazeDNSClient:
    def __init__(
        self,
        base_url: str,
        token: str,
        verify_tls: bool = True,
        timeout: float = 30.0,
    ) -> None:
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
            verify=verify_tls,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "MazeDNSClient":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict] = None,
        json: Optional[dict] = None,
    ) -> Any:
        resp = self._http.request(method, path, params=params, json=json)
        if resp.status_code in (401, 403):
            raise MazeDNSAuthError(
                f"MazeDNS rejected the token ({resp.status_code}) on "
                f"{method} {path}: {_safe_detail(resp)}. The token must be "
                f"valid and have the admin role."
            )
        if resp.status_code == 409:
            raise MazeDNSConflict(_safe_detail(resp))
        if resp.status_code >= 400:
            raise MazeDNSError(
                f"MazeDNS {method} {path} failed: HTTP {resp.status_code} "
                f"{_safe_detail(resp)}"
            )
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json()

    def me(self) -> dict:
        """Who the token acts as: `role` is `admin` or `readonly`."""
        return self._request("GET", "/api/auth/me")

    def list_rewrites(self) -> list[dict]:
        """EVERY rewrite: the reconcile needs its own rows AND the others',
        to tell a name already taken before it POSTs."""
        rows = self._request("GET", "/api/rewrites") or []
        if any("source" not in r for r in rows):
            raise MazeDNSTooOld(
                "this MazeDNS has no rewrite ownership (rows carry no "
                "'source'): upgrade it to a release with "
                "amaze-labs/MazeDNS#38 — writing to it could overwrite "
                "manual rewrites"
            )
        return rows

    def create_rewrite(
        self, domain: str, rrtype: str, value: str, source: str, external_id: str
    ) -> dict:
        return self._request("POST", "/api/rewrites", json={
            "domain": domain, "rrtype": rrtype, "value": value,
            "scope_type": "all", "scope_values": [],
            "source": source, "external_id": external_id,
        })

    def update_rewrite(
        self, rewrite_id: int, value: str, enabled: bool, source: str
    ) -> dict:
        # PUT replaces every field: `enabled` is passed back as found, so a
        # row someone switched off in the console stays off.
        return self._request("PUT", f"/api/rewrites/{rewrite_id}", json={
            "value": value, "enabled": enabled,
            "scope_type": "all", "scope_values": [],
            "source": source,
        })

    def delete_rewrite(self, rewrite_id: int, source: str) -> None:
        self._request("DELETE", f"/api/rewrites/{rewrite_id}",
                      params={"source": source})


def _safe_detail(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return resp.text[:200]
    if isinstance(body, dict) and "error" in body:
        return str(body["error"])[:300]
    return str(body)[:300]

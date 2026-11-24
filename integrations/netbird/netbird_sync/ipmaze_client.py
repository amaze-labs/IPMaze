"""httpx client for the IPMaze API.

Auth: `Authorization: Bearer <token>` (a per-user `ipmz_` or a tenant
service-account `ipmzt_` token) plus an optional `X-Tenant-ID` header for user
tokens. A 401/403 is treated as FATAL — the integration cannot run without a
token that has write access — and surfaced as IPMazeAuthError so the caller
exits with a clear message rather than silently no-op'ing.

Covers what the reconcile needs: sites (read-only — this integration never
creates one), networks, hosts, interfaces, and the overlay trio
(overlays / members / routes). List endpoints accept `external_source` where
IPMaze offers it, so the sync mostly sees only the rows it owns; the overlay
endpoints have no such filter, so ownership is checked client-side.
"""
from __future__ import annotations

from typing import Any, Optional

import httpx

from .logging_config import get_logger

log = get_logger("ipmaze")


class IPMazeError(Exception):
    """Any non-success response from the IPMaze API. `status` and `code`
    (core's stable error code, #332) let a caller react to one refusal."""

    def __init__(
        self, message: str, status: Optional[int] = None, code: Optional[str] = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


class IPMazeAuthError(IPMazeError):
    """401/403 — the token is missing, wrong, or lacks write access. Fatal."""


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

    # ---- core request ----

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict] = None,
        json: Optional[dict] = None,
        auth_required: bool = True,
    ) -> Any:
        resp = self._http.request(method, path, params=params, json=json)
        if auth_required and resp.status_code in (401, 403):
            raise IPMazeAuthError(
                f"IPMaze rejected the token ({resp.status_code}) on "
                f"{method} {path}. The token must be valid and have write "
                f"access (a tenant 'viewer' token is read-only)."
            )
        if resp.status_code >= 400:
            raise IPMazeError(
                f"IPMaze {method} {path} failed: HTTP {resp.status_code} "
                f"{_safe_detail(resp)}",
                status=resp.status_code,
                code=_error_code(resp),
            )
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json()

    # ---- health / version (probe connectivity) ----

    def health(self) -> Any:
        return self._request("GET", "/health", auth_required=False)

    def version(self) -> Any:
        return self._request("GET", "/api/version", auth_required=False)

    # ---- sites (READ ONLY — a missing Site is never invented) ----

    def list_sites(self) -> list[dict]:
        return self._request("GET", "/api/sites")

    # ---- networks ----

    def list_networks(self, external_source: Optional[str] = None) -> list[dict]:
        return self._request("GET", "/api/networks", params=_es(external_source))

    def create_network(self, payload: dict) -> dict:
        return self._request("POST", "/api/networks", json=payload)

    def delete_network(self, network_id: str) -> None:
        self._request("DELETE", f"/api/networks/{network_id}")

    # ---- hosts ----

    def list_hosts(self, external_source: Optional[str] = None) -> list[dict]:
        return self._request("GET", "/api/hosts", params=_es(external_source))

    def create_host(self, payload: dict) -> dict:
        return self._request("POST", "/api/hosts", json=payload)

    def update_host(self, host_id: str, payload: dict) -> dict:
        return self._request("PUT", f"/api/hosts/{host_id}", json=payload)

    def delete_host(self, host_id: str) -> None:
        self._request("DELETE", f"/api/hosts/{host_id}")

    # ---- appliances (read only: a gateway running NetBird is one, #401) ----

    def list_appliances(self) -> list[dict]:
        return self._request("GET", "/api/appliances")

    # ---- interfaces (no external_source column; matched by host + name) ----

    def list_interfaces(self) -> list[dict]:
        return self._request("GET", "/api/interfaces")

    def create_interface(self, payload: dict) -> dict:
        return self._request("POST", "/api/interfaces", json=payload)

    def update_interface(self, interface_id: str, payload: dict) -> dict:
        return self._request(
            "PUT", f"/api/interfaces/{interface_id}", json=payload
        )

    def delete_interface(self, interface_id: str) -> None:
        self._request("DELETE", f"/api/interfaces/{interface_id}")

    # ---- overlays ----

    def list_overlays(self, provider: Optional[str] = None) -> list[dict]:
        params = {"provider": provider} if provider else None
        return self._request("GET", "/api/overlays", params=params)

    def create_overlay(self, payload: dict) -> dict:
        return self._request("POST", "/api/overlays", json=payload)

    def update_overlay(self, overlay_id: str, payload: dict) -> dict:
        return self._request("PUT", f"/api/overlays/{overlay_id}", json=payload)

    def delete_overlay(self, overlay_id: str) -> None:
        self._request("DELETE", f"/api/overlays/{overlay_id}")

    # ---- overlay members ----

    def list_members(self, overlay_id: str) -> list[dict]:
        return self._request("GET", f"/api/overlays/{overlay_id}/members")

    def create_member(self, overlay_id: str, payload: dict) -> dict:
        return self._request(
            "POST", f"/api/overlays/{overlay_id}/members", json=payload
        )

    def update_member(self, overlay_id: str, member_id: str, payload: dict) -> dict:
        return self._request(
            "PUT", f"/api/overlays/{overlay_id}/members/{member_id}", json=payload
        )

    def delete_member(self, overlay_id: str, member_id: str) -> None:
        self._request("DELETE", f"/api/overlays/{overlay_id}/members/{member_id}")

    # ---- overlay routes ----

    def list_routes(self, overlay_id: str) -> list[dict]:
        return self._request("GET", f"/api/overlays/{overlay_id}/routes")

    def create_route(self, overlay_id: str, payload: dict) -> dict:
        return self._request(
            "POST", f"/api/overlays/{overlay_id}/routes", json=payload
        )

    def update_route(self, overlay_id: str, route_id: str, payload: dict) -> dict:
        return self._request(
            "PUT", f"/api/overlays/{overlay_id}/routes/{route_id}", json=payload
        )

    def delete_route(self, overlay_id: str, route_id: str) -> None:
        self._request("DELETE", f"/api/overlays/{overlay_id}/routes/{route_id}")


def _es(external_source: Optional[str]) -> Optional[dict]:
    return {"external_source": external_source} if external_source else None


def _error_code(resp: httpx.Response) -> Optional[str]:
    """Core's `code` from an error body, when there is one."""
    try:
        body = resp.json()
    except ValueError:
        return None
    if isinstance(body, dict) and isinstance(body.get("code"), str):
        return body["code"]
    return None


def _safe_detail(resp: httpx.Response) -> str:
    """Best-effort FastAPI `detail` extraction for error messages."""
    try:
        body = resp.json()
    except ValueError:
        return ""
    if isinstance(body, dict) and isinstance(body.get("detail"), str):
        return f"- {body['detail']}"
    return ""

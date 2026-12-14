"""httpx client for the IPMaze API.

Auth: `Authorization: Bearer <token>` (a per-user `ipmz_` or a tenant
service-account `ipmzt_` token) plus an optional `X-Tenant-ID` header for user
tokens. A 401/403 is treated as FATAL — the integration cannot run without a
token that has write access — and surfaced as IPMazeAuthError so the caller
exits with a clear message rather than silently no-op'ing.

Covers the CRUD the (future) reconcile needs: networks, hosts, interfaces,
appliances and appliance ports. List endpoints accept `external_source` so the
sync only ever sees the rows it owns.
"""
from __future__ import annotations

from typing import Any, Optional

import httpx

from .logging_config import get_logger

log = get_logger("ipmaze")


class IPMazeError(Exception):
    """Any non-success response from the IPMaze API."""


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
                f"{_safe_detail(resp)}"
            )
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json()

    # ---- health / version (probe connectivity) ----

    def health(self) -> Any:
        return self._request("GET", "/health", auth_required=False)

    def version(self) -> Any:
        return self._request("GET", "/api/version", auth_required=False)

    # ---- networks ----

    def list_networks(self, external_source: Optional[str] = None) -> list[dict]:
        return self._request("GET", "/api/networks", params=_es(external_source))

    def create_network(self, payload: dict) -> dict:
        return self._request("POST", "/api/networks", json=payload)

    def update_network(self, network_id: str, payload: dict) -> dict:
        return self._request("PUT", f"/api/networks/{network_id}", json=payload)

    def delete_network(self, network_id: str) -> None:
        self._request("DELETE", f"/api/networks/{network_id}")

    def list_network_addresses(self, network_id: str) -> list[dict]:
        """Every allocated address of one network, with its owner's kind
        (host / vip / appliance / reservation / ...)."""
        return self._request("GET", f"/api/networks/{network_id}/addresses")

    # ---- hosts ----

    def list_hosts(self, external_source: Optional[str] = None) -> list[dict]:
        return self._request("GET", "/api/hosts", params=_es(external_source))

    def create_host(self, payload: dict) -> dict:
        return self._request("POST", "/api/hosts", json=payload)

    def update_host(self, host_id: str, payload: dict) -> dict:
        return self._request("PUT", f"/api/hosts/{host_id}", json=payload)

    def delete_host(self, host_id: str) -> None:
        self._request("DELETE", f"/api/hosts/{host_id}")

    # ---- interfaces (no external_source column; filtered via their host) ----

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

    # ---- appliances ----

    def list_appliances(
        self, external_source: Optional[str] = None
    ) -> list[dict]:
        return self._request("GET", "/api/appliances", params=_es(external_source))

    def create_appliance(self, payload: dict) -> dict:
        return self._request("POST", "/api/appliances", json=payload)

    def update_appliance(self, appliance_id: str, payload: dict) -> dict:
        return self._request(
            "PUT", f"/api/appliances/{appliance_id}", json=payload
        )

    def delete_appliance(self, appliance_id: str) -> None:
        self._request("DELETE", f"/api/appliances/{appliance_id}")

    # ---- appliance ports ----

    def list_ports(self, appliance_id: str) -> list[dict]:
        return self._request("GET", f"/api/appliances/{appliance_id}/ports")

    def create_port(self, appliance_id: str, payload: dict) -> dict:
        return self._request(
            "POST", f"/api/appliances/{appliance_id}/ports", json=payload
        )

    def update_port(self, appliance_id: str, port_id: str, payload: dict) -> dict:
        return self._request(
            "PUT",
            f"/api/appliances/{appliance_id}/ports/{port_id}",
            json=payload,
        )

    def delete_port(self, appliance_id: str, port_id: str) -> None:
        self._request(
            "DELETE", f"/api/appliances/{appliance_id}/ports/{port_id}"
        )

    # ---- appliance links (cabling) ----

    def link_port_to_interface(
        self, appliance_id: str, port_id: str, interface_id: str
    ) -> bool:
        """Cable a switch port to a host interface. Returns True if a link was
        created, False if the endpoint was already cabled (HTTP 409) — which we
        treat as "already in the desired state", not an error."""
        resp = self._http.post(
            f"/api/appliances/{appliance_id}/ports/{port_id}/link",
            json={"peer_interface_id": interface_id},
        )
        if resp.status_code in (401, 403):
            raise IPMazeAuthError(
                f"IPMaze rejected the token ({resp.status_code}) creating a "
                f"link. The token must have write access."
            )
        if resp.status_code == 409:
            return False
        if resp.status_code >= 400:
            raise IPMazeError(
                f"IPMaze link create failed: HTTP {resp.status_code} "
                f"{_safe_detail(resp)}"
            )
        return True


def _es(external_source: Optional[str]) -> Optional[dict]:
    return {"external_source": external_source} if external_source else None


def _safe_detail(resp: httpx.Response) -> str:
    """Best-effort FastAPI `detail` extraction for error messages."""
    try:
        body = resp.json()
    except ValueError:
        return ""
    if isinstance(body, dict) and isinstance(body.get("detail"), str):
        return f"- {body['detail']}"
    return ""

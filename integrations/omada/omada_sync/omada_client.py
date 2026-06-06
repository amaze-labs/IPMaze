"""TP-Link Omada Open API (v5.x) client.

Implements the OFFICIAL Omada Open API surface — no controller-internal
(`/api/v2/...`) paths are used:

  Authorization (client_credentials grant):
    POST {base}/openapi/authorize/token?grant_type=client_credentials
      body: {"omadacId", "client_id", "client_secret"}
    POST {base}/openapi/authorize/token?grant_type=refresh_token
      query: client_id, client_secret, refresh_token
    → result: {accessToken, tokenType, expiresIn, refreshToken}
    Authenticated requests carry the header  Authorization: AccessToken=<token>

  Resources (all under /openapi/v1/{omadacId}):
    GET .../sites                              — site list (grid, paginated)
    GET .../sites/{siteId}/lan-networks        — LAN/VLAN networks
    GET .../sites/{siteId}/devices             — adopted devices
    GET .../sites/{siteId}/clients             — connected clients (grid)

Every Open API response is an envelope:
    {"errorCode": 0, "msg": "Success.", "result": <payload>}
errorCode 0 means success; anything else raises OmadaError(msg). Grid payloads
are {"totalRows", "currentPage", "currentSize", "data": [...]}.

NOTE: the Open API resource surface varies slightly across controller
versions. Field names are mapped via aliases with `extra="ignore"`, so unknown
or renamed fields are dropped rather than crashing — confirm exact shapes
against your controller's `/openapi` Swagger when wiring up reconcile.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Optional

import httpx
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from tenacity import (
    retry,
    retry_if_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from .logging_config import get_logger

log = get_logger("omada")

# Re-auth this many seconds BEFORE the controller-reported expiry, to avoid
# racing a token that expires mid-request.
_TOKEN_SKEW_SECONDS = 60
_PAGE_SIZE = 100


class OmadaError(Exception):
    """Any Omada Open API failure: transport, non-zero errorCode, or a
    malformed envelope."""


# ---------------------------------------------------------------------
# Typed models (subset of the Open API payloads we care about)
# ---------------------------------------------------------------------

class OmadaSite(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    site_id: str = Field(alias="siteId")
    name: str = Field(alias="name")


class OmadaNetwork(BaseModel):
    """A LAN/VLAN network (interface/VLAN) on the site."""
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    id: Optional[str] = Field(default=None, alias="id")
    name: Optional[str] = Field(default=None, alias="name")
    vlan: Optional[int] = Field(default=None, alias="vlan")
    # Controller exposes the subnet as gateway IP + mask in various shapes;
    # keep the raw bits and let the (future) mapper normalize to CIDR.
    gateway_ip: Optional[str] = Field(default=None, alias="gatewayIp")
    subnet_mask: Optional[str] = Field(default=None, alias="subnetMask")
    # Some firmwares return a ready-made "ip/prefix" string.
    subnet: Optional[str] = Field(default=None, alias="subnet")
    dhcp_enabled: Optional[bool] = Field(default=None, alias="dhcpEnable")
    # DHCP pool / DNS — surfaced "where available"; field names vary by
    # firmware, so accept the common spellings and ignore the rest.
    dhcp_start: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices("dhcpRangeStart", "startIp", "dhcpStart"),
    )
    dhcp_end: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices("dhcpRangeEnd", "endIp", "dhcpEnd"),
    )
    # Controllers return DNS as a list, a comma string, or dns1/dns2 fields;
    # the mapper normalizes whatever lands here.
    dhcp_dns: Optional[Any] = Field(
        default=None,
        validation_alias=AliasChoices("dhcpDns", "dns", "dnsServer"),
    )


class OmadaDevicePort(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    port: Optional[int] = Field(default=None, alias="port")
    name: Optional[str] = Field(default=None, alias="name")
    # Negotiated/profile speed; controller encodes this as an enum int.
    speed: Optional[int] = Field(default=None, alias="speed")
    poe: Optional[bool] = Field(default=None, alias="poe")


class OmadaDevice(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    mac: Optional[str] = Field(default=None, alias="mac")
    name: Optional[str] = Field(default=None, alias="name")
    model: Optional[str] = Field(default=None, alias="model")
    # "gateway" | "switch" | "ap" (controller string).
    type: Optional[str] = Field(default=None, alias="type")
    ip: Optional[str] = Field(default=None, alias="ip")
    ports: list[OmadaDevicePort] = Field(default_factory=list, alias="ports")


class OmadaClient(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    mac: Optional[str] = Field(default=None, alias="mac")
    name: Optional[str] = Field(default=None, alias="name")
    host_name: Optional[str] = Field(default=None, alias="hostName")
    ip: Optional[str] = Field(default=None, alias="ip")
    vlan: Optional[int] = Field(default=None, alias="vid")
    network_name: Optional[str] = Field(default=None, alias="networkName")
    # True when connected over Wi-Fi; controller exposes `wireless`.
    wireless: Optional[bool] = Field(default=None, alias="wireless")
    # OPTIONAL client→switch-port topology. Present only for some wired
    # clients on some firmwares; used best-effort to cable a host interface
    # to the switch port. Absent → we never fabricate a link.
    switch_mac: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices("switchMac", "uplinkDeviceMac"),
    )
    switch_port: Optional[int] = Field(
        default=None,
        validation_alias=AliasChoices("switchPort", "port"),
    )


# ---------------------------------------------------------------------
# Client
# ---------------------------------------------------------------------

class OmadaClientApi:
    """Thread-safe-ish (single background loop) Open API client with automatic
    access-token acquisition + refresh."""

    def __init__(
        self,
        base_url: str,
        client_id: str,
        client_secret: str,
        omadac_id: str,
        verify_tls: bool = True,
        timeout: float = 30.0,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._client_id = client_id
        self._client_secret = client_secret
        self._omadac_id = omadac_id
        self._http = httpx.Client(
            base_url=self._base_url, verify=verify_tls, timeout=timeout
        )
        self._lock = threading.Lock()
        self._access_token: Optional[str] = None
        self._refresh_token: Optional[str] = None
        self._expires_at: float = 0.0

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "OmadaClientApi":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # ---- token lifecycle ----

    def authenticate(self) -> None:
        """Acquire a fresh access token via the client_credentials grant."""
        body = {
            "omadacId": self._omadac_id,
            "client_id": self._client_id,
            "client_secret": self._client_secret,
        }
        result = self._token_request(
            params={"grant_type": "client_credentials"}, json=body
        )
        self._store_token(result)
        log.info("Omada Open API authenticated (token expires in %ss)",
                 result.get("expiresIn"))

    def _refresh(self) -> None:
        if not self._refresh_token:
            self.authenticate()
            return
        try:
            result = self._token_request(
                params={
                    "grant_type": "refresh_token",
                    "client_id": self._client_id,
                    "client_secret": self._client_secret,
                    "refresh_token": self._refresh_token,
                },
            )
            self._store_token(result)
            log.debug("Omada Open API token refreshed")
        except OmadaError:
            # Refresh tokens expire too; fall back to a full re-auth.
            log.warning("Omada token refresh failed; re-authenticating")
            self.authenticate()

    def _store_token(self, result: dict) -> None:
        with self._lock:
            self._access_token = result.get("accessToken")
            self._refresh_token = result.get("refreshToken") or self._refresh_token
            expires_in = int(result.get("expiresIn") or 7200)
            self._expires_at = time.monotonic() + expires_in - _TOKEN_SKEW_SECONDS
        if not self._access_token:
            raise OmadaError("token response did not contain an accessToken")

    def _ensure_token(self) -> str:
        with self._lock:
            token = self._access_token
            valid = token and time.monotonic() < self._expires_at
        if valid:
            return token  # type: ignore[return-value]
        # Outside the lock: refresh / authenticate (may do network I/O).
        if self._access_token:
            self._refresh()
        else:
            self.authenticate()
        return self._access_token  # type: ignore[return-value]

    @retry(
        retry=retry_if_exception_type(httpx.TransportError),
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=0.5, max=5),
        reraise=True,
    )
    def _token_request(
        self, params: dict, json: Optional[dict] = None
    ) -> dict:
        try:
            resp = self._http.post(
                "/openapi/authorize/token", params=params, json=json or {}
            )
        except httpx.TransportError:
            raise
        except httpx.HTTPError as exc:  # pragma: no cover - defensive
            raise OmadaError(f"token request failed: {exc}") from exc
        return _unwrap(resp)

    # ---- authenticated GET helpers ----

    @retry(
        retry=retry_if_exception_type(httpx.TransportError),
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=0.5, max=5),
        reraise=True,
    )
    def _get(self, path: str, params: Optional[dict] = None) -> Any:
        token = self._ensure_token()
        resp = self._http.get(
            path,
            params=params or {},
            headers={"Authorization": f"AccessToken={token}"},
        )
        if resp.status_code == 401:
            # Token rejected mid-flight — re-auth once and retry inline.
            self.authenticate()
            resp = self._http.get(
                path,
                params=params or {},
                headers={"Authorization": f"AccessToken={self._access_token}"},
            )
        return _unwrap(resp)

    def _get_paginated(self, path: str) -> list[dict]:
        """Drain a grid endpoint (totalRows / currentPage / data)."""
        rows: list[dict] = []
        page = 1
        while True:
            result = self._get(
                path, params={"page": page, "pageSize": _PAGE_SIZE}
            )
            if isinstance(result, list):
                # Some endpoints return a bare list (no grid envelope).
                rows.extend(result)
                break
            data = result.get("data") or []
            rows.extend(data)
            total = int(result.get("totalRows") or len(rows))
            if len(rows) >= total or not data:
                break
            page += 1
        return rows

    # ---- resources ----

    def _site_path(self, site_id: str, suffix: str = "") -> str:
        return f"/openapi/v1/{self._omadac_id}/sites/{site_id}{suffix}"

    def fetch_sites(self) -> list[OmadaSite]:
        rows = self._get_paginated(f"/openapi/v1/{self._omadac_id}/sites")
        return [OmadaSite.model_validate(r) for r in rows]

    def resolve_site_id(self, site_name: str) -> str:
        """Map the configured human site name to its Omada siteId.

        Accepts either the display name or the siteId itself (so an operator
        can paste whichever they have)."""
        sites = self.fetch_sites()
        for s in sites:
            if s.name == site_name or s.site_id == site_name:
                return s.site_id
        available = ", ".join(sorted(s.name for s in sites)) or "(none)"
        raise OmadaError(
            f"Omada site {site_name!r} not found. Available: {available}"
        )

    def fetch_networks(self, site_id: str) -> list[OmadaNetwork]:
        rows = self._get_paginated(self._site_path(site_id, "/lan-networks"))
        return [OmadaNetwork.model_validate(r) for r in rows]

    def fetch_devices(self, site_id: str) -> list[OmadaDevice]:
        rows = self._get_paginated(self._site_path(site_id, "/devices"))
        return [OmadaDevice.model_validate(r) for r in rows]

    def fetch_clients(self, site_id: str) -> list[OmadaClient]:
        rows = self._get_paginated(self._site_path(site_id, "/clients"))
        return [OmadaClient.model_validate(r) for r in rows]


def _unwrap(resp: httpx.Response) -> Any:
    """Validate the Open API envelope and return its `result`."""
    if resp.status_code >= 500:
        raise OmadaError(
            f"Omada returned HTTP {resp.status_code} for {resp.request.url}"
        )
    try:
        body = resp.json()
    except ValueError as exc:
        raise OmadaError(
            f"Omada returned non-JSON (HTTP {resp.status_code}) for "
            f"{resp.request.url}"
        ) from exc
    if not isinstance(body, dict) or "errorCode" not in body:
        raise OmadaError(f"unexpected Omada response shape: {body!r}")
    if body.get("errorCode") != 0:
        raise OmadaError(
            f"Omada error {body.get('errorCode')}: {body.get('msg')!r}"
        )
    return body.get("result")

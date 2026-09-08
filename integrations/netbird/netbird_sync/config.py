"""Configuration — everything from the environment, fail-fast on anything
missing or malformed.

Mirrors the omada sidecar's contract: required vars have no defaults and a
missing one aborts startup with a single message listing *all* problems, so an
operator fixes the whole set in one pass instead of one-at-a-time.

Unlike omada there is no IPMAZE_SITE_ID: a NetBird account spans every
location, so this integration is account-wide and resolves a Site per route
from NetBird's own labels (see mapping.resolve_site).
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from ipaddress import IPv4Network
from typing import Mapping, Optional

# Accepted IPMaze token prefixes: per-user static (`ipmz_`) or tenant
# service-account (`ipmzt_`). Anything else is a configuration error.
_TOKEN_PREFIXES = ("ipmz_", "ipmzt_")

# IPMaze NAME_MAX — an interface name cannot exceed it.
_NAME_MAX = 120


class ConfigError(Exception):
    """Raised when the environment is missing or malformed. The message is
    operator-facing and lists every problem found, not just the first."""


@dataclass(frozen=True)
class Config:
    # ---- Required ----
    ipmaze_url: str
    ipmaze_token: str
    netbird_token: str
    # ---- Optional ----
    netbird_api_url: str
    ipmaze_tenant_id: Optional[str]
    overlay_name: str
    external_source: str
    # The mesh Network's Site NAME and CIDR. All-or-nothing: with both set,
    # every server peer gets an interface carrying its overlay address; with
    # neither, the address goes on the member row instead.
    overlay_site: Optional[str]
    overlay_subnet: Optional[str]
    overlay_interface: str
    sync_user_devices: bool
    sync_interval_seconds: int
    sync_delete: bool
    dry_run: bool
    netbird_verify_tls: bool
    run_once: bool
    log_level: str

    @property
    def manages_overlay_network(self) -> bool:
        """True when this instance owns a Network for the mesh range, and can
        therefore put peer addresses on interfaces instead of member rows."""
        return self.overlay_site is not None and self.overlay_subnet is not None


def _get_bool(env: Mapping, name: str, default: bool, errors: list[str]) -> bool:
    raw = env.get(name)
    if raw is None or raw == "":
        return default
    val = str(raw).strip().lower()
    if val in ("true", "1", "yes", "on"):
        return True
    if val in ("false", "0", "no", "off"):
        return False
    errors.append(f"{name} must be a boolean (true/false), got {raw!r}")
    return default


def _get_int(
    env: Mapping, name: str, default: int, minimum: int, errors: list[str]
) -> int:
    raw = env.get(name)
    if raw is None or raw == "":
        return default
    try:
        val = int(str(raw).strip())
    except ValueError:
        errors.append(f"{name} must be an integer, got {raw!r}")
        return default
    if val < minimum:
        errors.append(f"{name} must be >= {minimum}, got {val}")
        return default
    return val


def load_config(environ: Optional[Mapping] = None) -> Config:
    """Build a Config from the environment (or a supplied mapping for tests).

    Collects *all* validation errors before raising, so a misconfigured
    deployment gets the full punch list in one ConfigError."""
    env: Mapping = os.environ if environ is None else environ
    errors: list[str] = []

    def required(name: str) -> str:
        v = (env.get(name) or "").strip()
        if not v:
            errors.append(f"{name} is required")
        return v

    ipmaze_url = required("IPMAZE_URL").rstrip("/")
    ipmaze_token = required("IPMAZE_TOKEN")
    netbird_token = required("NETBIRD_TOKEN")

    netbird_api_url = (
        env.get("NETBIRD_API_URL") or "https://api.netbird.io"
    ).strip().rstrip("/")

    # Token prefix sanity (only when one was supplied).
    if ipmaze_token and not ipmaze_token.startswith(_TOKEN_PREFIXES):
        errors.append(
            "IPMAZE_TOKEN must be an IPMaze API token starting with "
            "'ipmz_' (per-user) or 'ipmzt_' (tenant service account)"
        )

    tenant_raw = (env.get("IPMAZE_TENANT_ID") or "").strip()
    ipmaze_tenant_id = tenant_raw or None
    # A tenant service-account token is already bound to its tenant; sending
    # X-Tenant-ID with it is redundant and a sign of a copy-paste mistake.
    if ipmaze_tenant_id and ipmaze_token.startswith("ipmzt_"):
        errors.append(
            "IPMAZE_TENANT_ID must NOT be set with an 'ipmzt_' tenant token "
            "(the token already names its tenant). Use it only with 'ipmz_' "
            "user tokens."
        )

    overlay_name = (env.get("OVERLAY_NAME") or "netbird").strip() or "netbird"
    if len(overlay_name) > _NAME_MAX:
        errors.append(f"OVERLAY_NAME must be <= {_NAME_MAX} characters")

    external_source = (env.get("EXTERNAL_SOURCE") or "netbird").strip() or "netbird"
    if len(external_source) > 32:
        errors.append("EXTERNAL_SOURCE must be <= 32 characters")

    overlay_site = (env.get("NETBIRD_OVERLAY_SITE") or "").strip() or None
    overlay_subnet = (env.get("NETBIRD_OVERLAY_SUBNET") or "").strip() or None
    # All-or-nothing. Half the pair cannot produce an interface, and silently
    # degrading to the member-row fallback would hide the typo.
    if (overlay_site is None) != (overlay_subnet is None):
        errors.append(
            "NETBIRD_OVERLAY_SITE and NETBIRD_OVERLAY_SUBNET must both be set "
            "or both be unset (set both to record peer addresses on a "
            f"'{env.get('NETBIRD_OVERLAY_INTERFACE') or 'wt0'}' interface; "
            "unset both to keep them on the overlay member rows)"
        )
    if overlay_subnet is not None:
        try:
            overlay_subnet = str(IPv4Network(overlay_subnet, strict=False))
        except ValueError:
            errors.append(
                f"NETBIRD_OVERLAY_SUBNET must be a valid IPv4 CIDR, got "
                f"{overlay_subnet!r}"
            )

    overlay_interface = (
        env.get("NETBIRD_OVERLAY_INTERFACE") or "wt0"
    ).strip() or "wt0"
    if len(overlay_interface) > _NAME_MAX:
        errors.append(
            f"NETBIRD_OVERLAY_INTERFACE must be <= {_NAME_MAX} characters"
        )

    sync_user_devices = _get_bool(env, "NETBIRD_SYNC_USER_DEVICES", True, errors)
    sync_interval_seconds = _get_int(env, "SYNC_INTERVAL_SECONDS", 300, 60, errors)
    sync_delete = _get_bool(env, "SYNC_DELETE", True, errors)
    dry_run = _get_bool(env, "DRY_RUN", False, errors)
    netbird_verify_tls = _get_bool(env, "NETBIRD_VERIFY_TLS", True, errors)
    run_once = _get_bool(env, "RUN_ONCE", False, errors)
    log_level = (env.get("LOG_LEVEL") or "INFO").strip() or "INFO"

    if errors:
        raise ConfigError("Invalid configuration:\n  - " + "\n  - ".join(errors))

    return Config(
        ipmaze_url=ipmaze_url,
        ipmaze_token=ipmaze_token,
        netbird_token=netbird_token,
        netbird_api_url=netbird_api_url,
        ipmaze_tenant_id=ipmaze_tenant_id,
        overlay_name=overlay_name,
        external_source=external_source,
        overlay_site=overlay_site,
        overlay_subnet=overlay_subnet,
        overlay_interface=overlay_interface,
        sync_user_devices=sync_user_devices,
        sync_interval_seconds=sync_interval_seconds,
        sync_delete=sync_delete,
        dry_run=dry_run,
        netbird_verify_tls=netbird_verify_tls,
        run_once=run_once,
        log_level=log_level,
    )

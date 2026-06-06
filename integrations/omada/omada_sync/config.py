"""Configuration — everything from the environment, fail-fast on anything
missing or malformed.

Mirrors the speedtest agent's contract: required vars have no defaults and a
missing one aborts startup with a single message listing *all* problems, so an
operator fixes the whole set in one pass instead of one-at-a-time.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping, Optional

# Accepted IPMaze token prefixes: per-user static (`ipmz_`) or tenant
# service-account (`ipmzt_`). Anything else is a configuration error.
_TOKEN_PREFIXES = ("ipmz_", "ipmzt_")


class ConfigError(Exception):
    """Raised when the environment is missing or malformed. The message is
    operator-facing and lists every problem found, not just the first."""


@dataclass(frozen=True)
class Config:
    # ---- Required ----
    ipmaze_url: str
    ipmaze_site_id: str
    ipmaze_token: str
    omada_base_url: str
    omada_client_id: str
    omada_client_secret: str
    omadac_id: str
    omada_site: str
    # ---- Optional ----
    ipmaze_tenant_id: Optional[str]
    sync_interval_seconds: int
    sync_delete: bool
    dry_run: bool
    external_source: str
    omada_verify_tls: bool
    run_once: bool
    log_level: str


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
    ipmaze_site_id = required("IPMAZE_SITE_ID")
    ipmaze_token = required("IPMAZE_TOKEN")
    omada_base_url = required("OMADA_BASE_URL").rstrip("/")
    omada_client_id = required("OMADA_CLIENT_ID")
    omada_client_secret = required("OMADA_CLIENT_SECRET")
    omadac_id = required("OMADAC_ID")
    omada_site = required("OMADA_SITE")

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

    sync_interval_seconds = _get_int(env, "SYNC_INTERVAL_SECONDS", 300, 60, errors)
    sync_delete = _get_bool(env, "SYNC_DELETE", True, errors)
    dry_run = _get_bool(env, "DRY_RUN", False, errors)
    external_source = (env.get("EXTERNAL_SOURCE") or "omada").strip() or "omada"
    if len(external_source) > 32:
        errors.append("EXTERNAL_SOURCE must be <= 32 characters")
    omada_verify_tls = _get_bool(env, "OMADA_VERIFY_TLS", True, errors)
    run_once = _get_bool(env, "RUN_ONCE", False, errors)
    log_level = (env.get("LOG_LEVEL") or "INFO").strip() or "INFO"

    if errors:
        raise ConfigError("Invalid configuration:\n  - " + "\n  - ".join(errors))

    return Config(
        ipmaze_url=ipmaze_url,
        ipmaze_site_id=ipmaze_site_id,
        ipmaze_token=ipmaze_token,
        omada_base_url=omada_base_url,
        omada_client_id=omada_client_id,
        omada_client_secret=omada_client_secret,
        omadac_id=omadac_id,
        omada_site=omada_site,
        ipmaze_tenant_id=ipmaze_tenant_id,
        sync_interval_seconds=sync_interval_seconds,
        sync_delete=sync_delete,
        dry_run=dry_run,
        external_source=external_source,
        omada_verify_tls=omada_verify_tls,
        run_once=run_once,
        log_level=log_level,
    )

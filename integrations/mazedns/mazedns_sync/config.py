"""Configuration — everything from the environment, fail-fast on anything
missing or malformed.

Same contract as the other integrations: required vars have no defaults and a
missing one aborts startup with a single message listing *all* problems, so an
operator fixes the whole set in one pass instead of one at a time.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Mapping, Optional

from .naming import valid_domain

# Accepted IPMaze token prefixes: per-user static (`ipmz_`) or tenant
# service-account (`ipmzt_`). Anything else is a configuration error.
_IPMAZE_TOKEN_PREFIXES = ("ipmz_", "ipmzt_")
_MAZEDNS_TOKEN_PREFIX = "mzd_"
# MazeDNS's own rule for a rewrite `source`.
_SOURCE_RE = re.compile(r"^[a-z0-9-]{1,32}$")


class ConfigError(Exception):
    """Raised when the environment is missing or malformed. The message is
    operator-facing and lists every problem found, not just the first."""


@dataclass(frozen=True)
class Config:
    # ---- Required ----
    ipmaze_url: str
    ipmaze_token: str
    mazedns_url: str
    mazedns_token: str
    domain: str
    label: str
    # ---- Optional ----
    ipmaze_tenant_id: Optional[str]
    appliances: bool
    vips: bool
    source: str
    mazedns_verify_tls: bool
    sync_interval_seconds: int
    dry_run: bool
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
    ipmaze_token = required("IPMAZE_TOKEN")
    mazedns_url = required("MAZEDNS_URL").rstrip("/")
    mazedns_token = required("MAZEDNS_TOKEN")
    domain = required("MAZEDNS_DOMAIN").lower().rstrip(".")
    label = required("MAZEDNS_LABEL")

    if ipmaze_token and not ipmaze_token.startswith(_IPMAZE_TOKEN_PREFIXES):
        errors.append(
            "IPMAZE_TOKEN must be an IPMaze API token starting with "
            "'ipmz_' (per-user) or 'ipmzt_' (tenant service account)"
        )
    if mazedns_token and not mazedns_token.startswith(_MAZEDNS_TOKEN_PREFIX):
        errors.append("MAZEDNS_TOKEN must be a MazeDNS API token starting with 'mzd_'")
    if domain and not valid_domain(domain):
        errors.append(
            f"MAZEDNS_DOMAIN {domain!r} is not a valid DNS domain "
            "(dot-separated labels of a-z, 0-9 and '-')"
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

    appliances = _get_bool(env, "MAZEDNS_APPLIANCES", True, errors)
    vips = _get_bool(env, "MAZEDNS_VIPS", True, errors)
    source = (env.get("MAZEDNS_SOURCE") or "ipmaze").strip() or "ipmaze"
    if not _SOURCE_RE.match(source):
        errors.append(
            "MAZEDNS_SOURCE must be 1-32 characters of a-z, 0-9 and '-'"
        )
    mazedns_verify_tls = _get_bool(env, "MAZEDNS_VERIFY_TLS", True, errors)
    sync_interval_seconds = _get_int(env, "SYNC_INTERVAL_SECONDS", 300, 60, errors)
    dry_run = _get_bool(env, "DRY_RUN", False, errors)
    run_once = _get_bool(env, "RUN_ONCE", False, errors)
    log_level = (env.get("LOG_LEVEL") or "INFO").strip() or "INFO"

    if errors:
        raise ConfigError("Invalid configuration:\n  - " + "\n  - ".join(errors))

    return Config(
        ipmaze_url=ipmaze_url,
        ipmaze_token=ipmaze_token,
        mazedns_url=mazedns_url,
        mazedns_token=mazedns_token,
        domain=domain,
        label=label,
        ipmaze_tenant_id=ipmaze_tenant_id,
        appliances=appliances,
        vips=vips,
        source=source,
        mazedns_verify_tls=mazedns_verify_tls,
        sync_interval_seconds=sync_interval_seconds,
        dry_run=dry_run,
        run_once=run_once,
        log_level=log_level,
    )

"""Entry point: `python -m omada_sync`.

Currently only the scaffold + clients exist (no mapping/reconcile yet). Two
modes:

  --check   Validate configuration, then authenticate to BOTH Omada (acquire
            an access token + resolve the configured site) and IPMaze (probe
            /health and a scoped list to prove the token has access). Exits 0
            on success, non-zero otherwise. Ideal for a container healthcheck
            or a pre-flight before enabling the sync.

  (default) Reconcile loop — NOT IMPLEMENTED in this scaffold. Prints a notice
            and exits 0 so a misconfigured deploy is obvious without crash-
            looping.

Exit codes: 0 ok · 1 runtime/auth failure · 2 configuration error.
"""
from __future__ import annotations

import argparse
import sys

import httpx

from .config import Config, ConfigError, load_config
from .ipmaze_client import IPMazeAuthError, IPMazeClient, IPMazeError
from .logging_config import configure_logging, get_logger
from .omada_client import OmadaClientApi, OmadaError

log = get_logger("main")


def _check(cfg: Config) -> int:
    """Validate live connectivity + auth to both ends. Returns an exit code."""
    ok = True

    # ---- Omada ----
    try:
        with OmadaClientApi(
            base_url=cfg.omada_base_url,
            client_id=cfg.omada_client_id,
            client_secret=cfg.omada_client_secret,
            omadac_id=cfg.omadac_id,
            verify_tls=cfg.omada_verify_tls,
        ) as omada:
            omada.authenticate()
            site_id = omada.resolve_site_id(cfg.omada_site)
            log.info("Omada OK — site %r → siteId %s", cfg.omada_site, site_id)
    except OmadaError as exc:
        log.error("Omada check FAILED: %s", exc)
        ok = False
    except httpx.HTTPError as exc:
        log.error("Omada check FAILED (cannot reach %s): %s",
                  cfg.omada_base_url, exc)
        ok = False
    except Exception as exc:  # noqa: BLE001 - surface anything as a check failure
        log.error("Omada check FAILED (unexpected): %s", exc)
        ok = False

    # ---- IPMaze ----
    try:
        with IPMazeClient(
            base_url=cfg.ipmaze_url,
            token=cfg.ipmaze_token,
            tenant_id=cfg.ipmaze_tenant_id,
        ) as ipmaze:
            ipmaze.health()
            version = ipmaze.version()
            # A scoped list proves the token is accepted AND in-scope. (Read
            # is enough to validate auth; write access is asserted in the
            # README requirements and exercised once reconcile lands.)
            nets = ipmaze.list_networks(external_source=cfg.external_source)
            log.info(
                "IPMaze OK — version=%s, %d %r-owned network(s) visible",
                (version or {}).get("version") if isinstance(version, dict) else version,
                len(nets or []),
                cfg.external_source,
            )
    except IPMazeAuthError as exc:
        log.error("IPMaze auth FAILED: %s", exc)
        ok = False
    except IPMazeError as exc:
        log.error("IPMaze check FAILED: %s", exc)
        ok = False
    except httpx.HTTPError as exc:
        log.error("IPMaze check FAILED (cannot reach %s): %s",
                  cfg.ipmaze_url, exc)
        ok = False
    except Exception as exc:  # noqa: BLE001
        log.error("IPMaze check FAILED (unexpected): %s", exc)
        ok = False

    if ok:
        log.info("Check passed: configuration valid, both endpoints reachable.")
        return 0
    log.error("Check failed — see errors above.")
    return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="omada_sync",
        description="Mirror a TP-Link Omada site into IPMaze (one per Site).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate config + authenticate to Omada and IPMaze, then exit.",
    )
    args = parser.parse_args(argv)

    # Configure logging at a sane default before config is parsed, then bump
    # to the configured level once we have it.
    configure_logging("INFO")

    try:
        cfg = load_config()
    except ConfigError as exc:
        log.error("%s", exc)
        return 2

    configure_logging(cfg.log_level)
    log.info(
        "omada_sync starting (dry_run=%s, delete=%s, interval=%ss, "
        "external_source=%r)",
        cfg.dry_run,
        cfg.sync_delete,
        cfg.sync_interval_seconds,
        cfg.external_source,
    )

    if args.check:
        return _check(cfg)

    log.warning(
        "Reconcile loop is not implemented in this scaffold. Run with "
        "--check to validate configuration and connectivity. Exiting."
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())

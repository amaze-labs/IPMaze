"""Entry point: `python -m omada_sync`.

Modes:

  --check   Validate configuration, then authenticate to BOTH Omada (acquire
            an access token + resolve the configured site) and IPMaze (probe
            /health and a scoped list to prove the token has access). Exits 0
            on success, non-zero otherwise. Ideal for a container healthcheck
            or a pre-flight before enabling the sync.

  (default) Full mirror loop: every SYNC_INTERVAL_SECONDS, read the Omada site
            and reconcile networks → appliances → hosts → links into IPMaze
            (idempotent, scoped to IPMAZE_SITE_ID, tagged EXTERNAL_SOURCE).
            With RUN_ONCE, run a single cycle and exit (cron / CronJob). A
            transient error logs and is retried next cycle — the loop never
            crashes; only a fatal auth error or config error exits non-zero.

Exit codes: 0 ok · 1 fatal runtime/auth failure · 2 configuration error.
"""
from __future__ import annotations

import argparse
import signal
import sys
import threading

import httpx

from .config import Config, ConfigError, load_config
from .ipmaze_client import IPMazeAuthError, IPMazeClient, IPMazeError
from .logging_config import configure_logging, get_logger
from .mapping import build_desired_state
from .omada_client import OmadaClientApi, OmadaError
from .reconcile import Reconciler

log = get_logger("main")

# Set by SIGTERM/SIGINT so `docker stop` interrupts the inter-cycle sleep.
_stop = threading.Event()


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


def run_cycle(cfg: Config) -> None:
    """One full read-Omada → reconcile-IPMaze pass. Raises on failure so the
    loop can decide whether it's fatal (auth) or transient (retry)."""
    with OmadaClientApi(
        base_url=cfg.omada_base_url,
        client_id=cfg.omada_client_id,
        client_secret=cfg.omada_client_secret,
        omadac_id=cfg.omadac_id,
        verify_tls=cfg.omada_verify_tls,
    ) as omada, IPMazeClient(
        base_url=cfg.ipmaze_url,
        token=cfg.ipmaze_token,
        tenant_id=cfg.ipmaze_tenant_id,
    ) as ipmaze:
        site_id = omada.resolve_site_id(cfg.omada_site)
        networks = omada.fetch_networks(site_id)
        devices = omada.fetch_devices(site_id)
        clients = omada.fetch_clients(site_id)
        log.info(
            "Read Omada site %s: %d networks, %d devices, %d clients",
            site_id, len(networks), len(devices), len(clients),
        )
        desired = build_desired_state(cfg, networks, devices, clients)
        summary = Reconciler(ipmaze, cfg).run(desired)
        verb = "planned (dry-run)" if cfg.dry_run else "applied"
        log.info("Sync %s — %s", verb, " | ".join(summary.as_lines()))


def run_loop(cfg: Config) -> int:
    """Run cycles until RUN_ONCE / SIGTERM.

    In loop mode a transient failure is logged and retried next interval (the
    process never crashes). In RUN_ONCE mode it exits non-zero so a cron /
    CronJob registers the failure and the next scheduled run is the retry. A
    fatal auth/config error always exits non-zero."""
    while not _stop.is_set():
        failed = False
        try:
            run_cycle(cfg)
        except (IPMazeAuthError, ConfigError) as exc:
            log.error("Fatal: %s", exc)
            return 1
        except (OmadaError, IPMazeError, httpx.HTTPError) as exc:
            log.warning("Sync cycle failed (will retry next interval): %s", exc)
            failed = True
        except Exception as exc:  # noqa: BLE001 - never crash the loop
            log.error("Sync cycle errored unexpectedly (will retry): %s", exc)
            failed = True

        if cfg.run_once:
            return 1 if failed else 0
        # Interruptible sleep so `docker stop` is prompt.
        if _stop.wait(timeout=cfg.sync_interval_seconds):
            break
    log.info("Stop requested — exiting.")
    return 0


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

    # Graceful shutdown: SIGTERM (docker stop) / SIGINT (Ctrl-C) wake the loop.
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, lambda *_: _stop.set())
        except (ValueError, OSError):  # pragma: no cover - non-main thread
            pass

    return run_loop(cfg)


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())

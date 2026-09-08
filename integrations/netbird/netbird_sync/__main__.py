"""Entry point: `python -m netbird_sync`.

Modes:

  --check   Validate configuration, then authenticate to BOTH NetBird (list
            peers and networks) and IPMaze (probe /health, /api/version and a
            scoped overlay list to prove the token is accepted). Also reports
            whether NETBIRD_OVERLAY_SITE resolves to a real Site, since a typo
            there silently costs every interface. Exits 0 on success. Ideal for
            a container healthcheck or a pre-flight.

  (default) Full mirror loop: every SYNC_INTERVAL_SECONDS, read the NetBird
            account and reconcile overlay → network → hosts → interfaces →
            members → routes into IPMaze (idempotent, tagged EXTERNAL_SOURCE).
            With RUN_ONCE, run a single cycle and exit (cron / CronJob). A
            transient error logs and is retried next cycle — the loop never
            crashes; only a fatal auth error or config error exits non-zero.

ONE container per NetBird ACCOUNT. Unlike the omada sidecar there is no
IPMAZE_SITE_ID: a NetBird account spans every location, and each route's Site
is resolved from NetBird's own labels.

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
from .mapping import build_desired_state, resolve_site
from .netbird_client import NetBirdAuthError, NetBirdClient, NetBirdError
from .reconcile import PROVIDER, Reconciler

log = get_logger("main")

# Set by SIGTERM/SIGINT so `docker stop` interrupts the inter-cycle sleep.
_stop = threading.Event()


def _check(cfg: Config) -> int:
    """Validate live connectivity + auth to both ends. Returns an exit code."""
    ok = True
    site_names: list[str] = []

    # ---- NetBird ----
    try:
        with NetBirdClient(
            base_url=cfg.netbird_api_url,
            token=cfg.netbird_token,
            verify_tls=cfg.netbird_verify_tls,
        ) as nb:
            groups = nb.fetch_groups()
            peers = nb.fetch_peers(groups)
            networks = nb.fetch_networks()
            servers = sum(1 for p in peers if not p.user_id)
            log.info(
                "NetBird OK — %d peer(s) (%d server, %d user device), "
                "%d group(s), %d network(s)",
                len(peers), servers, len(peers) - servers, len(groups),
                len(networks),
            )
    except NetBirdAuthError as exc:
        log.error("NetBird auth FAILED: %s", exc)
        ok = False
    except NetBirdError as exc:
        log.error("NetBird check FAILED: %s", exc)
        ok = False
    except httpx.HTTPError as exc:
        log.error("NetBird check FAILED (cannot reach %s): %s",
                  cfg.netbird_api_url, exc)
        ok = False
    except Exception as exc:  # noqa: BLE001 - surface anything as a failure
        log.error("NetBird check FAILED (unexpected): %s", exc)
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
            overlays = ipmaze.list_overlays(provider=PROVIDER) or []
            sites = ipmaze.list_sites() or []
            site_names = [s.get("name", "") for s in sites]
            log.info(
                "IPMaze OK — version=%s, %d site(s), %d %r overlay(s) visible",
                (version or {}).get("version") if isinstance(version, dict) else version,
                len(sites),
                len(overlays),
                PROVIDER,
            )
    except IPMazeAuthError as exc:
        log.error("IPMaze auth FAILED: %s", exc)
        ok = False
    except IPMazeError as exc:
        log.error("IPMaze check FAILED: %s", exc)
        ok = False
    except httpx.HTTPError as exc:
        log.error("IPMaze check FAILED (cannot reach %s): %s", cfg.ipmaze_url, exc)
        ok = False
    except Exception as exc:  # noqa: BLE001
        log.error("IPMaze check FAILED (unexpected): %s", exc)
        ok = False

    # ---- the overlay Site, if one was configured ----
    # A typo here costs every interface and is otherwise only a warning
    # buried in a sync cycle, so the pre-flight calls it out.
    if cfg.manages_overlay_network and site_names:
        resolved, _ = resolve_site([], cfg.overlay_site, site_names)
        if resolved is None:
            log.error(
                "NETBIRD_OVERLAY_SITE=%r does not match any IPMaze site "
                "(%s) — peer addresses would fall back to the overlay member "
                "rows and no %r interface would be created",
                cfg.overlay_site, ", ".join(sorted(site_names)),
                cfg.overlay_interface,
            )
            ok = False
        else:
            log.info(
                "Overlay network OK — %s will live at site %r as %r interfaces",
                cfg.overlay_subnet, resolved, cfg.overlay_interface,
            )
    elif not cfg.manages_overlay_network:
        log.info(
            "No NETBIRD_OVERLAY_SITE/SUBNET set — peer addresses will be "
            "recorded on the overlay member rows, and no interface created."
        )

    if ok:
        log.info("Check passed: configuration valid, both endpoints reachable.")
        return 0
    log.error("Check failed — see errors above.")
    return 1


def run_cycle(cfg: Config) -> None:
    """One full read-NetBird → reconcile-IPMaze pass. Raises on failure so the
    loop can decide whether it's fatal (auth) or transient (retry)."""
    with NetBirdClient(
        base_url=cfg.netbird_api_url,
        token=cfg.netbird_token,
        verify_tls=cfg.netbird_verify_tls,
    ) as nb, IPMazeClient(
        base_url=cfg.ipmaze_url,
        token=cfg.ipmaze_token,
        tenant_id=cfg.ipmaze_tenant_id,
    ) as ipmaze:
        groups = nb.fetch_groups()
        peers = nb.fetch_peers(groups)
        networks = nb.fetch_networks()
        site_names = [
            s.get("name", "") for s in (ipmaze.list_sites() or [])
        ]
        log.info(
            "Read NetBird: %d peers, %d groups, %d networks (%d IPMaze sites)",
            len(peers), len(groups), len(networks), len(site_names),
        )
        desired = build_desired_state(cfg, peers, networks, groups, site_names)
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
        except (IPMazeAuthError, NetBirdAuthError, ConfigError) as exc:
            log.error("Fatal: %s", exc)
            return 1
        except (NetBirdError, IPMazeError, httpx.HTTPError) as exc:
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
        prog="netbird_sync",
        description="Mirror a NetBird account into IPMaze (one per account).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate config + authenticate to NetBird and IPMaze, then exit.",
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
        "netbird_sync starting (overlay=%r, dry_run=%s, delete=%s, "
        "interval=%ss, user_devices=%s, external_source=%r)",
        cfg.overlay_name,
        cfg.dry_run,
        cfg.sync_delete,
        cfg.sync_interval_seconds,
        cfg.sync_user_devices,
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

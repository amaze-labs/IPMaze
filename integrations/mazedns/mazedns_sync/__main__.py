"""Entry point: `python -m mazedns_sync`.

Modes:

  --check   Validate configuration, then probe BOTH ends: IPMaze (/health and
            the hosts overview, proving the token is accepted) and MazeDNS
            (the token's role must be `admin`, and the server must have
            rewrite ownership). Writes nothing. Exits 0 on success.

  (default) Every SYNC_INTERVAL_SECONDS, read IPMaze and reconcile the
            records this sync owns in MazeDNS. With RUN_ONCE, run a single
            cycle and exit (cron / CronJob). A transient error logs and is
            retried next cycle — the loop never crashes; only a fatal auth
            error, a MazeDNS without ownership, or a config error exits
            non-zero.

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
from .mapping import build_desired
from .mazedns_client import (
    MazeDNSAuthError,
    MazeDNSClient,
    MazeDNSError,
    MazeDNSTooOld,
)
from .reconcile import Reconciler

log = get_logger("main")

# Set by SIGTERM/SIGINT so `docker stop` interrupts the inter-cycle sleep.
_stop = threading.Event()


def _ipmaze(cfg: Config) -> IPMazeClient:
    return IPMazeClient(cfg.ipmaze_url, cfg.ipmaze_token, cfg.ipmaze_tenant_id)


def _mazedns(cfg: Config) -> MazeDNSClient:
    return MazeDNSClient(cfg.mazedns_url, cfg.mazedns_token, cfg.mazedns_verify_tls)


def _check(cfg: Config) -> int:
    """Validate live connectivity + auth to both ends. Returns an exit code."""
    ok = True

    # ---- IPMaze ----
    try:
        with _ipmaze(cfg) as ipmaze:
            ipmaze.health()
            version = ipmaze.version()
            hosts = ipmaze.hosts_overview()
            labelled = sum(
                1 for h in hosts
                if any(lbl.get("name") == cfg.label for lbl in h.get("labels") or [])
            )
            log.info(
                "IPMaze OK — version=%s, %d host(s), %d with label %r",
                (version or {}).get("version") if isinstance(version, dict) else version,
                len(hosts), labelled, cfg.label,
            )
            if labelled == 0:
                log.warning("No host carries the label %r: no host will be published",
                            cfg.label)
    except (IPMazeError, httpx.HTTPError) as exc:
        log.error("IPMaze check FAILED: %s", exc)
        ok = False
    except Exception as exc:  # noqa: BLE001 - surface anything as a check failure
        log.error("IPMaze check FAILED (unexpected): %s", exc)
        ok = False

    # ---- MazeDNS ----
    try:
        with _mazedns(cfg) as dns:
            me = dns.me()
            if me.get("role") != "admin":
                log.error("MazeDNS check FAILED: the token acts as %r, writing "
                          "rewrites needs 'admin'", me.get("role"))
                ok = False
            rows = dns.list_rewrites()
            ours = sum(1 for r in rows if r.get("source") == cfg.source)
            log.info("MazeDNS OK — token %r (%s), %d rewrite(s), %d owned by %r",
                     me.get("username"), me.get("role"), len(rows), ours, cfg.source)
    except (MazeDNSError, httpx.HTTPError) as exc:
        log.error("MazeDNS check FAILED: %s", exc)
        ok = False
    except Exception as exc:  # noqa: BLE001
        log.error("MazeDNS check FAILED (unexpected): %s", exc)
        ok = False

    if ok:
        log.info("Check passed: configuration valid, both endpoints reachable.")
        return 0
    log.error("Check failed — see errors above.")
    return 1


def run_cycle(cfg: Config) -> None:
    """One full read-IPMaze → reconcile-MazeDNS pass. Raises on failure so the
    loop can decide whether it's fatal (auth) or transient (retry)."""
    with _ipmaze(cfg) as ipmaze, _mazedns(cfg) as dns:
        hosts = ipmaze.hosts_overview()
        appliances = ipmaze.appliances_overview() if cfg.appliances else []
        vips = ipmaze.vips() if cfg.vips else []
        overlay_networks = ipmaze.overlay_network_ids()
        desired = build_desired(cfg, hosts, appliances, overlay_networks, vips)
        log.info("Read IPMaze: %d host(s), %d appliance(s), %d VIP(s) → %d record(s)",
                 len(hosts), len(appliances), len(vips), len(desired.records))
        summary = Reconciler(dns, cfg).run(desired)
        verb = "planned (dry-run)" if cfg.dry_run else "applied"
        log.info("Sync %s — %s", verb, " | ".join(summary.as_lines()))


def _describe(exc: Exception) -> str:
    """An httpx error says only "timed out": add the request, so the log
    tells WHICH end didn't answer."""
    if isinstance(exc, httpx.HTTPError):
        try:
            req = exc.request
        except RuntimeError:
            return str(exc) or type(exc).__name__
        return f"{exc or type(exc).__name__} on {req.method} {req.url}"
    return str(exc)


def run_loop(cfg: Config) -> int:
    """Run cycles until RUN_ONCE / SIGTERM.

    In loop mode a transient failure is logged and retried next interval (the
    process never crashes). In RUN_ONCE mode it exits non-zero so a cron /
    CronJob registers the failure and the next scheduled run is the retry. A
    fatal error always exits non-zero."""
    while not _stop.is_set():
        failed = False
        try:
            run_cycle(cfg)
        except (IPMazeAuthError, MazeDNSAuthError, MazeDNSTooOld, ConfigError) as exc:
            log.error("Fatal: %s", exc)
            return 1
        except (IPMazeError, MazeDNSError, httpx.HTTPError) as exc:
            log.warning("Sync cycle failed (will retry next interval): %s",
                        _describe(exc))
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
        prog="mazedns_sync",
        description="Publish IPMaze hosts and appliances as MazeDNS Local DNS records.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate config + authenticate to IPMaze and MazeDNS, then exit.",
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
        "mazedns_sync starting (dry_run=%s, interval=%ss, domain=%r, "
        "label=%r, appliances=%s, vips=%s, source=%r)",
        cfg.dry_run, cfg.sync_interval_seconds, cfg.domain,
        cfg.label, cfg.appliances, cfg.vips, cfg.source,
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

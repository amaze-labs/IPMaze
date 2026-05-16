"""IPMaze speedtest agent.

Runs Ookla's `speedtest` CLI on a schedule and POSTs the result to the
IPMaze backend at `/api/sites/{site_id}/agent/report`. Authenticates
with a static `ipmz_…` token minted from Settings → API token.

Configured entirely via environment variables (see README).
"""

from __future__ import annotations

import json
import logging
import os
import signal
import subprocess
import sys
import time
from typing import Any, Optional

import requests


LOG_LEVEL = os.getenv("AGENT_LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=LOG_LEVEL,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("ipmaze-agent")


# -----------------------------------------------------------------------------
# Config
# -----------------------------------------------------------------------------
def _required(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        log.error("Missing required environment variable: %s", name)
        sys.exit(2)
    return value


IPMAZE_URL = _required("IPMAZE_URL").rstrip("/")
SITE_ID = _required("IPMAZE_SITE_ID")
TOKEN = _required("IPMAZE_TOKEN")

INTERVAL_SECONDS = max(60, int(os.getenv("AGENT_INTERVAL_SECONDS", "3600")))
SPEEDTEST_TIMEOUT_SECONDS = int(os.getenv("AGENT_SPEEDTEST_TIMEOUT_SECONDS", "180"))
HTTP_TIMEOUT_SECONDS = int(os.getenv("AGENT_HTTP_TIMEOUT_SECONDS", "30"))
SPEEDTEST_SERVER_ID = os.getenv("AGENT_SPEEDTEST_SERVER_ID", "").strip()
PUBLIC_IP_URL = os.getenv(
    "AGENT_PUBLIC_IP_URL", "https://api.ipify.org?format=json"
).strip()
REPORT_PUBLIC_IP = os.getenv("AGENT_REPORT_PUBLIC_IP", "true").lower() != "false"


# -----------------------------------------------------------------------------
# Speedtest
# -----------------------------------------------------------------------------
def run_speedtest() -> dict[str, Any]:
    """Invoke the Ookla `speedtest` CLI and return its JSON payload.

    The first run on a fresh image prints the EULA acceptance prompt to
    stderr; `--accept-license --accept-gdpr` bypass it so the CLI works
    headless. `-f json-pretty` is a single JSON object per run, easier
    to debug than the line-delimited streaming mode."""
    cmd = [
        "speedtest",
        "--accept-license",
        "--accept-gdpr",
        "-f",
        "json",
    ]
    if SPEEDTEST_SERVER_ID:
        cmd += ["-s", SPEEDTEST_SERVER_ID]

    log.info("Running speedtest CLI: %s", " ".join(cmd))
    result = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=SPEEDTEST_TIMEOUT_SECONDS,
        check=False,
    )
    if result.returncode != 0:
        log.error(
            "speedtest exited %s. stderr=%s", result.returncode, result.stderr.strip()
        )
        raise RuntimeError(f"speedtest failed with code {result.returncode}")
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        log.error("speedtest returned non-JSON: %s", result.stdout[:500])
        raise RuntimeError("speedtest output was not JSON") from exc


def to_mbps(bytes_per_second: float) -> float:
    """Ookla reports bytes/s; the API stores Mbit/s."""
    return round((bytes_per_second * 8) / 1_000_000, 2)


def fetch_public_ip() -> Optional[str]:
    if not REPORT_PUBLIC_IP or not PUBLIC_IP_URL:
        return None
    try:
        r = requests.get(PUBLIC_IP_URL, timeout=HTTP_TIMEOUT_SECONDS)
        r.raise_for_status()
        ct = r.headers.get("Content-Type", "")
        if "json" in ct:
            data = r.json()
            ip = data.get("ip") or data.get("origin") or data.get("address")
        else:
            ip = r.text.strip()
        if not ip:
            return None
        return ip.strip()
    except requests.RequestException as exc:
        log.warning("Public IP lookup failed: %s", exc)
        return None


def build_payload(speedtest: dict[str, Any]) -> dict[str, Any]:
    download_bps = float(speedtest.get("download", {}).get("bandwidth", 0) or 0)
    upload_bps = float(speedtest.get("upload", {}).get("bandwidth", 0) or 0)
    ping_ms = speedtest.get("ping", {}).get("latency")
    server = speedtest.get("server", {})
    server_label = " — ".join(
        [s for s in (server.get("name"), server.get("location")) if s]
    ) or None
    isp = speedtest.get("isp")

    payload: dict[str, Any] = {
        "download_mbps": to_mbps(download_bps),
        "upload_mbps": to_mbps(upload_bps),
    }
    if ping_ms is not None:
        payload["ping_ms"] = round(float(ping_ms), 2)
    if server_label:
        payload["server"] = server_label
    if isp:
        payload["isp"] = isp

    public_ip = fetch_public_ip()
    if public_ip:
        payload["public_ip"] = public_ip
    return payload


def post_report(payload: dict[str, Any]) -> None:
    url = f"{IPMAZE_URL}/api/sites/{SITE_ID}/agent/report"
    headers = {
        "Authorization": f"Bearer {TOKEN}",
        "Content-Type": "application/json",
    }
    log.info(
        "Reporting to %s: download=%s up=%s ping=%s",
        url,
        payload.get("download_mbps"),
        payload.get("upload_mbps"),
        payload.get("ping_ms"),
    )
    r = requests.post(
        url, json=payload, headers=headers, timeout=HTTP_TIMEOUT_SECONDS
    )
    if r.status_code >= 400:
        log.error("Report rejected: %s %s", r.status_code, r.text[:500])
        r.raise_for_status()


# -----------------------------------------------------------------------------
# Loop
# -----------------------------------------------------------------------------
_stop = False


def _handle_signal(signum, _frame):
    global _stop
    log.info("Received signal %s, stopping after current cycle.", signum)
    _stop = True


def main() -> int:
    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    log.info(
        "IPMaze agent starting. target=%s site=%s interval=%ss",
        IPMAZE_URL,
        SITE_ID,
        INTERVAL_SECONDS,
    )
    while not _stop:
        cycle_started = time.monotonic()
        try:
            speedtest = run_speedtest()
            payload = build_payload(speedtest)
            post_report(payload)
        except Exception as exc:
            # Single broad except keeps the loop alive across transient
            # speedtest CLI hiccups and network glitches. The next cycle
            # will retry; nothing here is fatal.
            log.exception("Cycle failed: %s", exc)

        elapsed = time.monotonic() - cycle_started
        sleep_for = max(0, INTERVAL_SECONDS - int(elapsed))
        log.info("Sleeping %ss until next cycle.", sleep_for)
        # Sleep in 1s slices so SIGTERM is observed promptly.
        for _ in range(sleep_for):
            if _stop:
                break
            time.sleep(1)
    log.info("Agent stopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Structured logging for the NetBird sync sidecar.

A single text formatter, level driven by LOG_LEVEL (default INFO). Output
shape mirrors the IPMaze backend so logs read consistently across the stack:

    YYYY-MM-DDTHH:MM:SS±ZZZZ [LEVEL] netbird_sync.<name>: msg
"""
from __future__ import annotations

import logging
import sys

_LEVELS = {"DEBUG", "INFO", "WARN", "WARNING", "ERROR", "CRITICAL"}


class _Formatter(logging.Formatter):
    default_time_format = "%Y-%m-%dT%H:%M:%S"
    default_msec_format = "%s"

    def format(self, record: logging.LogRecord) -> str:
        record.levelname = record.levelname.replace("WARNING", "WARN")
        return super().format(record)


def configure_logging(level: str = "INFO") -> None:
    """Install a single stderr handler on the `netbird_sync` logger tree.

    Idempotent: re-running replaces the handler instead of stacking. Unknown
    LOG_LEVEL values fall back to INFO rather than crashing on startup."""
    normalized = (level or "INFO").upper().strip()
    if normalized not in _LEVELS:
        normalized = "INFO"
    if normalized == "WARN":
        normalized = "WARNING"

    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(
        _Formatter(
            fmt="%(asctime)s%(tz)s [%(levelname)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%dT%H:%M:%S",
        )
    )
    # Stamp a fixed local TZ offset so the timestamp is unambiguous.
    import time

    offset = time.strftime("%z")

    class _TzFilter(logging.Filter):
        def filter(self, record: logging.LogRecord) -> bool:
            record.tz = offset
            return True

    handler.addFilter(_TzFilter())

    root = logging.getLogger("netbird_sync")
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(normalized)
    # Don't propagate to the (unconfigured) Python root logger.
    root.propagate = False


def get_logger(name: str) -> logging.Logger:
    """Return a sub-logger under the `netbird_sync` tree."""
    return logging.getLogger(f"netbird_sync.{name}")

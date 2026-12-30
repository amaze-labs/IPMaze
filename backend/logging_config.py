"""Application-level logging configuration.

Single formatter for the whole backend — `ipmaze` app logs and the uvicorn
server / error / access streams all flow through the same handler so the
output is homogeneous regardless of which library produced the line.
Noisy third-party loggers (sqlalchemy.engine, httpx, …) are quieted with
a level cap; the root logger is left alone so libraries we haven't
explicitly handled don't accidentally start spamming after some future
dep upgrade.

Two output formats:
- `text` (default) — human-readable, one line per record.
- `json` — one JSON object per record, for Loki / ELK / CloudWatch.

Every record carries a `request_id` field (default `-` outside of an HTTP
request). The middleware in `main.py` sets it via `set_request_id` at
the top of each request and resets it in `finally`. A `RequestIdFilter`
attached to every handler ensures the format string can reference the
field without a `KeyError` when no request is active.
"""
from __future__ import annotations

import json
import logging
import os
import sys
from contextvars import ContextVar, Token
from datetime import datetime, timezone

from sqlalchemy.exc import DBAPIError

APP_LOGGER_NAME = "ipmaze"

# Third-party loggers that are noisy by default. We only set their level
# (default WARNING) so they get filtered out before they reach the root
# logger; we don't attach our handler to them, deliberately keeping the
# blast radius small.
_THIRD_PARTY_LOGGERS = (
    "sqlalchemy.engine",
    "httpx",
    "httpcore",
    "passlib",
    "python_multipart",
    "urllib3",
)

# Request-scoped correlation id. Default `-` so logs emitted outside of
# an HTTP request (startup, migrations, …) still format cleanly.
request_id_var: ContextVar[str] = ContextVar("request_id", default="-")

# Fields stdlib's LogRecord populates that we don't want re-emitted as
# `extra` entries in JsonFormatter output. Anything not in this set and
# not in the explicit JSON skeleton is a caller-supplied `extra={}` kwarg
# and gets surfaced.
_LOGRECORD_BUILTINS = frozenset(
    {
        "name", "msg", "args", "levelname", "levelno", "pathname", "filename",
        "module", "exc_info", "exc_text", "stack_info", "lineno", "funcName",
        "created", "msecs", "relativeCreated", "thread", "threadName",
        "processName", "process", "taskName", "request_id", "message",
        "asctime",
    }
)


def set_request_id(value: str) -> Token:
    """Set the current request's correlation id. Returns the contextvars
    Token that must be passed to `reset_request_id` at end of scope."""
    return request_id_var.set(value)


def reset_request_id(token: Token) -> None:
    """Restore the previous request_id value (typically `-`). Pair with
    `set_request_id` in a try/finally inside the access-log middleware."""
    request_id_var.reset(token)


class RequestIdFilter(logging.Filter):
    """Stamps every record with the contextvar's current `request_id`.

    Required because every handler's formatter references
    `%(request_id)s` (in text mode) / emits `request_id` (in JSON mode).
    Without this filter, records produced by callers that don't know
    about the field would explode with a KeyError on format. The
    contextvar default (`-`) means non-HTTP records still format
    cleanly.
    """

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: D401
        record.request_id = request_id_var.get()
        return True


class JsonFormatter(logging.Formatter):
    """One JSON object per record. Stdlib only — no python-json-logger.

    Skeleton fields: `ts` (ISO 8601 UTC, milliseconds), `level`, `logger`,
    `request_id`, `message`. Extra kwargs supplied via
    `logger.info(..., extra={"foo": "bar"})` are merged in. Exceptions
    add `exc_type`, `exc_message`, `traceback`.
    """

    def format(self, record: logging.LogRecord) -> str:
        # `record.message` is what we want — formatted with args.
        record.message = record.getMessage()
        payload: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "request_id": getattr(record, "request_id", "-"),
            "message": record.message,
        }
        # Caller-supplied extras: anything attached to the record that
        # isn't a stdlib LogRecord built-in is fair game.
        for key, value in record.__dict__.items():
            if key in _LOGRECORD_BUILTINS or key.startswith("_"):
                continue
            payload[key] = value
        if record.exc_info:
            exc_type, exc_value, _ = record.exc_info
            payload["exc_type"] = exc_type.__name__ if exc_type else None
            payload["exc_message"] = str(exc_value) if exc_value else None
            payload["traceback"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


def _build_formatter() -> logging.Formatter:
    """Pick text or json based on LOG_FORMAT. Read at every call so
    repeated `configure_logging()` calls honor env changes."""
    fmt = os.getenv("LOG_FORMAT", "text").strip().lower()
    if fmt == "json":
        return JsonFormatter()
    formatter = logging.Formatter(
        fmt="%(asctime)s [%(levelname)s] %(name)s req=%(request_id)s: %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S%z",
    )
    return formatter


def _build_handler() -> logging.Handler:
    """Stdout handler with the unified formatter + RequestIdFilter."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(_build_formatter())
    handler.addFilter(RequestIdFilter())
    return handler


def _takeover(name: str, level: str) -> None:
    """Replace a logger's handlers with ours and pin its level + propagate=False.

    Used for uvicorn's three loggers (server / error / access) so their
    output goes through the same formatter as the app's. Idempotent —
    safe to call repeatedly because we clear handlers first.
    """
    logger = logging.getLogger(name)
    logger.handlers.clear()
    logger.addHandler(_build_handler())
    logger.setLevel(level)
    logger.propagate = False


def configure_logging() -> logging.Logger:
    """Configure the application logger. Idempotent — safe to call again
    on reload, in tests, or after re-importing the module."""
    log_level = os.getenv("LOG_LEVEL", "INFO").upper()
    uvicorn_level = os.getenv("LOG_UVICORN_LEVEL", "INFO").upper()
    third_party_level = os.getenv("LOG_THIRD_PARTY_LEVEL", "WARNING").upper()
    access_enabled = os.getenv("LOG_ACCESS_ENABLED", "true").lower() == "true"

    logger = logging.getLogger(APP_LOGGER_NAME)
    logger.setLevel(log_level)
    logger.propagate = False
    # Idempotent: drop any previously-attached handlers before we add
    # our own. Without this a second `configure_logging()` call (tests,
    # auto-reload) would stack handlers and duplicate every log line.
    logger.handlers.clear()
    logger.addHandler(_build_handler())

    # Uvicorn takeover. The HTTP access log lives in main.py's
    # middleware, so `uvicorn.access` is silenced (WARNING) when
    # LOG_ACCESS_ENABLED is true to avoid emitting two lines per
    # request. When the operator opts the middleware out
    # (`LOG_ACCESS_ENABLED=false`), `uvicorn.access` stays at INFO so
    # there's still some HTTP visibility.
    _takeover("uvicorn", uvicorn_level)
    _takeover("uvicorn.error", uvicorn_level)
    _takeover(
        "uvicorn.access",
        "WARNING" if access_enabled else "INFO",
    )
    # Migrations at startup ("Running upgrade …"). `main.py` tells
    # alembic/env.py not to load alembic.ini's logging, so this is the
    # only handler they reach (#284).
    _takeover("alembic", log_level)

    # Quiet third parties. We only pin their level — propagation to the
    # (unconfigured) root logger means anything that does pass the
    # threshold lands on Python's `lastResort` (stderr, WARNING+) with a
    # default format. That's the trade-off for not touching root.
    for name in _THIRD_PARTY_LOGGERS:
        logging.getLogger(name).setLevel(third_party_level)

    return logger


def get_logger(name: str | None = None) -> logging.Logger:
    """Get a sub-logger of the application logger."""
    if name:
        return logging.getLogger(f"{APP_LOGGER_NAME}.{name}")
    return logging.getLogger(APP_LOGGER_NAME)


def db_message(exc: Exception) -> str:
    """The database's own message without the row: PostgreSQL adds a DETAIL
    line with the values ("Failing row contains (…)"), a Wi-Fi password
    included (#545)."""
    return str(getattr(exc, "orig", exc)).split("\n", 1)[0]


def log_failure(log: logging.Logger, exc: Exception, what: str) -> None:
    """With its traceback, but for the database's: that one can hold a row."""
    if isinstance(exc, DBAPIError):
        log.error("%s: %s: %s", what, type(exc).__name__, db_message(exc))
    else:
        log.error("%s", what, exc_info=exc)

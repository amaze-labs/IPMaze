"""Application-level logging configuration.

Single formatter for the whole backend — `ipmaze` app logs and the uvicorn
server / error / access streams all flow through the same handler so the
output is homogeneous regardless of which library produced the line.
Noisy third-party loggers (sqlalchemy.engine, httpx, …) are quieted with
a level cap; the root logger is left alone so libraries we haven't
explicitly handled don't accidentally start spamming after some future
dep upgrade.
"""
import logging
import os
import sys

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


def _build_handler() -> logging.Handler:
    """Stdout handler with the unified text formatter."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        logging.Formatter(
            fmt="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%dT%H:%M:%S%z",
        )
    )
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

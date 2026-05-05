"""Application-level logging configuration.

Configures a dedicated `ipmaze` logger so we don't fight with uvicorn's own
loggers. Use `get_logger("requests")` etc. throughout the codebase.
"""
import logging
import os
import sys

APP_LOGGER_NAME = "ipmaze"


def configure_logging() -> logging.Logger:
    """Configure the application logger. Idempotent (safe to call again on reload)."""
    log_level = os.getenv("LOG_LEVEL", "INFO").upper()

    logger = logging.getLogger(APP_LOGGER_NAME)
    logger.setLevel(log_level)
    logger.propagate = False  # do not bubble up to root

    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(
            logging.Formatter(
                fmt="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
                datefmt="%Y-%m-%d %H:%M:%S",
            )
        )
        logger.addHandler(handler)

    return logger


def get_logger(name: str | None = None) -> logging.Logger:
    """Get a sub-logger of the application logger."""
    if name:
        return logging.getLogger(f"{APP_LOGGER_NAME}.{name}")
    return logging.getLogger(APP_LOGGER_NAME)

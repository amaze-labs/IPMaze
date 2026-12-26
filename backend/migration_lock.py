"""An upgrade next to the version still serving, on PostgreSQL (#610).

The whole upgrade is one transaction and keeps every lock to its end, while the
running version's requests take the same tables in the order they read them.
Whoever waits longer than `deadlock_timeout` (1 s) makes the server end one of
the two: the start, or somebody's request. So the upgrade never waits that long:
it gives up first, lets go of everything and starts over.
"""

from __future__ import annotations

import logging
import random
import time
from typing import Callable

from sqlalchemy.exc import DBAPIError

# Shorter than PostgreSQL's default `deadlock_timeout`, 1 s.
LOCK_TIMEOUT = "500ms"
GIVE_UP_AFTER_SECONDS = 60
FIRST_WAIT_SECONDS = 0.1
MAX_WAIT_SECONDS = 2.0

_RETRIED = {"55P03": "a lock is taken", "40P01": "deadlock"}

# Under `alembic`, which both the app and the CLI already log.
log = logging.getLogger("alembic.lock")


def retry_on_lock(upgrade: Callable[[], None]) -> None:
    """Run `upgrade`, one whole transaction, again while another connection's
    lock is what stops it. Any other error, and the last one, is raised."""
    started = time.monotonic()
    attempt = 0
    while True:
        attempt += 1
        try:
            return upgrade()
        except DBAPIError as exc:
            reason = _RETRIED.get(getattr(exc.orig, "sqlstate", None))
            # Jitter: two replicas starting together don't stay in step.
            wait = min(MAX_WAIT_SECONDS, FIRST_WAIT_SECONDS * 2 ** min(attempt - 1, 10)) * random.uniform(0.5, 1)
            if reason is None or time.monotonic() - started + wait > GIVE_UP_AFTER_SECONDS:
                raise
        log.warning("Upgrade rolled back, %s: starting over in %.1f s (attempt %d)", reason, wait, attempt)
        time.sleep(wait)

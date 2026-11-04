"""In-process token-bucket rate limiting for the auth-sensitive endpoints.

Zero external dependencies, by design: IPMaze runs as a single uvicorn
process against one SQLite file, so an in-memory bucket per key is both
sufficient and exactly as durable as the rest of the process state. If the
deployment model ever grows to multiple workers, this module is the single
place to swap for a shared store.

Keys are plain strings (the callers prefix them, e.g. ``login:ip:1.2.3.4``).
NOTE: the client IP is only as trustworthy as the proxy chain in front of
uvicorn — see FORWARDED_ALLOW_IPS in the Dockerfile.

Disable globally with RATE_LIMIT_ENABLED=false (e.g. for load testing).
"""

import math
import os
import threading
import time
from dataclasses import dataclass

from fastapi import Request

from api_errors import api_error

RATE_LIMIT_ENABLED = os.getenv("RATE_LIMIT_ENABLED", "true").lower() == "true"

# Above this many tracked keys, fully-refilled (= idle) buckets are dropped
# on the next hit. Bounds memory under a key-spraying client without ever
# evicting a bucket that still holds throttling state.
_PRUNE_THRESHOLD = 4096


@dataclass
class _Bucket:
    tokens: float
    updated: float


class RateLimiter:
    """Classic token bucket: ``capacity`` requests per ``window_seconds``,
    refilled continuously, thread-safe."""

    def __init__(self, capacity: int, window_seconds: float):
        self.capacity = float(capacity)
        self.refill_rate = capacity / window_seconds
        self._buckets: dict[str, _Bucket] = {}
        self._lock = threading.Lock()

    def hit(self, key: str) -> float | None:
        """Consume one token for ``key``. Returns None when the request is
        allowed, otherwise the number of seconds until a token frees up
        (suitable for a Retry-After header)."""
        now = time.monotonic()
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                if len(self._buckets) > _PRUNE_THRESHOLD:
                    self._prune(now)
                bucket = _Bucket(tokens=self.capacity, updated=now)
                self._buckets[key] = bucket
            else:
                elapsed = now - bucket.updated
                bucket.tokens = min(
                    self.capacity, bucket.tokens + elapsed * self.refill_rate
                )
                bucket.updated = now
            if bucket.tokens >= 1.0:
                bucket.tokens -= 1.0
                return None
            return (1.0 - bucket.tokens) / self.refill_rate

    def _prune(self, now: float) -> None:
        """Drop buckets that have fully refilled — they carry no state a
        fresh bucket wouldn't. Called with the lock held."""
        full_after = self.capacity / self.refill_rate
        stale = [
            k
            for k, b in self._buckets.items()
            if now - b.updated >= full_after
        ]
        for k in stale:
            del self._buckets[k]


# Login: 5/min per client IP, plus 5/min per username across IPs so a
# distributed spray against one account is throttled too.
login_ip_limiter = RateLimiter(capacity=5, window_seconds=60.0)
login_username_limiter = RateLimiter(capacity=5, window_seconds=60.0)

# Registration: 3/min per client IP.
register_limiter = RateLimiter(capacity=3, window_seconds=60.0)

# Static-token guessing: 20 invalid Authorization headers per minute per IP
# before verify_jwt starts answering 429 instead of 401.
invalid_token_limiter = RateLimiter(capacity=20, window_seconds=60.0)

# MFA. The code step: 5/min per client IP and 5/min per pending user — a
# 6-digit TOTP has a million combinations, so the limiter is what makes it a
# real second factor. The Settings routes (setup / enable / disable /
# regenerate): 10/min per user, against wrong-code guessing from a live
# session.
mfa_login_ip_limiter = RateLimiter(capacity=5, window_seconds=60.0)
mfa_login_user_limiter = RateLimiter(capacity=5, window_seconds=60.0)
mfa_manage_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Password recovery. Request: 3/min per IP — each one may send an email.
# Confirm: 10/min per IP against token guessing (256-bit tokens, but a
# limiter costs nothing).
password_reset_request_limiter = RateLimiter(capacity=3, window_seconds=60.0)
password_reset_confirm_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Re-authentication on an email change or an account delete (#306): 10/min
# per user, against guessing the current password from a live session.
account_reauth_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Workspace invitations (#304): 10/min per admin — each may send an email.
invitation_create_limiter = RateLimiter(capacity=10, window_seconds=60.0)
# Link lookup / accept / decline: 10/min per client IP, against token guessing.
invitation_token_limiter = RateLimiter(capacity=10, window_seconds=60.0)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def enforce(limiter: RateLimiter, key: str) -> None:
    """Raise 429 with a Retry-After header when ``key`` is over its limit.
    No-op when RATE_LIMIT_ENABLED=false."""
    if not RATE_LIMIT_ENABLED:
        return
    retry_after = limiter.hit(key)
    if retry_after is not None:
        raise api_error(
            "rate_limited",
            headers={"Retry-After": str(max(1, math.ceil(retry_after)))},
        )

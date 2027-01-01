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

import ipaddress
import math
import os
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from fastapi import Request

from api_errors import ApiError, api_error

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

    def give_back(self, key: str) -> None:
        """Undo one `hit` on ``key``: what it paid for didn't happen."""
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is not None:
                bucket.tokens = min(self.capacity, bucket.tokens + 1.0)

    def has_token(self, key: str) -> bool:
        """True when a `hit` on ``key`` would be allowed now. Consumes nothing."""
        now = time.monotonic()
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                return True
            return bucket.tokens + (now - bucket.updated) * self.refill_rate >= 1.0

    def is_idle(self, key: str) -> bool:
        """True when ``key`` has made no request for a whole window (or never):
        the state ``_prune`` treats as carrying nothing. Consumes nothing."""
        now = time.monotonic()
        with self._lock:
            bucket = self._buckets.get(key)
            return bucket is None or now - bucket.updated >= self.capacity / self.refill_rate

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
# distributed spray against one account is throttled too. Once the username
# bucket is empty, a caller whose IP has been idle for a whole minute still
# gets one try, and only a correct password gets in (#309) — so nobody can
# keep an account locked out from one address. Those tries are capped at
# 10/min per username, so a distributed spray gets at most 5 + 10 guesses a
# minute at one username. An email typed instead has the same limits, counted
# apart, so whoever knows both gets twice that at one account.
login_ip_limiter = RateLimiter(capacity=5, window_seconds=60.0)
login_username_limiter = RateLimiter(capacity=5, window_seconds=60.0)
login_username_overflow_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Registration: 3/min per client IP.
register_limiter = RateLimiter(capacity=3, window_seconds=60.0)

# Static-token guessing: 20 invalid Authorization headers per minute per IP
# before verify_jwt starts answering 429 instead of 401.
invalid_token_limiter = RateLimiter(capacity=20, window_seconds=60.0)

# MFA. The code step: 5/min per client IP and 5/min per pending user — a
# 6-digit TOTP has a million combinations, so the limiter is what makes it a
# real second factor. The Settings routes that ask for a proof
# (identity_proof.py), asking a passkey for one included: 10/min per user,
# against wrong-code guessing from a live session.
mfa_login_ip_limiter = RateLimiter(capacity=5, window_seconds=60.0)
mfa_login_user_limiter = RateLimiter(capacity=5, window_seconds=60.0)
mfa_manage_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Signing in with a passkey: 10/min per client IP, the options and the answer
# counted apart. Nothing to guess there: it bounds the signature checks and the
# rows an answer writes.
passkey_options_limiter = RateLimiter(capacity=10, window_seconds=60.0)
passkey_login_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Password recovery. Request: 3/min per IP — each one may send an email.
# Confirm: 10/min per IP against token guessing (256-bit tokens, but a
# limiter costs nothing).
password_reset_request_limiter = RateLimiter(capacity=3, window_seconds=60.0)
password_reset_confirm_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Email confirmation links, lookup and confirm (#614): 10/min per IP, as above.
email_confirm_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Re-authentication on an email change or an account delete (#306): 10/min
# per user, against guessing the current password from a live session.
account_reauth_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Workspace invitations (#304): 10/min per admin — each may send an email.
invitation_create_limiter = RateLimiter(capacity=10, window_seconds=60.0)
# Link lookup / accept / decline: 10/min per client IP, against token guessing.
invitation_token_limiter = RateLimiter(capacity=10, window_seconds=60.0)

# Import: 10 an hour per user, all their workspaces together. Someone
# restoring a backup needs a handful, a wrong file or two included; each one
# rewrites a whole workspace, so a loop of them keeps the process busy.
import_limiter = RateLimiter(capacity=10, window_seconds=3600.0)

# One import at a time in the process, whoever asks: an import holds its
# document and its rows in memory, and SQLite has one writer anyway.
_import_slot = threading.Lock()
_IMPORT_BUSY_RETRY_SECONDS = 10

# The users whose document is on its way: one each. An upload holds no more
# than a file, so different users' arrive side by side.
_import_uploads: set[object] = set()
_import_uploads_lock = threading.Lock()


def _import_busy() -> Exception:
    # 429 and not 503: the web app reads a 503 as "server unreachable".
    return api_error("import_busy", headers={"Retry-After": str(_IMPORT_BUSY_RETRY_SECONDS)})


@contextmanager
def import_upload(user_id: object) -> Iterator[None]:
    """Hold the user's one upload for the block, and spend one of their
    imports. Refused at once, and free, while an import runs or another of
    their documents is arriving.

    The import is spent here, before the body, and not when it runs: a
    document that never completes, or is refused once read, is counted too.
    Only `import_turn` gives it back."""
    with _import_uploads_lock:
        if _import_slot.locked() or user_id in _import_uploads:
            raise _import_busy()
        _import_uploads.add(user_id)
    try:
        enforce(import_limiter, f"import:user:{user_id}")
        yield
    finally:
        with _import_uploads_lock:
            _import_uploads.discard(user_id)


@contextmanager
def import_turn(user_id: object) -> Iterator[None]:
    """Hold the one import slot for the block, once the document is here. A
    second import is refused at once, never queued, and its user gets back
    what `import_upload` spent. The slot is no rate limit, so it holds with
    RATE_LIMIT_ENABLED=false too."""
    if not _import_slot.acquire(blocking=False):
        import_limiter.give_back(f"import:user:{user_id}")
        raise _import_busy()
    try:
        yield
    finally:
        _import_slot.release()


# Mail (#458): what goes OUT is capped, per purpose, so the per-route limits
# (which count the caller) can't be multiplied into a spam relay — and one
# purpose can't use up another's budget (a flood of invitations must never
# stop a password reset). Each caller checks BEFORE it changes anything:
# a reset over its budget keeps the link already sent valid.
#   reset:      3 an hour to one address, 100 an hour for the instance;
#   signup:     the link of a new account: 3 an hour from one client IP to
#               one address, 10 an hour to one address from every client
#               together, 20 an hour from one client IP, 100 an hour for the
#               instance;
#   confirm:    the same, and 10 an hour from one account, for a link sent
#               again or a change of address: these can't stop the sign-ups;
#   invitation: 3 an hour from one workspace to one address, 10 an hour to
#               one address from every workspace together, 20 an hour from
#               one inviter, 100 an hour for the instance;
#   passkey:    the notice that one was added or removed: 10 an hour to one
#               address, 100 an hour for the instance;
#   deletion:   the code that confirms an account's deletion (#681): 5 an hour
#               to one address, 100 an hour for the instance;
#   closing:    the notice to the members of a workspace that goes with its
#               last admin (#681): 3 an hour to one address, 100 an hour for
#               the instance.
_MAIL_LIMITS = {
    "reset": {
        "recipient": RateLimiter(capacity=3, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
    "signup": {
        "recipient": RateLimiter(capacity=3, window_seconds=3600.0),
        "address": RateLimiter(capacity=10, window_seconds=3600.0),
        "client": RateLimiter(capacity=20, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
    "confirm": {
        "recipient": RateLimiter(capacity=3, window_seconds=3600.0),
        "address": RateLimiter(capacity=10, window_seconds=3600.0),
        "sender": RateLimiter(capacity=10, window_seconds=3600.0),
        "client": RateLimiter(capacity=20, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
    "invitation": {
        "recipient": RateLimiter(capacity=3, window_seconds=3600.0),
        "address": RateLimiter(capacity=10, window_seconds=3600.0),
        "sender": RateLimiter(capacity=20, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
    "passkey": {
        "recipient": RateLimiter(capacity=10, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
    "deletion": {
        "recipient": RateLimiter(capacity=5, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
    "closing": {
        "recipient": RateLimiter(capacity=3, window_seconds=3600.0),
        "instance": RateLimiter(capacity=100, window_seconds=3600.0),
    },
}


_mail_lock = threading.Lock()


def mail_allowed(
    purpose: str,
    recipient: str,
    sender: str | None = None,
    address: str | None = None,
    client: str | None = None,
) -> bool:
    """Spend one mail of `purpose` for `recipient` (and the bare `address`
    across every recipient key, `sender`, the `client` IP and the instance,
    where the purpose has such a budget); False when
    any budget is over. Always True with RATE_LIMIT_ENABLED=false."""
    if not RATE_LIMIT_ENABLED:
        return True
    limits = _MAIL_LIMITS[purpose]
    spends = [(limits["recipient"], f"mail:{purpose}:to:{recipient.strip().lower()}")]
    if address is not None:
        spends.append((limits["address"], f"mail:{purpose}:addr:{address.strip().lower()}"))
    if sender is not None and "sender" in limits:
        spends.append((limits["sender"], f"mail:{purpose}:from:{sender}"))
    if client is not None and "client" in limits:
        spends.append((limits["client"], f"mail:{purpose}:ip:{client}"))
    spends.append((limits["instance"], f"mail:{purpose}:instance"))
    # Every budget is checked before any is spent: a mail one of them
    # refuses must not use up the others (a sender over its cap spending
    # the address's budget).
    with _mail_lock:
        if not all(limiter.has_token(key) for limiter, key in spends):
            return False
        for limiter, key in spends:
            limiter.hit(key)
        return True


class MfaLockout:
    """A growing lockout of the second-factor step, per account (#473).

    The per-minute limits alone let someone who has the password try about
    7,200 codes a day, unnoticed. Here every FAILURES wrong codes in a row
    close the step for BASE seconds, doubled each time, up to CAP; a
    sign-in that completes starts the account over. In memory, like every
    limiter of this module: a restart forgets it."""

    FAILURES = 10
    BASE = 15 * 60
    CAP = 24 * 60 * 60

    def __init__(self) -> None:
        # account -> [wrong codes since the last lock, locks so far, locked until]
        self._state: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _now() -> float:
        return time.monotonic()

    def retry_after(self, key: str) -> float | None:
        """Seconds left while the account is locked out, else None."""
        if not RATE_LIMIT_ENABLED:
            return None
        with self._lock:
            st = self._state.get(key)
            left = st[2] - self._now() if st else 0
            return left if left > 0 else None

    def failed(self, key: str) -> bool:
        """Count a wrong code; True when it starts a lockout."""
        if not RATE_LIMIT_ENABLED:
            return False
        with self._lock:
            st = self._state.setdefault(key, [0, 0, 0.0])
            st[0] += 1
            if st[0] < self.FAILURES:
                return False
            st[0] = 0
            st[1] += 1
            st[2] = self._now() + min(self.CAP, self.BASE * 2 ** (st[1] - 1))
            return True

    def succeeded(self, key: str) -> None:
        with self._lock:
            self._state.pop(key, None)


mfa_lockout = MfaLockout()


def client_ip(request: Request) -> str:
    """The client's address as seen — for logs and audit rows."""
    return request.client.host if request.client else "unknown"


def rate_key(request: Request) -> str:
    """The client a per-address limit counts (#457): the address for IPv4,
    its /64 for IPv6 — one IPv6 host owns a whole /64, as many fresh
    addresses as it likes, so a limit keyed on the full address never
    applied. An IPv4 client on a dual stack (`::ffff:a.b.c.d`) is its IPv4."""
    host = client_ip(request)
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return str(addr.ipv4_mapped)
        return str(ipaddress.IPv6Network((addr, 64), strict=False))
    return str(addr)


def too_many(retry_after: float) -> ApiError:
    """The 429 every limiter answers."""
    return api_error(
        "rate_limited",
        headers={"Retry-After": str(max(1, math.ceil(retry_after)))},
    )


def throttle_login(ip: str, username: str) -> float | None:
    """The login limits (#309). Raises 429 when the attempt is refused
    outright. Returns None for an ordinary attempt, or — when the username
    is over its limit but this IP has been idle for a whole window — the
    Retry-After to answer with if the password turns out wrong: the attempt
    goes ahead, and only a correct password gets in. No-op when
    RATE_LIMIT_ENABLED=false."""
    if not RATE_LIMIT_ENABLED:
        return None
    ip_key = f"login:ip:{ip}"
    ip_was_idle = login_ip_limiter.is_idle(ip_key)
    enforce(login_ip_limiter, ip_key)
    user_key = f"login:user:{username[:256]}"
    retry_after = login_username_limiter.hit(user_key)
    if retry_after is None:
        return None
    if ip_was_idle and login_username_overflow_limiter.hit(user_key) is None:
        return retry_after
    raise too_many(retry_after)


def enforce(limiter: RateLimiter, key: str) -> None:
    """Raise 429 with a Retry-After header when ``key`` is over its limit.
    No-op when RATE_LIMIT_ENABLED=false."""
    if not RATE_LIMIT_ENABLED:
        return
    retry_after = limiter.hit(key)
    if retry_after is not None:
        raise too_many(retry_after)

"""TOTP + recovery-code helpers for local-user two-factor authentication.

Pure functions over primitive values — no FastAPI routing, no DB access.
The routers (routers/mfa.py and the /api/login branch in routers/users.py)
call these. `_now()` is the single clock, so tests can freeze it. The
exceptions are at the end: `reseal_secrets`, run at every start, and
`python -m mfa reset-unreadable`, run by hand when a key is lost.

Storage contract (columns on `User`, see models.py):
  - `mfa_secret`          base32 TOTP secret, encrypted when
                          MFA_ENCRYPTION_KEYS is set (secret_box.py), in
                          clear text when no key is set. Not under
                          SECRET_KEY: replacing that one must cost a
                          sign-in, not an enrolment. Written with
                          `seal_secret`, read with `open_secret`.
                          Set with mfa_enabled=False ⇒ enrolment pending.
  - `mfa_recovery_codes`  JSON list of the hashes of the UNUSED recovery
                          codes, each Argon2id with its own salt over the
                          code's SHA-256: that is what let the upgrade
                          convert the codes already issued.
  - `mfa_last_used_step`  the TOTP time-step of the last accepted code —
                          a code at or before it is refused (replay guard).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID

import jwt
import pyotp
from fastapi import Response
from passlib.hash import argon2
from sqlalchemy import case, exists
from sqlmodel import Session, col, select, update

from audit import record_audit
from dependencies import ALGORITHM, COOKIE_SECURE, SECRET_KEY, clear_security_cookie, engine, set_security_cookie
from env_secrets import env_secret
from logging_config import get_logger
from models import User, UserPasskey
from secret_box import SecretBoxError, is_encrypted, load_key_ring

log = get_logger(__name__)

# After the import of `dependencies`, which reads backend/.env. A key that
# can't be used stops the start here.
KEY_RING = load_key_ring(env_secret("MFA_ENCRYPTION_KEYS"))

MFA_ISSUER = "IPMaze"
TOTP_DIGITS = 6
TOTP_STEP_SECONDS = 30
# Accept the previous and the next 30 s step as well (phone clock skew).
TOTP_VALID_WINDOW = 1
RECOVERY_CODE_COUNT = 10
RECOVERY_CODE_GROUPS = 3  # of 5 characters: about 74 bits
# No 0/O/1/I/L — recovery codes get read off paper.
_RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
# OWASP's minimum, not the password's 64 MiB: a wrong code is checked against
# all ten. Stored with each hash, so it can change without touching the old.
_recovery_hasher = argon2.using(type="ID", memory_cost=19456, time_cost=2, parallelism=1)
_TOTP_RE = re.compile(r"^\d{6}$")

# The challenge between the password step and the code step. Over HTTPS a
# `__Secure-` name (#417): its path is narrower than `/`, so `__Host-` is
# not possible, but a plain-http page or a sibling can no longer set it.
MFA_PENDING_COOKIE = "__Secure-ipmaze_mfa_pending" if COOKIE_SECURE else "ipmaze_mfa_pending"
# Only ever sent to /api/login and /api/login/mfa — nowhere else.
MFA_PENDING_PATH = "/api/login"
MFA_PENDING_TTL_SECONDS = 300


def _now() -> float:
    return time.time()


# ---------------------------------------------------------------------
# TOTP
# ---------------------------------------------------------------------

def generate_secret() -> str:
    return pyotp.random_base32(length=32)  # 160 bits


def _secret_aad(user_id: UUID) -> bytes:
    return b"ipmaze:user.mfa_secret:" + user_id.bytes


def seal_secret(user_id: UUID, secret: str) -> str:
    """What to store for a TOTP secret: encrypted, or as it is without a key."""
    return KEY_RING.encrypt(secret, _secret_aad(user_id)) if KEY_RING else secret


def open_secret(user_id: UUID, stored: str) -> str:
    """The TOTP secret of a stored value; SecretBoxError when no key opens it."""
    if not is_encrypted(stored):
        return stored
    if KEY_RING is None:
        raise SecretBoxError("A two-factor secret is encrypted and MFA_ENCRYPTION_KEYS is empty")
    return KEY_RING.decrypt(stored, _secret_aad(user_id))


def provisioning_uri(secret: str, username: str) -> str:
    """The otpauth:// URI an authenticator app enrols from (QR payload)."""
    return pyotp.TOTP(
        secret, digits=TOTP_DIGITS, interval=TOTP_STEP_SECONDS
    ).provisioning_uri(name=username, issuer_name=MFA_ISSUER)


def looks_like_totp(code: str) -> bool:
    return bool(_TOTP_RE.match(code.strip()))


def verify_totp(
    secret: str, code: str, last_used_step: Optional[int]
) -> Optional[int]:
    """Return the accepted time-step, or None.

    Checks the current step ± TOTP_VALID_WINDOW. A step at or before
    `last_used_step` is refused, so every code works exactly once even
    inside the acceptance window. The caller stores the returned step."""
    code = code.strip()
    if not _TOTP_RE.match(code):
        return None
    totp = pyotp.TOTP(secret, digits=TOTP_DIGITS, interval=TOTP_STEP_SECONDS)
    now_step = int(_now() // TOTP_STEP_SECONDS)
    for offset in range(-TOTP_VALID_WINDOW, TOTP_VALID_WINDOW + 1):
        step = now_step + offset
        if last_used_step is not None and step <= last_used_step:
            continue
        if hmac.compare_digest(totp.at(step * TOTP_STEP_SECONDS), code):
            return step
    return None


# ---------------------------------------------------------------------
# Recovery codes
# ---------------------------------------------------------------------

def generate_recovery_codes() -> list[str]:
    def chunk() -> str:
        return "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(5))

    return [
        "-".join(chunk() for _ in range(RECOVERY_CODE_GROUPS))
        for _ in range(RECOVERY_CODE_COUNT)
    ]


def _normalize_recovery_code(code: str) -> str:
    return code.strip().lower().replace("-", "").replace(" ", "")


def _recovery_digest(code: str) -> str:
    return hashlib.sha256(_normalize_recovery_code(code).encode()).hexdigest()


def hash_recovery_code(code: str) -> str:
    return _recovery_hasher.hash(_recovery_digest(code))


def _recovery_hash_matches(stored: str, digest: str) -> bool:
    # A bare digest: written by the version before, still serving next to
    # this one after the upgrade converted the rest.
    if not stored.startswith("$argon2"):
        return hmac.compare_digest(stored, digest)
    return _recovery_hasher.verify(digest, stored)


def serialize_recovery_hashes(hashes: list[str]) -> str:
    return json.dumps(hashes)


def load_recovery_hashes(raw: Optional[str]) -> list[str]:
    return json.loads(raw) if raw else []


def consume_recovery_code(raw_hashes: Optional[str], code: str) -> Optional[str]:
    """If `code` matches one of the stored hashes, return the serialized
    list WITHOUT it (the caller stores that back); otherwise None."""
    digest = _recovery_digest(code)
    hashes = load_recovery_hashes(raw_hashes)
    for i, h in enumerate(hashes):
        if _recovery_hash_matches(h, digest):
            return serialize_recovery_hashes(hashes[:i] + hashes[i + 1:])
    return None


# ---------------------------------------------------------------------
# Pending challenge (password accepted, code still due)
# ---------------------------------------------------------------------

def create_pending_token(user) -> str:
    """Short-lived, purpose-bound JWT carried by the `mfa_pending` cookie.
    `verify_jwt` refuses any token with a `purpose` claim, so this can
    never be used as a session even if someone moves it into the
    `access_token` cookie. `sv` pins it to the current session epoch."""
    payload = {
        "user_id": str(user.id),
        "sv": user.session_version,
        "purpose": "mfa",
        "exp": datetime.now(timezone.utc)
        + timedelta(seconds=MFA_PENDING_TTL_SECONDS),
    }
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def decode_pending_token(token: str) -> Optional[dict]:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        return None
    if payload.get("purpose") != "mfa" or not payload.get("user_id"):
        return None
    return payload


def set_pending_cookie(response: Response, token: str) -> None:
    set_security_cookie(
        response, MFA_PENDING_COOKIE, token, MFA_PENDING_TTL_SECONDS, path=MFA_PENDING_PATH
    )


def clear_pending_cookie(response: Response) -> None:
    clear_security_cookie(response, MFA_PENDING_COOKIE, path=MFA_PENDING_PATH)


# ---------------------------------------------------------------------
# The secrets already stored
# ---------------------------------------------------------------------
def _stored_secrets(session: Session) -> list[tuple[UUID, str]]:
    # Ordered, so that two replicas starting together can't deadlock.
    rows = session.exec(
        select(User.id, User.mfa_secret).where(col(User.mfa_secret).is_not(None)).order_by(User.id)
    ).all()
    session.commit()
    return [(user_id, stored) for user_id, stored in rows]


def _write_if_unchanged(session: Session, user_id: UUID, seen: str, **values) -> bool:
    """False when somebody changed the secret since it was read: theirs stays."""
    result = session.exec(
        update(User).where(col(User.id) == user_id, col(User.mfa_secret) == seen).values(**values)
    )
    return result.rowcount == 1


def reseal_secrets(session: Session) -> int:
    """Encrypt the secrets still in clear text and move the others to the first
    key. Returns how many it wrote. All or nothing: one secret no key opens
    raises before any write, because going on would lock its owner out."""
    opened, failures = [], []
    for user_id, stored in _stored_secrets(session):
        try:
            opened.append((user_id, stored, open_secret(user_id, stored)))
        except SecretBoxError as exc:
            failures.append(str(exc))
    if failures:
        raise SecretBoxError(
            f"{len(failures)} two-factor secret(s) can't be read: {'; '.join(sorted(set(failures)))}. "
            "Put the missing key back in MFA_ENCRYPTION_KEYS. Only if it is lost for good: "
            "`python -m mfa reset-unreadable` turns two-factor off for those accounts."
        )
    if KEY_RING is None:
        if opened:
            log.warning(
                "Two-factor secrets are stored in clear text: set MFA_ENCRYPTION_KEYS to encrypt them"
            )
        return 0
    sealed = [
        (user_id, stored, seal_secret(user_id, secret))
        for user_id, stored, secret in opened
        if not KEY_RING.is_current(stored)
    ]
    written = sum(
        _write_if_unchanged(session, user_id, stored, mfa_secret=new) for user_id, stored, new in sealed
    )
    session.commit()
    # Said at every start, and read back: it is how the operator knows that the
    # keys after the first one can go.
    current = [KEY_RING.is_current(stored) for _, stored in _stored_secrets(session)]
    log.info(
        "Two-factor secrets: %d under the first of %d key(s) in MFA_ENCRYPTION_KEYS, %d not",
        sum(current), KEY_RING.size, len(current) - sum(current),
    )
    return written


def _unreadable(session: Session) -> list[tuple[UUID, str]]:
    found = []
    for user_id, stored in _stored_secrets(session):
        try:
            open_secret(user_id, stored)
        except SecretBoxError:
            found.append((user_id, stored))
    return found


def reset_unreadable(session: Session) -> int:
    """Turn two-factor off for the accounts whose secret no key opens: they
    sign in with the password and set it up again. The recovery codes stay
    where the account has a passkey: they are for that one too."""
    has_passkey = exists().where(UserPasskey.user_id == User.id)
    reset = 0
    for user_id, stored in _unreadable(session):
        if _write_if_unchanged(
            session, user_id, stored,
            mfa_secret=None, mfa_enabled=False, mfa_enabled_at=None,
            mfa_recovery_codes=case((has_passkey, User.mfa_recovery_codes), else_=None),
            mfa_last_used_step=None,
        ):
            record_audit(
                session, category="security", action="auth.mfa.reset", actor_label="command line",
                target_type="user", target_id=str(user_id),
            )
            reset += 1
    session.commit()
    return reset


def main(argv: list[str]) -> int:
    if argv not in (["reset-unreadable"], ["reset-unreadable", "--yes"]):
        print("Usage: python -m mfa reset-unreadable [--yes]", file=sys.stderr)
        return 2
    with Session(engine) as session:
        if "--yes" in argv:
            print(f"Two-factor turned off for {reset_unreadable(session)} account(s).")
        else:
            print(
                f"{len(_unreadable(session))} account(s) have a two-factor secret that no key in "
                "MFA_ENCRYPTION_KEYS opens. Nothing was changed. If the key is lost for good, add "
                "--yes to turn two-factor off for them."
            )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

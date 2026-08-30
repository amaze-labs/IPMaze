"""Password recovery for local users (see routers/password_reset.py).

Threat model, in one place:

- **No enumeration.** The request endpoint answers the same body for any
  identifier, does the same work whether or not an account matched, sends
  the email from a background task so response time doesn't depend on it,
  and logs no identifier. Only the audit row (operator-only) names the user.
- **Token at rest is a hash.** 256 bits from ``secrets``, SHA-256 stored on
  the user row; a database leak does not yield usable links.
- **Short-lived, single-use, latest-wins.** 30 minutes; a new request
  replaces the previous token; a successful reset clears it.
- **A reset is a credential change**: ``session_version`` is bumped so
  every existing session is logged out; MFA enrolment is left untouched.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import os
import secrets

from sqlalchemy import func
from sqlmodel import Session, select

from models import User, normalize_email_address

TOKEN_TTL = dt.timedelta(minutes=30)
MAX_RECIPIENTS = 3          # several local accounts may share an email
_MAX_IDENTIFIER = 254


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def find_users(session: Session, identifier: str | None) -> list[User]:
    """Local users (with an email) matched by email — any case — or by
    exact username. Anything else, including a malformed email, is simply
    nobody; the caller answers the same either way."""
    ident = (identifier or "").strip()[:_MAX_IDENTIFIER]
    if not ident:
        return []
    if "@" in ident:
        try:
            normalized = normalize_email_address(ident)
        except ValueError:
            return []
        if not normalized:
            return []
        statement = select(User).where(func.lower(User.email) == normalized)
    else:
        statement = select(User).where(User.username == ident)
    users = [u for u in session.exec(statement).all() if u.password_hash and u.email]
    return users[:MAX_RECIPIENTS]


def issue(session: Session, user: User, now: dt.datetime) -> str:
    token = new_token()
    user.password_reset_token_hash = hash_token(token)
    user.password_reset_expires_at = now + TOKEN_TTL
    session.add(user)
    return token


def lookup(session: Session, token: str | None, now: dt.datetime) -> User | None:
    """The user a live token belongs to, or None. Does not consume it — the
    caller only does that once the new password passed the policy."""
    if not token or len(token) > 128:
        return None
    user = session.exec(
        select(User).where(User.password_reset_token_hash == hash_token(token))
    ).first()
    if user is None or not user.password_hash:
        return None
    expires = user.password_reset_expires_at
    if expires is None:
        return None
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=dt.timezone.utc)
    return user if expires > now else None


def clear(user: User) -> None:
    user.password_reset_token_hash = None
    user.password_reset_expires_at = None


def public_base_url(request) -> str:
    """Where the SPA lives, for the link in the email: ``PUBLIC_BASE_URL``
    when set, else the origin this request arrived on."""
    configured = os.getenv("PUBLIC_BASE_URL", "").strip().rstrip("/")
    return configured or str(request.base_url).rstrip("/")


def reset_link(base_url: str, token: str) -> str:
    return f"{base_url}/reset-password?token={token}"


def email_text(username: str, link: str) -> str:
    minutes = int(TOKEN_TTL.total_seconds() // 60)
    return (
        f"Hi {username},\n\n"
        f"Someone asked to reset the password of your IPMaze account. If it was you, open this link "
        f"within {minutes} minutes:\n\n{link}\n\n"
        "If you didn't ask for this, ignore this email — your password stays as it is and the link "
        "expires on its own.\n"
    )

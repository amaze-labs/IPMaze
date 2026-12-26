"""Password recovery for local users (see routers/password_reset.py).

Threat model, in one place:

- **No enumeration.** The request endpoint answers the same body for any
  identifier, does the same work whether or not an account matched, sends
  the email from a background task so response time doesn't depend on it,
  and logs no identifier. Only the audit row (operator-only) names the user.
- **Token at rest is a hash.** 256 bits from ``secrets``, SHA-256 stored on
  the user row; a database leak does not yield usable links.
- **Short-lived, single-use, latest-wins.** 30 minutes; a new request
  replaces the previous token; a successful reset clears it, in the same
  conditional UPDATE that sets the password (``consume``), so two
  concurrent confirms can't both succeed. A password change or a new
  email voids it too (``clear``).
- **A reset is a credential change**: ``session_version`` is bumped so
  every existing session is logged out; MFA enrolment and passkeys are left
  untouched, and the email says how many passkeys will go on signing in.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import secrets

from sqlalchemy import case, func, update
from sqlmodel import Session, select

from account_email import accounts_with_email
from models import User, normalize_email_address

TOKEN_TTL = dt.timedelta(minutes=30)
_MAX_IDENTIFIER = 254


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def find_user(session: Session, identifier: str | None) -> User | None:
    """The local user (with an email) matched by email — any case — or by
    exact username. Anything else, including a malformed email, is simply
    nobody; the caller answers the same either way. An address is one
    account's (#612); among accounts that shared it before the rule, it is
    the one that holds it, else the oldest."""
    ident = (identifier or "").strip()[:_MAX_IDENTIFIER]
    if not ident:
        return None
    if "@" in ident:
        try:
            address = normalize_email_address(ident)
        except ValueError:
            return None
        return next(iter(accounts_with_email(session, address)), None)
    return session.exec(
        select(User).where(
            User.username == ident,
            User.password_hash.is_not(None),
            User.email.is_not(None),
        )
    ).first()


def issue(session: Session, user: User, now: dt.datetime) -> str | None:
    """A new link's token, or None when the account's email or password
    changed since `user` was read: the mail would go to the mailbox the
    account has just left."""
    token = new_token()
    written = session.exec(
        update(User)
        .where(
            User.id == user.id,
            User.email == user.email,
            User.session_version == user.session_version,
        )
        .values(
            password_reset_token_hash=hash_token(token),
            password_reset_expires_at=now + TOKEN_TTL,
        )
        .execution_options(synchronize_session=False)
    ).rowcount
    return token if written == 1 else None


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


def consume(
    session: Session, user: User, token: str, password_hash: str, now: dt.datetime
) -> bool:
    """Spend the token and set the new password in ONE conditional UPDATE:
    only the request whose WHERE still finds the token's hash on the row
    writes, and the row count says which one it was (#409). Two confirms
    can both have passed ``lookup``; the loser changes nothing. Never set
    the attributes and let commit write them: that is last-write-wins, the
    final password a race. The expiry was checked by ``lookup`` and never
    changes for a given hash (a new request replaces the hash).

    The link was read in the account's mailbox, so it confirms the email too
    (#614), unless an older account holds it (no key, #612). An address still
    pending goes: whoever entered it knew the old password."""
    return session.exec(
        update(User)
        .where(User.id == user.id, User.password_reset_token_hash == hash_token(token))
        .values(
            password_hash=password_hash,
            session_version=User.session_version + 1,
            password_reset_token_hash=None,
            password_reset_expires_at=None,
            email_verified_at=case(
                (User.email_key.is_not(None), func.coalesce(User.email_verified_at, now)),
                else_=None,
            ),
            pending_email=None,
            email_token_hash=None,
            email_token_expires_at=None,
        )
        .execution_options(synchronize_session=False)
    ).rowcount == 1


def clear(session: Session, user: User) -> None:
    """Void a pending link: the password or the email it was sent for has
    changed (#543). ``consume`` clears it by itself. A statement of its own,
    like ``email_confirm.clear``: a link issued since `user` was read goes too."""
    session.exec(
        update(User)
        .where(User.id == user.id)
        .values(password_reset_token_hash=None, password_reset_expires_at=None)
        .execution_options(synchronize_session=False)
    )


def reset_link(base_url: str, token: str) -> str:
    return f"{base_url}/reset-password?token={token}"


def email_text(username: str, link: str, passkeys: int) -> str:
    minutes = int(TOKEN_TTL.total_seconds() // 60)
    kept = passkeys and (
        f"Your account has {passkeys} passkey{'s' if passkeys > 1 else ''} that will still sign in "
        "after the reset. If there is one you don't recognise, remove it in Settings. If Settings "
        "asks for something you don't have, whoever runs the installation can remove it for you.\n\n"
    )
    return (
        f"Hi {username},\n\n"
        f"Someone asked to reset the password of your IPMaze account. If it was you, open this link "
        f"within {minutes} minutes:\n\n{link}\n\n"
        f"{kept or ''}"
        "If you didn't ask for this, ignore this email — your password stays as it is and the link "
        "expires on its own.\n"
    )

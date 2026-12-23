"""Confirming an account's email through a link (#614, routers/email_confirm.py).

Local mode with email sending set up (``enabled``). A new address waits in
``User.pending_email`` and becomes ``User.email`` when the link sent to it is
opened, so what an account carries has received a mail.

- **The link** is like the password reset's: 256 bits, SHA-256 at rest,
  single-use, latest-wins, 24 hours. It belongs to the address it was sent to:
  a different pending address voids it.
- **A confirmed address stays** (``User.email_verified_at``). One that was only
  typed goes to the first account that confirms it.
- **The page never says that an address is taken.** The mailbox is told
  instead: an address another account confirmed gets a mail with no link.
- A password change or reset voids a pending address: whoever started it may
  be who the new password keeps out.
"""

from __future__ import annotations

import datetime as dt
import re

from fastapi import BackgroundTasks
from sqlalchemy import update
from sqlmodel import Session, select

import mailer
from account_email import accounts_with_email
from api_errors import api_error
from dependencies import auth_config
from models import User, email_key
from password_reset import hash_token, new_token
from rate_limit import mail_allowed

TOKEN_TTL = dt.timedelta(hours=24)


def enabled() -> bool:
    return auth_config.mode == "local" and mailer.configured()


def clear(session: Session, user: User) -> None:
    """Drop the pending address and its link. A statement of its own, not
    attributes: the ORM writes only what differs from the row as it was read,
    so an address that arrived since would stay."""
    session.exec(
        update(User)
        .where(User.id == user.id)
        .values(pending_email=None, email_token_hash=None, email_token_expires_at=None)
        .execution_options(synchronize_session=False)
    )


def confirmed_holder(session: Session, user: User, address: str) -> User | None:
    """Another account that confirmed this address."""
    return next(
        (
            other
            for other in accounts_with_email(session, address, except_user_id=user.id)
            if other.email_verified_at is not None
        ),
        None,
    )


def start(
    session: Session,
    user: User,
    address: str,
    background: BackgroundTasks,
    *,
    client: str,
    purpose: str = "confirm",
) -> None:
    """Make `address` the pending one and mail its link after the response;
    the caller commits. Raises, with nothing sent and a link already mailed
    still valid, when the mail budget (#458) is over or the account changed
    since `user` was read."""
    # Per client IP and address, like an invitation's workspace and address:
    # whoever types somebody else's address uses up their own share of it.
    if not mail_allowed(
        purpose, f"{client}:{address}",
        sender=str(user.id), address=address, client=client,
    ):
        raise api_error("email_link_limit")
    token = new_token()
    holder = confirmed_holder(session, user, address)
    if holder is None:
        token_hash = hash_token(token)
        expires = dt.datetime.now(dt.timezone.utc) + TOKEN_TTL
        subject = "Confirm your email for IPMaze"
        text = link_text(user.username, confirm_link(mailer.public_base_url(), token))
    else:
        token_hash = expires = None
        subject = "You already have an IPMaze account"
        text = held_text(holder.username, mailer.public_base_url())
    # The address and its link in ONE conditional UPDATE: a link never ends up
    # next to an address it wasn't mailed to, nor on an account whose password
    # changed after this request checked the old one.
    written = session.exec(
        update(User)
        .where(
            User.id == user.id,
            User.session_version == user.session_version,
            User.email.is_not_distinct_from(user.email),
            User.pending_email.is_not_distinct_from(user.pending_email),
        )
        .values(
            pending_email=address,
            email_token_hash=token_hash,
            email_token_expires_at=expires,
        )
        .execution_options(synchronize_session=False)
    ).rowcount
    if written != 1:
        raise api_error("database_busy", headers={"Retry-After": "1"})
    background.add_task(mailer.send, address, subject, text)


def lookup(session: Session, token: str | None, now: dt.datetime) -> User | None:
    """The user a live link belongs to, or None. Doesn't spend it."""
    if not token or len(token) > 128:
        return None
    user = session.exec(
        select(User).where(User.email_token_hash == hash_token(token))
    ).first()
    if user is None or not user.password_hash or not user.pending_email:
        return None
    expires = user.email_token_expires_at
    if expires is None:
        return None
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=dt.timezone.utc)
    return user if expires > now else None


def release(session: Session, holder: User) -> bool:
    """Take an unconfirmed address off the account that typed it. False when
    that account changed or confirmed it meanwhile."""
    return session.exec(
        update(User)
        .where(
            User.id == holder.id,
            User.email == holder.email,
            User.email_verified_at.is_(None),
        )
        .values(
            email=None,
            email_key=None,
            # A reset link already sent went to this mailbox (#543).
            password_reset_token_hash=None,
            password_reset_expires_at=None,
        )
        .execution_options(synchronize_session=False)
    ).rowcount == 1


def consume(session: Session, user: User, token: str, now: dt.datetime) -> bool:
    """Spend the link and set the address in ONE conditional UPDATE, like
    ``password_reset.consume``: of two confirms, or a confirm and a change of
    address, only one finds the hash still on the row. The mapper events don't
    see a bulk UPDATE, so the key is written here."""
    values: dict = {
        "email": user.pending_email,
        "email_key": email_key(user.pending_email),
        "email_verified_at": now,
        "pending_email": None,
        "email_token_hash": None,
        "email_token_expires_at": None,
    }
    if user.email != user.pending_email:
        # A reset link already sent sits in the mailbox the account leaves (#543).
        values |= {"password_reset_token_hash": None, "password_reset_expires_at": None}
    return session.exec(
        update(User)
        .where(
            User.id == user.id,
            User.email_token_hash == hash_token(token),
            User.pending_email == user.pending_email,
        )
        .values(**values)
        .execution_options(synchronize_session=False)
    ).rowcount == 1


def confirm_link(base_url: str, token: str) -> str:
    return f"{base_url}/confirm-email?token={token}"


def link_text(username: str, link: str) -> str:
    """The name is left out unless it is one plain word: this mail goes to an
    address nobody has proved, and a name can hold a sentence or a web address."""
    hours = int(TOKEN_TTL.total_seconds() // 3600)
    plain = re.fullmatch(r"[\w-]+", username) is not None
    hello = f"Hi {username}," if plain else "Hi,"
    account = f"your IPMaze account \"{username}\"" if plain else "your IPMaze account"
    return (
        f"{hello}\n\n"
        f"Open this link within {hours} hours to confirm this address for {account}:\n\n"
        f"{link}\n\n"
        "If that account isn't yours, ignore this email: nothing changes until the link is "
        "confirmed.\n"
    )


def held_text(username: str, base_url: str) -> str:
    return (
        f"Hi {username},\n\n"
        "Someone entered this address for another IPMaze account, but it already belongs to "
        f"yours, \"{username}\". Nothing has changed.\n\n"
        f"If it was you, sign in with that account:\n\n{base_url}/login\n\n"
        f"Forgot its password? Ask for a new one here:\n\n{base_url}/forgot-password\n\n"
        "If it wasn't you, ignore this email.\n"
    )

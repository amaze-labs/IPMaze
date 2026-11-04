"""Workspace invitations (#304): pending rows in ``tenant_invitation``.

What the admin typed is resolved server-side and never reported back, so
the create answer is the same whether or not an account matched. The token
in the emailed link is stored as a SHA-256 hash only.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import secrets
from dataclasses import dataclass
from typing import Optional
from uuid import UUID

from sqlalchemy import func
from sqlmodel import Session, select

from dependencies import auth_config
from models import TenantInvitation, User, normalize_email_address

TTL = dt.timedelta(days=7)
_MAX_IDENTIFIER = 254


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class Resolution:
    invitee: Optional[User]
    email: Optional[str]
    signup_allowed: bool


def resolve(session: Session, identifier: str, smtp: bool) -> Resolution:
    """What a typed identifier means. ``email`` is where the link goes:
    None when SMTP is off or there is nothing to send to."""
    ident = (identifier or "").strip()[:_MAX_IDENTIFIER]
    if "@" in ident:
        try:
            normalized = normalize_email_address(ident)
        except ValueError:
            normalized = None
        if not normalized:
            return Resolution(None, None, False)
        users = session.exec(
            select(User).where(func.lower(User.email) == normalized)
        ).all()
        email = normalized if smtp else None
        if len(users) == 1:
            return Resolution(users[0], email, False)
        if users:
            return Resolution(None, email, False)
        if auth_config.mode == "oidc":
            # With SSO only people who already have an account can be
            # invited: nothing is sent, the row just expires.
            return Resolution(None, None, False)
        return Resolution(None, email, True)
    user = session.exec(select(User).where(User.username == ident)).first() if ident else None
    if user is None:
        return Resolution(None, None, False)
    email = None
    if smtp and user.email:
        try:
            email = normalize_email_address(user.email)
        except ValueError:
            # An address stored before validation existed: not emailed,
            # and never a 500 — that would tell the admin it exists.
            email = None
    return Resolution(user, email or None, False)


def _aware(value: dt.datetime) -> dt.datetime:
    return value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)


def prune_expired(session: Session, tenant_id: UUID | None, now: dt.datetime) -> None:
    statement = select(TenantInvitation).where(TenantInvitation.expires_at <= now)
    if tenant_id is not None:
        statement = statement.where(TenantInvitation.tenant_id == tenant_id)
    for row in session.exec(statement).all():
        session.delete(row)


def live_by_token(
    session: Session, token: str | None, now: dt.datetime
) -> Optional[TenantInvitation]:
    if not token or len(token) > 128:
        return None
    inv = session.exec(
        select(TenantInvitation).where(TenantInvitation.token_hash == hash_token(token))
    ).first()
    if inv is None or _aware(inv.expires_at) <= now:
        return None
    return inv


def can_register(session: Session, inv: TenantInvitation) -> bool:
    """The link may create an account only for a sign-up invitation, in
    local auth mode, while nobody has taken that address meanwhile."""
    if not inv.signup_allowed or auth_config.mode != "local" or not inv.email:
        return False
    taken = session.exec(
        select(User.id).where(func.lower(User.email) == inv.email)
    ).first()
    return taken is None


def email_text(
    *,
    inviter: Optional[str],
    tenant_name: str,
    role: str,
    link: str,
    has_account: bool,
) -> tuple[str, str]:
    subject = f'You\'re invited to "{tenant_name}" on IPMaze'
    first = f'{inviter or "Someone"} invited you to the workspace "{tenant_name}" on IPMaze as {role}.'
    if has_account:
        action = "Open this link to accept or decline:"
    else:
        action = "Open this link to create your account and join:"
    body = (
        f"{first}\n\n{action}\n{link}\n\n"
        "It expires in 7 days. If you weren't expecting it, ignore this email."
    )
    return subject, body

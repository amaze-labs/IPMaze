"""Workspace invitations (#304): pending rows in ``tenant_invitation``.

What the admin typed is resolved server-side and never reported back, so
the create answer is the same whether or not an account matched. The token
in the emailed link is stored as a SHA-256 hash only.

An invitation typed as an EMAIL is never bound to an account (#410): a
profile email is nobody's proof of a mailbox — anyone can register with, or
change to, someone else's address. The emailed link is the only key, so an
email invitation needs mail; a USERNAME invitation is bound to that account
and shows in its app.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import secrets
from dataclasses import dataclass
from typing import Optional
from uuid import UUID

from sqlmodel import Session, select

import mailer
from api_errors import api_error
from dependencies import auth_config
from models import TenantInvitation, User, has_ended, normalize_email_address, normalize_mailable_email_address

TTL = dt.timedelta(days=7)
_MAX_IDENTIFIER = 254
_SITES_IN_MAIL = 10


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
    None when SMTP is off or there is nothing to send to.

    An email is never looked up among the accounts (#410): the link goes to
    the address, unbound, and whoever opens it — signed in, or signing up
    through it in local mode — joins. Without mail there is no link, so an
    email invitation is a 422 (invite by username): an answer that depends
    on the configuration only, never on which accounts exist."""
    ident = (identifier or "").strip()[:_MAX_IDENTIFIER]
    if "@" in ident:
        # The link is mailed there (#434): an answer about the typed text
        # alone, never about which accounts exist.
        if not ident.isascii():
            raise api_error("email_not_ascii")
        try:
            normalized = normalize_mailable_email_address(ident)
        except ValueError:
            normalized = None
        if not normalized:
            return Resolution(None, None, False)
        if not smtp:
            raise api_error("invitation_email_needs_mail")
        # In local mode the link may also create the account; with SSO an
        # account comes from the provider, so the link only joins one.
        return Resolution(None, normalized, auth_config.mode == "local")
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


def refuse_if_access_ended(inv: TenantInvitation) -> None:
    """The invitation is still good, the access it gives is not (#742): said,
    so that they ask for another one."""
    if has_ended(inv.access_ends_at):
        raise api_error("invitation_access_ended")


def is_email_invitation(inv: TenantInvitation) -> bool:
    """Typed as an email — the same test `resolve` makes."""
    return "@" in (inv.identifier or "")


def bound_user_id(inv: TenantInvitation) -> Optional[UUID]:
    """The account this invitation is for, or None when its link is the
    only key. An EMAIL invitation is never bound (#410), including a row
    bound by profile email before the fix — gone within its 7-day TTL, so
    no migration rewrites them."""
    if is_email_invitation(inv):
        return None
    return inv.invitee_user_id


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
    local auth mode. Not refused because some account already carries the
    address (#410): profile emails are unverified, and a squatter must not
    be able to keep the address's owner from signing up through the link
    that proves it."""
    return bool(inv.signup_allowed and auth_config.mode == "local" and inv.email)


def email_text(
    *,
    inviter: Optional[str],
    tenant_name: str,
    role: str,
    link: str,
    has_account: bool,
    can_sign_up: bool = False,
    access_ends_at: Optional[dt.datetime] = None,
    site_names: Optional[list[str]] = None,
) -> tuple[str, str]:
    """`has_account`: the invitation is bound to an account (a username
    invitation). An email invitation never says whether the address has
    one (#410): `can_sign_up` offers both ways."""
    tenant_name = mailer.one_line(tenant_name)
    subject = f'You\'re invited to "{tenant_name}" on IPMaze'
    first = f'{inviter or "Someone"} invited you to the workspace "{tenant_name}" on IPMaze as {role}.'
    if has_account or not can_sign_up:
        action = "Open this link to accept or decline:"
    else:
        action = "Open this link to sign in and join, or to create your account:"
    if access_ends_at is not None:
        # In UTC, and said: the reader's time zone isn't known here.
        end = access_ends_at.astimezone(dt.timezone.utc)
        first += f" Your access to the workspace ends on {end.day} {end:%B %Y at %H:%M} UTC."
    if site_names is not None:
        # A mail isn't the place for a long list; the app has it.
        names = ", ".join(mailer.one_line(n) for n in site_names[:_SITES_IN_MAIL])
        more = len(site_names) - _SITES_IN_MAIL
        first += f" You will see only these sites: {names}{f' and {more} more' if more > 0 else ''}."
    body = (
        f"{first}\n\n{action}\n{link}\n\n"
        "It expires in 7 days. If you weren't expecting it, ignore this email."
    )
    return subject, body

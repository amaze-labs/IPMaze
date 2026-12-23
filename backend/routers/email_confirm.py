"""The pages behind an email confirmation (local mode, SMTP configured).

404 when the feature is off, like password recovery. The two public routes
take the emailed link; the other two are the signed-in account's. See
``email_confirm.py`` for the rules.
"""

from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

import email_confirm as ec
from account_email import accounts_with_email
from api_errors import api_error
from audit import record_account_event, record_audit, request_fields
from dependencies import get_session, require_browser_session, verify_jwt
from logging_config import get_logger
from models import User
from rate_limit import email_confirm_limiter, enforce, rate_key

log = get_logger("email_confirm")
router = APIRouter()


class EmailLink(BaseModel):
    token: str


class EmailLinkRead(BaseModel):
    username: str
    email: str
    # Another account typed this address and never confirmed it: confirming
    # takes it from that one.
    moves: bool


def _require_enabled() -> None:
    if not ec.enabled():
        raise api_error("path_not_found")


def _by_link(session: Session, token: str) -> User:
    user = ec.lookup(session, token, dt.datetime.now(dt.timezone.utc))
    if user is None:
        raise api_error("email_link_invalid")
    if ec.confirmed_holder(session, user, user.pending_email) is not None:
        raise api_error("email_taken")
    return user


@router.post(
    "/api/auth/email-confirmation/lookup", response_model=EmailLinkRead, tags=["auth"]
)
def lookup_email_link(
    body: EmailLink,
    http_request: Request,
    session: Session = Depends(get_session),
):
    """Public: the account and the address an emailed link is about. It
    confirms nothing: a mail scanner opening the link must not either."""
    _require_enabled()
    enforce(email_confirm_limiter, f"email-confirm:ip:{rate_key(http_request)}")
    user = _by_link(session, body.token)
    return EmailLinkRead(
        username=user.username,
        email=user.pending_email,
        moves=bool(
            accounts_with_email(session, user.pending_email, except_user_id=user.id)
        ),
    )


@router.post("/api/auth/email-confirmation/confirm", tags=["auth"])
def confirm_email(
    body: EmailLink,
    http_request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Public: the link is the proof. The pending address becomes the
    account's email, and leaves an account that had never confirmed it."""
    _require_enabled()
    enforce(email_confirm_limiter, f"email-confirm:ip:{rate_key(http_request)}")
    user = _by_link(session, body.token)
    user_id, username = user.id, user.username
    changed = user.email != user.pending_email
    for holder in accounts_with_email(session, user.pending_email, except_user_id=user_id):
        if not ec.release(session, holder):
            session.rollback()
            raise api_error("email_taken")
        # Not the holder's doing: it is whoever has the link.
        record_audit(
            session, category="security", action="user.email.change",
            actor_label="link holder", target_type="user",
            target_id=str(holder.id), target_label=holder.username,
            metadata={"moved_by": "email_confirmation"}, **request_fields(http_request),
        )
    try:
        spent = ec.consume(session, user, body.token, dt.datetime.now(dt.timezone.utc))
    except IntegrityError:
        # Another account confirmed the same address at the same moment.
        session.rollback()
        raise api_error("email_taken")
    if not spent:
        session.rollback()
        raise api_error("email_link_invalid")
    record_account_event(
        http_request, session,
        action="user.email.change" if changed else "user.email.confirm",
        actor_user_id=user_id, actor_label=username,
    )
    session.commit()
    log.info("Email confirmed for user_id=%s", user_id)
    return {"detail": "Email confirmed."}


def _me(session: Session, http_request: Request, user_data: dict) -> User:
    _require_enabled()
    require_browser_session(http_request, "account_identity_browser_only")
    user = session.get(User, user_data["user_id"])
    if not user:
        raise api_error("user_not_found")
    return user


@router.post("/api/users/me/email-confirmation", tags=["users"])
def send_email_link(
    http_request: Request,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Mail the link again for the pending address or, with none pending, for
    the account's own email when it was never confirmed."""
    user = _me(session, http_request, user_data)
    address = user.pending_email or (None if user.email_verified_at else user.email)
    if not address or not user.password_hash:
        raise api_error("email_nothing_to_confirm")
    ec.start(session, user, address, background, client=rate_key(http_request))
    session.commit()
    return {"detail": "Confirmation link sent."}


@router.delete("/api/users/me/email-confirmation", tags=["users"])
def cancel_pending_email(
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Forget the pending address; the account keeps the email it has."""
    user = _me(session, http_request, user_data)
    ec.clear(session, user)
    session.commit()
    return {"detail": "Pending email removed."}

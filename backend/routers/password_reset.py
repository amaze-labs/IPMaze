"""Forgot-password endpoints (local auth mode, SMTP configured).

Both are public and answer 404 when the feature is off, so an instance
without email looks exactly like one that never had the routes. See
``password_reset.py`` for the threat model.
"""

from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from pydantic import BaseModel, Field
from sqlmodel import Session

import mailer
import password_reset as pr
from api_errors import api_error
from audit import record_account_event
from dependencies import assert_password_compliant, auth_config, get_password_hash, get_session
from logging_config import get_logger
from models import PASSWORD_MAX
import rate_limit
from rate_limit import (
    client_ip,
    enforce,
    password_reset_confirm_limiter,
    password_reset_request_limiter,
    rate_key,
)

log = get_logger("password_reset")
router = APIRouter()

# The one and only answer of the request endpoint — for a matched account,
# an unknown one, a malformed email, an empty string.
_GENERIC_ANSWER = "If an account with an email address matches, a reset link is on its way."


class ResetRequest(BaseModel):
    identifier: str = ""   # email (any case) or username; deliberately unconstrained


class ResetConfirm(BaseModel):
    token: str
    # The login's own bounds: past them the account could not sign in (#558).
    new_password: str = Field(min_length=1, max_length=PASSWORD_MAX)


def _require_enabled() -> None:
    if auth_config.mode == "oidc" or not mailer.configured():
        raise api_error("path_not_found")


@router.post("/api/auth/password-reset/request", tags=["auth"])
def request_password_reset(
    body: ResetRequest,
    http_request: Request,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
) -> dict:
    """Email a reset link to the account matching ``identifier`` — email or
    username. Always answers 200 with the same message: whether an account
    matched is not something this endpoint tells."""
    _require_enabled()
    enforce(password_reset_request_limiter, f"pwreset:ip:{rate_key(http_request)}")
    now = dt.datetime.now(dt.timezone.utc)
    users = pr.find_users(session, body.identifier)
    base = mailer.public_base_url()
    for user in users:
        # Over the reset mail budget for this address (#458): nothing is
        # issued, so the link already sent stays the valid one — someone
        # asking on another's behalf can't leave them with a dead link.
        if not rate_limit.mail_allowed("reset", user.email):
            log.warning("Password reset not sent: over the mail limit")
            pr.hash_token(pr.new_token())   # same work as the sent path
            continue
        token = pr.issue(session, user, now)
        # After the response — the caller can't time the SMTP round-trip.
        background.add_task(
            mailer.send, user.email, "Reset your IPMaze password",
            pr.email_text(user.username, pr.reset_link(base, token)),
        )
        record_account_event(
            http_request, session,
            action="auth.password_reset.requested",
            actor_user_id=user.id, actor_label=user.username,
            metadata={"ip": client_ip(http_request)},
        )
    if not users:
        pr.hash_token(pr.new_token())   # same work as the matched path
    session.commit()
    log.info("Password reset requested: %d recipient(s)", len(users))
    return {"detail": _GENERIC_ANSWER}


@router.post("/api/auth/password-reset/confirm", tags=["auth"])
def confirm_password_reset(
    body: ResetConfirm,
    http_request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Set a new password with a live token. The token is consumed only when
    the password passed the policy; every existing session is revoked."""
    _require_enabled()
    enforce(password_reset_confirm_limiter, f"pwreset-confirm:ip:{rate_key(http_request)}")
    now = dt.datetime.now(dt.timezone.utc)
    user = pr.lookup(session, body.token, now)
    if user is None:
        raise api_error("password_reset_link_invalid")
    assert_password_compliant(body.new_password)
    if not pr.consume(session, user, body.token, get_password_hash(body.new_password)):
        session.rollback()
        raise api_error("password_reset_link_invalid")
    record_account_event(
        http_request, session,
        action="auth.password_reset",
        actor_user_id=user.id, actor_label=user.username,
        metadata={"ip": client_ip(http_request)},
    )
    session.commit()
    log.info("Password reset completed for user_id=%s", user.id)
    return {"detail": "Password updated. You can sign in now."}

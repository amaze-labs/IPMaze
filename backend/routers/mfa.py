"""Two-factor authentication (TOTP + recovery codes) for LOCAL users.

Management routes (Settings → Security), all under /api/users/me/mfa:
    GET  /                → status
    POST /setup           → {password}        → {secret, otpauth_uri}
    POST /enable          → {code}            → {recovery_codes}
    POST /disable         → {password, code}  → {detail}
    POST /recovery-codes  → {code}            → {recovery_codes}

Rules shared by every management route (`_manageable_user`):
  - 403 in AUTH_MODE=oidc (the IdP owns MFA) and for OIDC-provisioned
    users (no password_hash) in local mode;
  - cookie session only: a request authenticated with an `ipmz_` API token
    is refused (403) — a leaked script token must not be able to change the
    second factor;
  - password re-auth on setup and disable; TOTP-only for regenerating
    recovery codes (a recovery code can't mint more recovery codes).

The login-side half (`POST /api/login/mfa`) lives here too; the `/api/login`
branch that issues the pending challenge is in routers/users.py.
"""

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import or_, update
from sqlmodel import Session

from api_errors import api_error
from audit import record_account_event
from dependencies import (
    auth_config,
    create_access_token,
    get_session,
    mark_signed_in,
    require_browser_session,
    set_access_token_cookie,
    verify_jwt,
    verify_password,
)
from logging_config import get_logger
from mfa import (
    MFA_PENDING_COOKIE,
    SecretBoxError,
    clear_pending_cookie,
    consume_recovery_code,
    decode_pending_token,
    generate_recovery_codes,
    generate_secret,
    hash_recovery_code,
    load_recovery_hashes,
    looks_like_totp,
    open_secret,
    provisioning_uri,
    seal_secret,
    serialize_recovery_hashes,
    verify_totp,
)
from models import MfaCodeRequest, MfaDisableRequest, MfaSetupRequest, User
from passkeys import session_claims
import rate_limit
from rate_limit import (
    enforce,
    mfa_login_ip_limiter,
    mfa_login_user_limiter,
    mfa_manage_limiter,
    rate_key,
    too_many,
)

log = get_logger("mfa")

router = APIRouter()

# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------

def _manageable_user(
    http_request: Request, session: Session, user_data: dict
) -> User:
    """The caller's User row, or 403 when MFA can't be managed here."""
    if auth_config.mode == "oidc":
        raise api_error("mfa_managed_by_idp")
    require_browser_session(http_request, "mfa_browser_only")
    user = session.get(User, user_data["user_id"])
    if user is None:
        raise api_error("user_not_found")
    if not user.password_hash:
        raise api_error("mfa_local_only")
    return user


def _throttle_manage(user: User) -> None:
    enforce(mfa_manage_limiter, f"mfa:manage:{user.id}")


def _require_password(user: User, password: str) -> None:
    if not verify_password(password, user.password_hash):
        raise api_error("mfa_password_incorrect")


# How many times a factor is re-checked after another request changed the
# row under it. Only a DIFFERENT factor spent meanwhile (another recovery
# code, a later TOTP step) can make a second look succeed; one retry covers
# it, the rest is headroom against a burst.
_CLAIM_ATTEMPTS = 3


def _claim(session: Session, user: User, condition, values: dict) -> bool:
    """Write the spent factor only if the row still holds what this request
    verified against: a conditional UPDATE whose row count says whether
    THIS request spent it (#408). Two requests can both have read the row
    and both passed the in-memory check; only one matches the WHERE. On a
    loss the row is re-read, so the caller checks again against what the
    winner wrote. Never set the attribute and let commit write it: that is
    last-write-wins, and both requests get a session."""
    claimed = session.exec(
        update(User)
        .where(User.id == user.id, condition)
        .values(**values)
        .execution_options(synchronize_session=False)
    ).rowcount
    session.refresh(user)
    return claimed == 1


def _totp_step(user: User, code: str, last_used_step: Optional[int]) -> Optional[int]:
    """`verify_totp` on the account's stored secret. One no key opens is the
    installation's problem, not a wrong code: nothing is counted or spent."""
    try:
        secret = open_secret(user.id, user.mfa_secret)
    except SecretBoxError as exc:
        log.error("Two-factor secret of user_id=%s can't be read: %s", user.id, exc)
        raise api_error("mfa_secret_unreadable") from None
    return verify_totp(secret, code, last_used_step)


def _claim_totp(session: Session, user: User, code: str) -> bool:
    """Accept a TOTP once: its step must still be newer than the last one
    used when the step is recorded, not only when it was read."""
    for _ in range(_CLAIM_ATTEMPTS):
        step = _totp_step(user, code, user.mfa_last_used_step)
        if step is None:
            return False
        newer = or_(User.mfa_last_used_step.is_(None), User.mfa_last_used_step < step)
        if _claim(session, user, newer, {"mfa_last_used_step": step}):
            return True
    return False


def _claim_recovery_code(session: Session, user: User, code: str) -> bool:
    """Spend a recovery code once: the set it is removed from must be the
    set it was found in (compare-and-swap on the stored list)."""
    for _ in range(_CLAIM_ATTEMPTS):
        seen = user.mfa_recovery_codes
        remaining = consume_recovery_code(seen, code)
        if remaining is None:
            return False
        if _claim(
            session, user, User.mfa_recovery_codes == seen,
            {"mfa_recovery_codes": remaining},
        ):
            return True
    return False


def _verify_any(session: Session, user: User, code: str) -> Optional[str]:
    """Check `code` as a TOTP (replay-guarded) or a recovery code (consumed)
    and spend it in the database, atomically. Returns "totp" |
    "recovery_code", or None when the code is wrong or was already spent —
    by an earlier request or a concurrent one. Run it before any other
    change to `user` in the transaction: it re-reads the row."""
    if looks_like_totp(code):
        return "totp" if _claim_totp(session, user, code) else None
    return "recovery_code" if _claim_recovery_code(session, user, code) else None


def _issue_recovery_codes(user: User) -> list[str]:
    codes = generate_recovery_codes()
    user.mfa_recovery_codes = serialize_recovery_hashes(
        [hash_recovery_code(c) for c in codes]
    )
    return codes


def _status(user: User) -> dict:
    return {
        "enabled": user.mfa_enabled,
        "enabled_at": user.mfa_enabled_at if user.mfa_enabled else None,
        "recovery_codes_remaining": (
            len(load_recovery_hashes(user.mfa_recovery_codes))
            if user.mfa_enabled
            else None
        ),
    }


# ---------------------------------------------------------------------
# Management routes
# ---------------------------------------------------------------------

@router.get("/api/users/me/mfa", tags=["users"])
def mfa_status(
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    user = _manageable_user(http_request, session, user_data)
    return _status(user)


@router.post("/api/users/me/mfa/setup", tags=["users"])
def mfa_setup(
    request: MfaSetupRequest,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Start enrolment: mint a secret and hand back the otpauth:// URI for
    the QR. Nothing is enforced until /enable confirms a code. Calling it
    again replaces the pending secret."""
    user = _manageable_user(http_request, session, user_data)
    _throttle_manage(user)
    if user.mfa_enabled:
        raise api_error("mfa_already_enabled_turn_off_first")
    _require_password(user, request.password)
    secret = generate_secret()
    user.mfa_secret = seal_secret(user.id, secret)
    session.add(user)
    session.commit()
    return {
        "secret": secret,
        "otpauth_uri": provisioning_uri(secret, user.username),
    }


@router.post("/api/users/me/mfa/enable", tags=["users"])
def mfa_enable(
    request: MfaCodeRequest,
    http_request: Request,
    response: Response,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Confirm the pending secret with a first code, switch MFA on, and
    return the recovery codes — shown once, stored hashed."""
    user = _manageable_user(http_request, session, user_data)
    _throttle_manage(user)
    if user.mfa_enabled:
        raise api_error("mfa_already_enabled")
    if not user.mfa_secret:
        raise api_error("mfa_setup_required")
    step = _totp_step(user, request.code, None)
    if step is None:
        raise api_error("mfa_invalid_code", status_code=403)

    user.mfa_enabled = True
    user.mfa_enabled_at = datetime.now(timezone.utc)
    user.mfa_last_used_step = step
    codes = _issue_recovery_codes(user)
    # Sessions opened before the second factor existed are dropped; the
    # caller's own cookie is re-issued below (same pattern as a password
    # change).
    user.session_version += 1
    session.add(user)
    record_account_event(
        http_request, session, action="auth.mfa.enabled",
        actor_user_id=user.id, actor_label=user.username,
    )
    session.commit()
    set_access_token_cookie(
        response,
        create_access_token(session_claims(
            # The same session, re-issued: opened the way it was.
            user, passkey=http_request.state.signed_in_with == "passkey"
        )),
    )
    log.info("MFA enabled for user_id=%s", user.id)
    return {"recovery_codes": codes}


@router.post("/api/users/me/mfa/disable", tags=["users"])
def mfa_disable(
    request: MfaDisableRequest,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    user = _manageable_user(http_request, session, user_data)
    _throttle_manage(user)
    if not user.mfa_enabled:
        raise api_error("mfa_not_enabled")
    _require_password(user, request.password)
    if _verify_any(session, user, request.code) is None:
        raise api_error("mfa_invalid_code", status_code=403)
    user.mfa_enabled = False
    user.mfa_enabled_at = None
    user.mfa_secret = None
    user.mfa_recovery_codes = None
    user.mfa_last_used_step = None
    session.add(user)
    record_account_event(
        http_request, session, action="auth.mfa.disabled",
        actor_user_id=user.id, actor_label=user.username,
    )
    session.commit()
    log.info("MFA disabled for user_id=%s", user.id)
    return {"detail": "Two-factor authentication disabled"}


@router.post("/api/users/me/mfa/recovery-codes", tags=["users"])
def mfa_regenerate_recovery_codes(
    request: MfaCodeRequest,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Replace the recovery-code set. TOTP only — a recovery code must not
    be able to mint a fresh set of recovery codes."""
    user = _manageable_user(http_request, session, user_data)
    _throttle_manage(user)
    if not user.mfa_enabled:
        raise api_error("mfa_not_enabled")
    if not _claim_totp(session, user, request.code):
        raise api_error("mfa_invalid_code", status_code=403)
    codes = _issue_recovery_codes(user)
    session.add(user)
    record_account_event(
        http_request, session, action="auth.mfa.recovery_codes_regenerated",
        actor_user_id=user.id, actor_label=user.username,
    )
    session.commit()
    return {"recovery_codes": codes}


# ---------------------------------------------------------------------
# Login, step 2
# ---------------------------------------------------------------------

@router.post("/api/login/mfa", tags=["users"])
def login_mfa(
    request: MfaCodeRequest,
    response: Response,
    http_request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Complete a login that /api/login left pending. Reads the
    `mfa_pending` cookie, verifies a TOTP (replay-guarded) or a recovery
    code (consumed), then mints the real session cookie and clears the
    challenge. A wrong code keeps the challenge so the user can retry
    within its 5-minute window; both limiters count every attempt."""
    enforce(mfa_login_ip_limiter, f"mfa:ip:{rate_key(http_request)}")

    token = http_request.cookies.get(MFA_PENDING_COOKIE)
    payload = decode_pending_token(token) if token else None
    if payload is None:
        raise api_error("mfa_challenge_expired")
    enforce(mfa_login_user_limiter, f"mfa:user:{payload['user_id']}")
    # Ten wrong one-time codes in a row close the step for a while, longer
    # each time (#473); checked before the code, so the right one waits too.
    # A recovery code still goes through: at 50 bits or more it can't be guessed
    # at 5 a minute, and it is the owner's way in while someone who has
    # the password keeps the account locked.
    totp = looks_like_totp(request.code)
    locked_for = rate_limit.mfa_lockout.retry_after(payload["user_id"]) if totp else None
    if locked_for is not None:
        raise too_many(locked_for)

    try:
        user = session.get(User, UUID(payload["user_id"]))
    except ValueError:
        user = None
    # A challenge outlives its usefulness when MFA was turned off or every
    # session was revoked (sv changed) in the meantime.
    if (
        user is None
        or not user.mfa_enabled
        or payload.get("sv") != user.session_version
    ):
        raise api_error("mfa_challenge_expired")

    method = _verify_any(session, user, request.code)
    if method is None:
        log.warning("Failed MFA code for user_id=%s", user.id)
        record_account_event(
            http_request, session, action="auth.login.mfa_failed",
            actor_user_id=user.id, actor_label=user.username,
        )
        if totp and rate_limit.mfa_lockout.failed(str(user.id)):
            log.warning("Second-factor step locked for user_id=%s", user.id)
            record_account_event(
                http_request, session, action="auth.login.mfa_locked",
                actor_user_id=user.id, actor_label=user.username,
            )
        session.commit()
        raise api_error("mfa_invalid_code")

    rate_limit.mfa_lockout.succeeded(str(user.id))
    mark_signed_in(session, user)
    record_account_event(
        http_request, session, action="auth.login.success",
        actor_user_id=user.id, actor_label=user.username,
        metadata={"mfa": method},
    )
    session.commit()

    set_access_token_cookie(
        response,
        create_access_token(session_claims(user, passkey=False)),
    )
    clear_pending_cookie(response)
    log.info("User logged in (mfa=%s): %s (id=%s)", method, user.username, user.id)
    return {
        "detail": "Logged in successfully",
        "username": user.username,
        "recovery_codes_remaining": (
            len(load_recovery_hashes(user.mfa_recovery_codes))
            if method == "recovery_code"
            else None
        ),
    }

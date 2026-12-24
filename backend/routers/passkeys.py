"""Passkeys (#663), for LOCAL accounts:

    POST /api/login/passkey/options  → what the browser asks a passkey with
    POST /api/login/passkey          → {credential} → as POST /api/login
    POST /api/users/me/passkeys/proof-options
                                     → the same, to confirm who is signed in

Signing in: no username, no password and no two-factor code: a passkey is
something the person has, and it checked who they are. Every refusal is the
same 401; the reason is only in the audit log. The answer to `proof-options`
goes to the route that asks for a proof (identity_proof.py).
"""

import json

from fastapi import APIRouter, Depends, Request, Response
from sqlmodel import Session, select
from webauthn import generate_authentication_options
from webauthn.helpers import options_to_json_dict
from webauthn.helpers.structs import (
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    UserVerificationRequirement,
)

import passkeys
from api_errors import api_error
from audit import record_account_event
from dependencies import (
    create_access_token,
    get_session,
    mark_signed_in,
    require_browser_session,
    set_access_token_cookie,
    verify_jwt,
)
from identity_proof import throttle_proofs
from logging_config import get_logger
from models import PasskeyLoginRequest, User, UserPasskey
from passkeys import session_claims
from rate_limit import enforce, passkey_login_limiter, passkey_options_limiter, rate_key

log = get_logger("passkeys")

router = APIRouter()

_TRANSPORTS = {transport.value for transport in AuthenticatorTransport}


@router.post("/api/login/passkey/options", tags=["users"])
def login_passkey_options(response: Response, http_request: Request) -> dict:
    """The options for `navigator.credentials.get()`, as JSON. They name no
    account and no passkey: the browser shows the ones it has for this site.
    The challenge in them is good for five minutes and one answer."""
    party = passkeys.required_relying_party()
    enforce(passkey_options_limiter, f"passkey-options:ip:{rate_key(http_request)}")
    options = options_to_json_dict(generate_authentication_options(
        rp_id=party.rp_id,
        challenge=passkeys.start_challenge(response, "login", None),
        timeout=passkeys.CHALLENGE_TTL_SECONDS * 1000,
        user_verification=UserVerificationRequirement.REQUIRED,
    ))
    options.pop("allowCredentials", None)  # always empty here
    return options


@router.post("/api/login/passkey", tags=["users"])
def login_passkey(
    request: PasskeyLoginRequest,
    response: Response,
    http_request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Passkey sign-in for the web app: `credential` is what the browser
    answered to `POST /api/login/passkey/options`, as JSON. Sets the session
    cookie, with no two-factor step."""
    passkeys.required_relying_party()
    enforce(passkey_login_limiter, f"passkey-login:ip:{rate_key(http_request)}")
    try:
        challenge = passkeys.take_challenge(http_request, response, session, "login", None)
        user, _ = passkeys.check_assertion(
            session, request.credential.model_extra, challenge, user=None
        )
    except passkeys.PasskeyRefused as refused:
        # No username, not even when the passkey is known (#311).
        log.warning("Failed passkey login attempt: %s", refused.reason)
        record_account_event(
            http_request, session,
            action="auth.login.failed",
            actor_user_id=None,
            actor_label="unknown user",
            metadata={"method": "passkey", "reason": refused.reason},
        )
        session.commit()
        raise api_error("passkey_login_failed") from None

    record_account_event(
        http_request, session,
        action="auth.login.success",
        actor_user_id=user.id,
        actor_label=user.username,
        metadata={"method": "passkey"},
    )
    mark_signed_in(session, user)
    session.commit()

    set_access_token_cookie(response, create_access_token(session_claims(user, passkey=True)))
    log.info("User logged in (passkey): %s (id=%s)", user.username, user.id)
    return {
        "detail": "Logged in successfully",
        "username": user.username,
    }


def _local_account(http_request: Request, session: Session, user_data: dict) -> User:
    """The caller's User row, or the refusal when it can't have passkeys. Says
    nothing of the address: a passkey made for an old one is still listed and
    removed where none can be used."""
    if passkeys.auth_config.mode == "oidc":
        raise api_error("passkey_managed_by_idp")
    require_browser_session(http_request, "passkey_browser_only")
    user = session.get(User, user_data["user_id"])
    if user is None:
        raise api_error("user_not_found")
    if not user.password_hash:
        raise api_error("mfa_local_only")
    return user


def _descriptor(passkey: UserPasskey) -> PublicKeyCredentialDescriptor:
    known = [t for t in json.loads(passkey.transports or "[]") if t in _TRANSPORTS]
    return PublicKeyCredentialDescriptor(
        id=passkey.credential_id, transports=[AuthenticatorTransport(t) for t in known]
    )


@router.post("/api/users/me/passkeys/proof-options", tags=["users"])
def passkey_proof_options(
    response: Response,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """The options for `navigator.credentials.get()`, as JSON, to confirm it is
    you with one of your own passkeys. Send the answer as `passkey` to the
    route that asks for it, within five minutes: it is good for one."""
    user = _local_account(http_request, session, user_data)
    party = passkeys.required_relying_party()
    throttle_proofs(user)
    mine = session.exec(
        select(UserPasskey).where(UserPasskey.user_id == user.id).order_by(UserPasskey.created_at)
    ).all()
    usable = [_descriptor(passkey) for passkey in mine if passkeys.is_usable(passkey)]
    if not usable:
        raise api_error("passkey_not_found")
    return options_to_json_dict(generate_authentication_options(
        rp_id=party.rp_id,
        challenge=passkeys.start_challenge(response, "proof", user),
        timeout=passkeys.CHALLENGE_TTL_SECONDS * 1000,
        allow_credentials=usable,
        user_verification=UserVerificationRequirement.REQUIRED,
    ))

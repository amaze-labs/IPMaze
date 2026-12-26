"""Passkeys (#663), for LOCAL accounts:

    POST /api/login/passkey/options  → what the browser asks a passkey with
    POST /api/login/passkey          → {credential} → as POST /api/login
    POST /api/users/me/passkeys/proof-options
                                     → the same, to confirm who is signed in
    GET  /api/users/me/passkeys      → the account's passkeys
    POST /api/users/me/passkeys/options
                                     → a proof → what the browser makes one with
    POST /api/users/me/passkeys      → {name, credential}
                                     → {passkey, recovery_codes}
    PATCH /api/users/me/passkeys/{id}        → {name} → the passkey
    POST /api/users/me/passkeys/{id}/remove  → a proof → {detail}

Signing in: no username, no password and no two-factor code: a passkey is
something the person has, and it checked who they are. Every refusal is the
same 401; the reason is only in the audit log. The answer to `proof-options`
goes to the route that asks for a proof (identity_proof.py).

The `/users/me` routes are a browser session's, never an API token's. Adding
and removing ask for `require_proof`; adding asks with its options, and the
challenge remembers how it was proved: a password alone stops being enough
when the account gets a strong factor meanwhile. Both hold the user's row
before they touch a passkey, and tell the owner by email when there is one.
Listing, renaming and removing need no address passkeys can be used at.
"""

import json
from datetime import datetime, timezone
from functools import partial
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select
from webauthn import generate_authentication_options, generate_registration_options
from webauthn.helpers import options_to_json_dict
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

import mailer
import passkeys
import rate_limit
from api_errors import api_error
from audit import record_account_event
from db_lock import hold_and_refresh
from dependencies import (
    create_access_token,
    get_session,
    mark_signed_in,
    revoke_session,
    set_access_token_cookie,
    verify_jwt,
)
from identity_proof import (
    drop_recovery_codes_if_unused,
    has_strong_factor,
    hold_while_signed_in,
    issue_first_recovery_codes,
    local_account,
    require_proof,
    throttle_proofs,
)
from logging_config import get_logger
from models import (
    IdentityProof,
    PasskeyAdded,
    PasskeyCreate,
    PasskeyLoginRequest,
    PasskeyRead,
    PasskeyUpdate,
    User,
    UserPasskey,
)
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
    # Before the commit, which lets the row go: a `session_version` written
    # after it must end this session too.
    token = create_access_token(session_claims(user, passkey=True))
    session.commit()

    set_access_token_cookie(response, token)
    log.info("User logged in (passkey): %s (id=%s)", user.username, user.id)
    return {
        "detail": "Logged in successfully",
        "username": user.username,
    }


# Says nothing of the address: a passkey made for an old one is still listed and
# removed where none can be used.
_local_account = partial(
    local_account,
    managed_by_idp="passkey_managed_by_idp",
    browser_only="passkey_browser_only",
    local_only="passkey_local_only",
)


def _mine(session: Session, user: User) -> list[UserPasskey]:
    return list(session.exec(
        select(UserPasskey).where(UserPasskey.user_id == user.id).order_by(UserPasskey.created_at)
    ).all())


def _my_passkey(session: Session, user: User, passkey_id: UUID) -> UserPasskey:
    """404 for somebody else's too: it isn't said that it exists."""
    found = session.exec(
        select(UserPasskey).where(UserPasskey.id == passkey_id, UserPasskey.user_id == user.id)
    ).first()
    if found is None:
        raise api_error("passkey_not_found")
    return found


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
    usable = [
        _descriptor(passkey) for passkey in _mine(session, user) if passkeys.is_usable(passkey)
    ]
    if not usable:
        raise api_error("passkey_not_found")
    return options_to_json_dict(generate_authentication_options(
        rp_id=party.rp_id,
        challenge=passkeys.start_challenge(response, "proof", user),
        timeout=passkeys.CHALLENGE_TTL_SECONDS * 1000,
        allow_credentials=usable,
        user_verification=UserVerificationRequirement.REQUIRED,
    ))


def _read(passkey: UserPasskey) -> PasskeyRead:
    reason = passkeys.unusable_reason(passkey)
    return PasskeyRead(
        **passkey.model_dump(include=PasskeyRead.model_fields.keys() - {"usable", "unusable_reason"}),
        usable=reason is None,
        unusable_reason=reason,
    )


def _audit(
    http_request: Request, session: Session, user: User, change: str, passkey: UserPasskey, **more
) -> None:
    record_account_event(
        http_request, session,
        action=f"auth.passkey.{change}",
        actor_user_id=user.id,
        actor_label=user.username,
        metadata={"passkey_id": str(passkey.id), "name": passkey.name} | more,
    )


def _tell_owner(
    background: BackgroundTasks, user: User, name: str, *, added: bool, when: datetime
) -> None:
    """An email about the change, sent after the response: it never fails the
    request, which has committed."""
    if not mailer.configured() or not user.email:
        return
    if not rate_limit.mail_allowed("passkey", user.email):
        log.warning("Passkey email not sent to user_id=%s: over the mail limit", user.id)
        return
    background.add_task(
        mailer.send, user.email,
        f"A passkey was {'added to' if added else 'removed from'} your IPMaze account",
        passkeys.email_text(user.username, name, added=added, when=when),
    )


@router.get("/api/users/me/passkeys", response_model=list[PasskeyRead], tags=["users"])
def list_passkeys(
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """The account's passkeys, oldest first. `usable` is false for one made for
    another address of this installation, or with an algorithm turned off, and
    `unusable_reason` says which: `address` or `algorithm`."""
    user = _local_account(http_request, session, user_data)
    return [_read(passkey) for passkey in _mine(session, user)]


@router.post("/api/users/me/passkeys/options", tags=["users"])
def new_passkey_options(
    request: IdentityProof,
    http_request: Request,
    response: Response,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """The options for `navigator.credentials.create()`, as JSON. Takes the
    password, with a code when the account has a second factor, or a passkey.
    Send the answer to `POST /api/users/me/passkeys` within five minutes: it is
    good for one."""
    user = _local_account(http_request, session, user_data)
    # Before the proof: a code isn't spent where no passkey can be made.
    party = passkeys.required_relying_party()
    throttle_proofs(user)
    method = require_proof(http_request, response, session, user, request)
    options = options_to_json_dict(generate_registration_options(
        rp_id=party.rp_id,
        rp_name="IPMaze",
        user_id=user.id.bytes,
        user_name=user.username,
        # After the proof: a passkey's challenge is in the same cookie.
        challenge=passkeys.start_challenge(response, "register", user, proved_by=method),
        timeout=passkeys.CHALLENGE_TTL_SECONDS * 1000,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
            _descriptor(passkey) for passkey in _mine(session, user) if passkey.rp_id == party.rp_id
        ],
        supported_pub_key_algs=passkeys.allowed_algorithms(),
    ))
    session.commit()  # what the proof spent
    return options


@router.post(
    "/api/users/me/passkeys", response_model=PasskeyAdded, status_code=201, tags=["users"]
)
def add_passkey(
    request: PasskeyCreate,
    http_request: Request,
    response: Response,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Add the passkey the browser made: `credential` is its answer to
    `POST /api/users/me/passkeys/options`, as JSON. This session is replaced by
    one opened with a passkey, the others stay. `recovery_codes` are shown once,
    and empty when the account has some already: those keep working."""
    user = _local_account(http_request, session, user_data)
    passkeys.required_relying_party()
    try:
        challenge, proved_by = passkeys.take_register_challenge(
            http_request, response, session, user
        )
        passkey = passkeys.check_registration(
            request.credential.model_extra, challenge, user=user, name=request.name
        )
    except passkeys.PasskeyRefused as refused:
        log.warning("Passkey not registered for user_id=%s: %s", user.id, refused.reason)
        raise api_error("passkey_registration_failed") from None

    # The user, then the passkey. What follows is true until the commit.
    hold_while_signed_in(http_request, session, user)
    # The options may have been asked for with a stolen password, before the
    # owner added a factor.
    if proved_by == "password" and has_strong_factor(session, user):
        raise api_error("factor_proof_required")
    count = session.exec(
        select(func.count()).select_from(UserPasskey).where(UserPasskey.user_id == user.id)
    ).one()
    if count >= passkeys.PASSKEY_LIMIT:
        raise api_error("passkey_limit_reached", limit=passkeys.PASSKEY_LIMIT)
    # The session opened below takes this one's place: a copy of its cookie must
    # not outlive a sign-out. Before the passkey, so that each conflict is told
    # from the other.
    revoke_session(session, http_request.state.session_token)
    try:
        session.flush()
    except IntegrityError:  # signed out meanwhile
        session.rollback()
        raise api_error("session_revoked") from None
    session.add(passkey)
    try:
        session.flush()
    except IntegrityError:  # the credential id is unique, whoever has it
        session.rollback()
        raise api_error("passkey_already_registered") from None

    if not user.mfa_enabled:
        # An enrolment left halfway: whoever started it knows that secret.
        user.mfa_secret = None
    codes = issue_first_recovery_codes(user)
    session.add(user)
    _audit(http_request, session, user, "added", passkey)
    added = PasskeyAdded(passkey=_read(passkey), recovery_codes=codes)
    token = create_access_token(session_claims(user, passkey=True))
    session.commit()

    set_access_token_cookie(response, token)
    _tell_owner(background, user, request.name, added=True, when=added.passkey.created_at)
    log.info("Passkey added for user_id=%s", user.id)
    return added


@router.patch("/api/users/me/passkeys/{passkey_id:uuid}", response_model=PasskeyRead, tags=["users"])
def rename_passkey(
    passkey_id: UUID,
    request: PasskeyUpdate,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Rename one of the caller's passkeys. The name is only for people: no
    proof is asked for."""
    user = _local_account(http_request, session, user_data)
    hold_and_refresh(session, user)  # the user before the passkey, as everywhere
    passkey = _my_passkey(session, user, passkey_id)
    previous, passkey.name = passkey.name, request.name
    session.add(passkey)
    _audit(http_request, session, user, "renamed", passkey, previous_name=previous)
    renamed = _read(passkey)
    session.commit()
    return renamed


@router.post("/api/users/me/passkeys/{passkey_id}/remove", tags=["users"])
def remove_passkey(
    passkey_id: UUID,
    request: IdentityProof,
    http_request: Request,
    response: Response,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Remove one of the caller's passkeys, and sign out every other session.
    Takes the password with a TOTP or a recovery code, or a passkey: the one
    removed will do. The recovery codes go with the account's last strong
    factor. A POST, because it has a body."""
    user = _local_account(http_request, session, user_data)
    throttle_proofs(user)
    method = require_proof(http_request, response, session, user, request)
    passkey = _my_passkey(session, user, passkey_id)
    name = passkey.name
    _audit(http_request, session, user, "removed", passkey)
    session.delete(passkey)
    drop_recovery_codes_if_unused(session, user)
    user.session_version += 1
    session.add(user)
    # The same session, re-issued.
    token = create_access_token(session_claims(user, passkey=method == "passkey"))
    session.commit()

    set_access_token_cookie(response, token)
    _tell_owner(background, user, name, added=False, when=datetime.now(timezone.utc))
    log.info("Passkey removed for user_id=%s", user.id)
    return {"detail": "Passkey removed"}

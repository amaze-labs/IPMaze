"""One rule for "prove it is you" (#663), asked before a way to sign in
changes: a hijacked session must not be enough to add one or to remove one.

  - a passkey, when one is sent, decides alone;
  - otherwise the password, plus a TOTP or a recovery code when the account
    has a strong factor: TOTP on, or any passkey.

The recovery codes belong to the account, not to TOTP: they are made with its
first strong factor and go with its last one.
"""

from typing import Literal, Optional

from fastapi import Request, Response
from sqlalchemy import and_, or_, update
from sqlalchemy.orm.exc import ObjectDeletedError
from sqlmodel import Session, select

import passkeys
from api_errors import api_error
from db_lock import hold_and_refresh
from dependencies import require_browser_session, session_is_over, verify_password
from logging_config import get_logger
from mfa import (
    SecretBoxError,
    consume_recovery_code,
    generate_recovery_codes,
    hash_recovery_code,
    load_recovery_hashes,
    looks_like_totp,
    open_secret,
    serialize_recovery_hashes,
    verify_totp,
)
from models import IdentityProof, PasskeyCredential, User, UserPasskey
from rate_limit import enforce, mfa_manage_limiter

log = get_logger("identity_proof")

# How many times a factor is re-checked after another request changed the
# row under it. Only a DIFFERENT factor spent meanwhile (another recovery
# code, a later TOTP step) can make a second look succeed; one retry covers
# it, the rest is headroom against a burst.
_CLAIM_ATTEMPTS = 3


def local_account(
    request: Request, session: Session, user_data: dict,
    *, managed_by_idp: str, browser_only: str, local_only: str,
) -> User:
    """The caller's row, or the refusal when their ways to sign in aren't
    managed here: each router names its own error codes."""
    if passkeys.auth_config.mode == "oidc":
        raise api_error(managed_by_idp)
    require_browser_session(request, browser_only)
    user = session.get(User, user_data["user_id"])
    if user is None:
        raise api_error("user_not_found")
    if not user.password_hash:
        raise api_error(local_only)
    return user


def hold_while_signed_in(request: Request, session: Session, user: User) -> None:
    """Hold the user's row until the commit (`hold_and_refresh`), and 401 when
    this browser session ended after `verify_jwt` accepted it: a password
    reset, a sign-out, here or everywhere. Call it after the last commit on the
    way and before the first write: whatever changes a way to sign in may hand
    out a new session, which must not outlive the end of the old one."""
    try:
        hold_and_refresh(session, user)
    except ObjectDeletedError:
        # The account was deleted meanwhile, and its sessions with it (#681).
        raise api_error("session_revoked") from None
    if session_is_over(session, user, request.state.session_token):
        raise api_error("session_revoked")


def throttle_proofs(user: User) -> None:
    """One limit for every route that asks for a proof, `proof-options`
    included. Wrong codes here never count in `mfa_lockout`: a hijacked session
    could close the owner's sign-in with them."""
    enforce(mfa_manage_limiter, f"mfa:manage:{user.id}")


# ---------------------------------------------------------------------
# Spending a code
# ---------------------------------------------------------------------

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


def totp_step(user: User, code: str, last_used_step: Optional[int]) -> Optional[int]:
    """`verify_totp` on the account's stored secret. One no key opens is the
    installation's problem, not a wrong code: nothing is counted or spent."""
    try:
        secret = open_secret(user.id, user.mfa_secret)
    except SecretBoxError as exc:
        log.error("Two-factor secret of user_id=%s can't be read: %s", user.id, exc)
        raise api_error("mfa_secret_unreadable") from None
    return verify_totp(secret, code, last_used_step)


def _claim_totp(session: Session, user: User, code: str) -> bool:
    """Accept a TOTP once: when the step is recorded it must still be newer
    than the last one used, and TOTP still on with the same secret, not only
    when they were read. Never while the enrolment is pending: whoever started
    it has that secret, the owner or not."""
    for _ in range(_CLAIM_ATTEMPTS):
        if not user.mfa_enabled:
            return False
        secret = user.mfa_secret
        step = totp_step(user, code, user.mfa_last_used_step)
        if step is None:
            return False
        still_good = and_(
            User.mfa_enabled,
            User.mfa_secret == secret,
            or_(User.mfa_last_used_step.is_(None), User.mfa_last_used_step < step),
        )
        if _claim(session, user, still_good, {"mfa_last_used_step": step}):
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


def spend_code(
    session: Session, user: User, code: str
) -> Optional[Literal["totp", "recovery_code"]]:
    """Check `code` as a TOTP (replay-guarded) or a recovery code (consumed)
    and spend it in the database, atomically. Returns None when the code is
    wrong or was already spent — by an earlier request or a concurrent one.
    Run it before any other change to `user` in the transaction: it re-reads
    the row."""
    if looks_like_totp(code):
        return "totp" if _claim_totp(session, user, code) else None
    return "recovery_code" if _claim_recovery_code(session, user, code) else None


# ---------------------------------------------------------------------
# The proof
# ---------------------------------------------------------------------

def has_strong_factor(session: Session, user: User) -> bool:
    """TOTP on, or any passkey. One made for an old address counts too: moving
    the installation must not make the password enough again."""
    return user.mfa_enabled or session.exec(
        select(UserPasskey.id).where(UserPasskey.user_id == user.id)
    ).first() is not None


def check_passkey(
    request: Request, response: Response, session: Session, user: User, passkey: PasskeyCredential
) -> None:
    """One of the account's own passkeys, or a 403. COMMITS `session`: hold the
    user's row after it, never before."""
    try:
        challenge = passkeys.take_challenge(request, response, session, "proof", user)
        passkeys.check_assertion(session, passkey.model_extra, challenge, user=user)
    except passkeys.PasskeyRefused as refused:
        log.warning("Passkey refused as a proof for user_id=%s: %s", user.id, refused.reason)
        raise api_error("passkey_proof_failed") from None


def require_proof(
    request: Request, response: Response, session: Session, user: User, proof: IdentityProof
) -> Literal["passkey", "totp", "recovery_code", "password"]:
    """The proof that was given, or a 403. Call it before changing anything: a
    passkey COMMITS `session`, and every path re-reads `user`. What it spends
    is written with the caller's commit.

    When it returns, this transaction holds the user's row and `user` is what
    the row says now: the proof was enough for THAT account, and it stays so
    until the commit, and this browser session is still valid
    (`hold_while_signed_in`). A check made on `user` before the call has to be
    made again. Whoever adds or removes a factor holds that row first
    (`hold_and_refresh`)."""
    if proof.passkey is not None:
        check_passkey(request, response, session, user, proof.passkey)
        hold_while_signed_in(request, session, user)
        return "passkey"
    if proof.password is None:
        raise api_error("identity_proof_required")
    # Before the code, so that a wrong password spends none.
    checked = user.password_hash
    if not verify_password(proof.password, checked):
        raise api_error("mfa_password_incorrect")
    method = "password"
    # Not held at the first look: a recovery code takes ten slow hashes to
    # check, and SQLite has one writer. Spending the code holds the row.
    strong = has_strong_factor(session, user)
    if not strong:
        hold_and_refresh(session, user)
        strong = has_strong_factor(session, user)
    if strong:
        if proof.code is None:
            raise api_error("factor_proof_required")
        method = spend_code(session, user, proof.code)
        if method is None:
            raise api_error("mfa_invalid_code", status_code=403)
    hold_while_signed_in(request, session, user)
    if user.password_hash != checked:
        raise api_error("mfa_password_incorrect")
    return method


def require_factor_for_new_codes(
    request: Request, response: Response, session: Session, user: User, proof: IdentityProof
) -> None:
    """What new recovery codes ask for: a passkey, or a TOTP code alone. Not a
    recovery code, which could make more of itself for ever; the password is
    not needed. For an account with a strong factor, to be checked again
    after the call: it leaves the user's row held and re-read, like
    `require_proof`."""
    if proof.passkey is not None:
        check_passkey(request, response, session, user, proof.passkey)
    elif proof.code is not None:
        if not _claim_totp(session, user, proof.code):
            raise api_error("mfa_invalid_code", status_code=403)
    elif proof.password is not None:
        raise api_error("factor_proof_required")
    else:
        raise api_error("identity_proof_required")
    hold_while_signed_in(request, session, user)


def issue_recovery_codes(user: User) -> list[str]:
    """New codes in place of the account's, shown once. The caller holds the
    row, and commits."""
    codes = generate_recovery_codes()
    user.mfa_recovery_codes = serialize_recovery_hashes([hash_recovery_code(c) for c in codes])
    return codes


def issue_first_recovery_codes(user: User) -> list[str]:
    """`issue_recovery_codes` for a factor just added: nothing when the account
    has codes left, from another factor. Those keep working."""
    return [] if load_recovery_hashes(user.mfa_recovery_codes) else issue_recovery_codes(user)


def drop_recovery_codes_if_unused(session: Session, user: User) -> None:
    """Call it after TOTP is turned off or a passkey removed, in the same
    transaction. It holds the user's row: of two requests that remove the last
    two factors at once, the second sees what the first did."""
    hold_and_refresh(session, user)
    if not has_strong_factor(session, user):
        user.mfa_recovery_codes = None
        session.add(user)


def turn_totp_off(session: Session, user: User) -> None:
    """The authenticator app no longer signs this account in: in Settings and
    from the command line, on a row the caller holds."""
    user.mfa_enabled = False
    user.mfa_enabled_at = None
    user.mfa_secret = None
    user.mfa_last_used_step = None
    session.add(user)
    drop_recovery_codes_if_unused(session, user)

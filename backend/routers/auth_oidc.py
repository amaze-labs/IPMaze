"""OpenID Connect Authorization Code + PKCE flow.

Only registered (in main.py) when AUTH_MODE=oidc. Two routes:

  GET /api/auth/oidc/login    — kicks the flow off (redirect to the IdP).
  GET /api/auth/oidc/callback — receives the auth code, exchanges it for
                                 tokens, validates the ID token, provisions
                                 the local user, and sets the standard
                                 IPMaze JWT cookie.

State (CSRF), nonce (replay) and PKCE code_verifier all live in a single
signed HttpOnly cookie (the OIDC state cookie, 10-min TTL) so the backend stays
stateless across the IdP round-trip — no Redis / DB session table needed.
"""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlencode

import httpx
import jwt as pyjwt
from joserfc import jwt as jose_jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from joserfc.jwt import JWTClaimsRegistry
from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from dependencies import (
    ALGORITHM,
    COOKIE_SECURE,
    OIDC_STATE_TTL_SECONDS,
    SECRET_KEY,
    auth_config,
    clear_security_cookie,
    create_access_token,
    engine,
    get_session,
    mark_signed_in,
    set_access_token_cookie,
    set_security_cookie,
)
from audit import record_audit, request_fields
from logging_config import get_logger
from models import USERNAME_MAX, User, normalize_email_address

log = get_logger("auth_oidc")

router = APIRouter()

# `__Host-` over HTTPS (#417): only this host can set it, so a sibling
# subdomain can't plant a state of its own for the callback to trust.
OIDC_STATE_COOKIE = "__Host-ipmaze_oidc_state" if COOKIE_SECURE else "ipmaze_oidc_state"
# Cookie TTL is configurable via the OIDC_STATE_TTL_SECONDS env var
# (default 600s) — imported from dependencies above.

# Legacy opt-in: when true, the first OIDC login whose username matches an
# existing local account (oidc_sub NULL) and whose VERIFIED email equals the
# account's (#310, `_may_link_local`) silently claims that account —
# including all its sites/networks/tokens. That lets anyone who controls a
# matching username at the IdP take over a pre-existing local account, so
# the default is OFF: the OIDC arrival gets a fresh user instead (8-hex
# suffix on collision, the normal rule). Every link performed under this
# flag is recorded as a security audit row (oidc.account_linked).
OIDC_LINK_LOCAL_BY_USERNAME = (
    os.getenv("OIDC_LINK_LOCAL_BY_USERNAME", "false").lower() == "true"
)

# Per-process caches for the IdP discovery doc and its JWKS. Refreshed on
# process restart; key rotation requires a backend restart, which is fine
# for v1 (rotations happen on the order of months).
_discovery_cache: Optional[Dict[str, Any]] = None
_jwks_cache: Optional[Dict[str, Any]] = None


class _OidcError(Exception):
    """Internal sentinel — surfaces as a redirect to `/login?oidc_error=…`
    so we never leak token contents, secrets, or tracebacks into the
    URL.

    Carries a server-controlled `code` slug that the SPA maps to a
    human-readable line. The slug is always one of a closed
    enumeration (see the `code=` arguments at each raise site below
    and the matching switch in `LoginPage.tsx`); never a free-form
    string sourced from a caller or the IdP.
    """

    def __init__(self, message: str, code: str = "oidc_callback_failed"):
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------------
# Discovery + JWKS (lazy, cached for the process lifetime)
# ---------------------------------------------------------------------

async def _get_discovery() -> Dict[str, Any]:
    global _discovery_cache
    if _discovery_cache is None:
        assert auth_config.oidc is not None
        url = auth_config.oidc.issuer + "/.well-known/openid-configuration"
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url)
        resp.raise_for_status()
        _discovery_cache = resp.json()
    return _discovery_cache


async def _get_jwks() -> Dict[str, Any]:
    global _jwks_cache
    if _jwks_cache is None:
        discovery = await _get_discovery()
        jwks_uri = discovery.get("jwks_uri")
        if not jwks_uri:
            raise _OidcError(
                "discovery document is missing jwks_uri",
                code="discovery_failed",
            )
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(jwks_uri)
        resp.raise_for_status()
        _jwks_cache = resp.json()
    return _jwks_cache


async def _get_userinfo(access_token: str) -> Dict[str, Any]:
    discovery = await _get_discovery()
    userinfo_endpoint = discovery.get("userinfo_endpoint")
    if not userinfo_endpoint:
        return {}

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            userinfo_endpoint,
            headers={
                "Accept": "application/json",
                "Authorization": f"Bearer {access_token}",
            },
        )
    if resp.status_code != 200:
        log.warning(
            "OIDC userinfo endpoint returned %s",
            resp.status_code,
        )
        return {}

    try:
        data = resp.json()
    except ValueError:
        log.warning("OIDC userinfo endpoint returned non-JSON payload")
        return {}

    return data if isinstance(data, dict) else {}


# ---------------------------------------------------------------------
# PKCE + state cookie helpers
# ---------------------------------------------------------------------

def _generate_pkce() -> Tuple[str, str]:
    """Return (code_verifier, code_challenge) using S256.

    RFC 7636 requires the verifier to be 43-128 chars of [A-Z a-z 0-9 -._~]
    — `token_urlsafe(64)` gives ~86 chars from that alphabet."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _encode_state_cookie(payload: Dict[str, Any]) -> str:
    """Sign {state, nonce, code_verifier} with the existing SECRET_KEY so the
    cookie is tamper-proof — no separate signing key to manage."""
    to_encode = {
        **payload,
        "exp": datetime.now(timezone.utc)
        + timedelta(seconds=OIDC_STATE_TTL_SECONDS),
    }
    return pyjwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def _decode_state_cookie(token: str) -> Dict[str, Any]:
    return pyjwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])


# ---------------------------------------------------------------------
# Claim resolution
# ---------------------------------------------------------------------

def _resolve_username(claims: Dict[str, Any]) -> str:
    """Username fallback chain: configured claim → preferred_username → email → sub."""
    assert auth_config.oidc is not None
    chain = [
        auth_config.oidc.username_claim,
        "preferred_username",
        "email",
        "sub",
    ]
    seen: set[str] = set()
    for key in chain:
        if key in seen:
            continue
        seen.add(key)
        value = claims.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    raise _OidcError(
        "could not derive a username from the ID token claims",
        code="missing_username_claim",
    )


def _resolve_full_name(claims: Dict[str, Any]) -> Optional[str]:
    name = claims.get("name")
    if isinstance(name, str) and name.strip():
        return name.strip()
    given = claims.get("given_name")
    family = claims.get("family_name")
    parts = [
        p.strip()
        for p in (given, family)
        if isinstance(p, str) and p.strip()
    ]
    if parts:
        return " ".join(parts)
    return None


def _allowlist_verdict(
    claims: Dict[str, Any], email: Optional[str], allowed: Tuple[str, ...]
) -> Optional[str]:
    """None when `OIDC_ALLOWED_EMAILS` lets this login in, else the error
    slug. A listed email the provider marks unverified is refused (#307):
    with a provider that lets a user type any address, `email` alone is a
    claim anyone can make. Only an explicit `false` refuses (some providers
    send it as the string "false"); a provider that never sends the claim,
    like Microsoft Entra ID by default, is trusted as before — refusing a
    missing flag would lock every allowlisted login out there."""
    if not allowed:
        return None
    if not isinstance(email, str) or email.lower() not in allowed:
        return "email_not_allowed"
    verified = claims.get("email_verified")
    if verified is False or (isinstance(verified, str) and verified.strip().lower() == "false"):
        return "email_not_verified"
    return None


def _may_link_local(
    existing: Optional[User], claims: Dict[str, Any], email: Optional[str]
) -> bool:
    """Whether `OIDC_LINK_LOCAL_BY_USERNAME` may hand this provider identity
    the local account `existing` (found by username). The username claim
    alone is not enough (#310): `preferred_username` is neither unique nor
    stable and many providers let the user edit it. The provider must also
    assert a VERIFIED email (`email_verified` true, or the string "true")
    equal to the local account's. Strict on purpose, unlike the allowlist:
    this merges two identities, so a missing flag does not count. A local
    account without an email is never linked."""
    if existing is None or existing.oidc_sub is not None:
        return False
    if not OIDC_LINK_LOCAL_BY_USERNAME:
        return False
    verified = claims.get("email_verified")
    if verified is not True and not (
        isinstance(verified, str) and verified.strip().lower() == "true"
    ):
        return False
    if not email or not existing.email:
        return False
    return email.strip().lower() == existing.email.strip().lower()


def _resolve_email(claims: Dict[str, Any]) -> Optional[str]:
    value = claims.get("email")
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return normalize_email_address(value)
    except ValueError:
        log.warning("OIDC ID token returned an invalid email claim: %r", value)
        return None


def _sync_oidc_profile(
    session: Session,
    user: User,
    username: str,
    full_name: Optional[str],
    email: Optional[str],
) -> None:
    assert auth_config.oidc is not None

    if auth_config.oidc.profile_editing_enabled:
        if full_name and not user.full_name:
            user.full_name = full_name
        if email and not user.email:
            user.email = email
        return

    if username != user.username:
        existing = session.exec(select(User).where(User.username == username)).first()
        if existing is None or existing.id == user.id:
            user.username = username
        else:
            unique_username = _disambiguate_username(session, username)
            if unique_username != username:
                log.info(
                    "OIDC username sync collision: %r -> %r (sub=%s)",
                    username,
                    unique_username,
                    user.oidc_sub,
                )
            user.username = unique_username

    if full_name is not None:
        user.full_name = full_name
    if email is not None:
        user.email = email


def _disambiguate_username(session: Session, base: str) -> str:
    """Return a username free in the User table.

    Tries `base` first (covers ~all real cases). On collision appends a
    random 8-char hex suffix: `alice` → `alice-a3f9c1d2`. With 16^8
    combinations a second collision is statistically irrelevant; we still
    retry a handful of times as a paranoia cap before giving up."""
    # Fast path: untouched name is free.
    first = session.exec(select(User).where(User.username == base)).first()
    if first is None:
        return base
    # Collision path: clamp the base so "base-XXXXXXXX" (9 extra chars)
    # still fits in the column's max_length.
    if len(base) > USERNAME_MAX - 9:
        base = base[: USERNAME_MAX - 9]
    # Random suffix until free (capped at 8 tries — astronomical odds of
    # needing more than the first one).
    for _ in range(8):
        candidate = f"{base}-{secrets.token_hex(4)}"
        existing = session.exec(
            select(User).where(User.username == candidate)
        ).first()
        if existing is None:
            return candidate
    raise _OidcError(
        f"could not find a free username derived from {base!r}",
        code="provisioning_failed",
    )


# ---------------------------------------------------------------------
# ID token validation (authlib for signature + standard claims + nonce)
# ---------------------------------------------------------------------

async def _validate_id_token(
    id_token: str, expected_nonce: str
) -> Dict[str, Any]:
    global _jwks_cache
    assert auth_config.oidc is not None
    discovery = await _get_discovery()

    # Signature verification with a one-shot JWKS refresh: the per-process
    # JWKS cache lives for the whole process, so an IdP key rotation makes
    # every login fail with an unknown kid until a restart. On the first
    # signature/kid error, drop the cache, refetch, and try once more.
    token = None
    for attempt in range(2):
        jwks_raw = await _get_jwks()
        try:
            key_set = KeySet.import_key_set(jwks_raw)
            token = jose_jwt.decode(id_token, key_set)
            break
        except (JoseError, ValueError) as exc:
            if attempt == 0:
                log.info(
                    "ID token signature check failed (%s) — refreshing "
                    "JWKS and retrying once",
                    exc,
                )
                _jwks_cache = None
                continue
            raise _OidcError(
                f"ID token validation failed: {exc}",
                code="id_token_invalid",
            )

    try:
        claims_registry = JWTClaimsRegistry(
            iss={
                "essential": True,
                "value": discovery.get("issuer", auth_config.oidc.issuer),
            },
            aud={
                "essential": True,
                "value": auth_config.oidc.client_id,
            },
        )
        # validate() checks exp/iat/nbf plus the essential iss/aud above.
        claims_registry.validate(token.claims)
    except (JoseError, ValueError) as exc:
        raise _OidcError(
            f"ID token validation failed: {exc}",
            code="id_token_invalid",
        )

    claims = token.claims
    # `nonce` is OIDC-specific and not part of the JWT claims registry,
    # so we still compare it manually against the value we issued in
    # the login redirect.
    if claims.get("nonce") != expected_nonce:
        raise _OidcError("nonce mismatch in ID token", code="nonce_mismatch")

    return dict(claims)


# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------

# `_OidcError.code` slugs that represent a real authentication attempt
# (a verifiable identity context was present) rather than a transport /
# protocol hiccup. Only these get an `auth.login.failed` audit row in the
# callback's exception handler. `email_not_allowed` is audited at its own
# raise site (where the email/sub are still in scope), so it is *not*
# listed here to avoid double-recording.
_AUDITABLE_FAILURE_CODES = {"id_token_invalid", "nonce_mismatch"}


def _audit_oidc_login_failed(
    request: Request, *, reason: str, actor_label: str
) -> None:
    """Best-effort account-level (`tenant_id` NULL, category "security")
    audit of a failed SSO login.

    Uses a *fresh* session because failure paths may run after the request
    session was rolled back (e.g. provisioning IntegrityError). Never raises
    — auditing must not break the redirect back to the SPA."""
    try:
        with Session(engine) as audit_session:
            record_audit(
                audit_session,
                category="security",
                action="auth.login.failed",
                tenant_id=None,
                actor_user_id=None,
                actor_label=actor_label,
                metadata={"method": "oidc", "reason": reason},
                **request_fields(request),
            )
            audit_session.commit()
    except Exception:
        log.warning(
            "Failed to record OIDC login-failed audit (reason=%s)",
            reason,
            exc_info=True,
        )


def _redirect_with_error(error_code: str) -> RedirectResponse:
    """Redirect back to the SPA login with a stable error slug in
    `?oidc_error=…`. The state cookie is always cleared on error paths.

    `error_code` MUST be a member of the closed enumeration agreed with
    the SPA (`LoginPage.tsx::describeError`). Unknown codes degrade to
    a generic line on the SPA side; never echo a free-form string.
    """
    resp = RedirectResponse(
        f"/login?oidc_error={error_code}", status_code=302
    )
    clear_security_cookie(resp, OIDC_STATE_COOKIE, samesite="lax")
    return resp


# ---------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------

@router.get("/api/auth/oidc/login", tags=["auth"])
async def oidc_login() -> RedirectResponse:
    """Start the OIDC Authorization Code + PKCE flow."""
    assert auth_config.oidc is not None
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    code_verifier, code_challenge = _generate_pkce()

    state_cookie = _encode_state_cookie(
        {"state": state, "nonce": nonce, "code_verifier": code_verifier}
    )

    try:
        discovery = await _get_discovery()
    except Exception:
        log.exception("OIDC discovery fetch failed")
        return _redirect_with_error("discovery_failed")
    authorize_endpoint = discovery.get("authorization_endpoint")
    if not authorize_endpoint:
        log.error("OIDC discovery is missing authorization_endpoint")
        return _redirect_with_error("discovery_failed")

    params = urlencode(
        {
            "response_type": "code",
            "client_id": auth_config.oidc.client_id,
            "redirect_uri": auth_config.oidc.redirect_uri,
            "scope": auth_config.oidc.scopes,
            "state": state,
            "nonce": nonce,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
    )
    redirect = RedirectResponse(
        f"{authorize_endpoint}?{params}", status_code=302
    )
    # MUST be "lax" — the IdP -> /callback redirect is cross-site, so
    # "strict" would strip the cookie before we ever see it back.
    set_security_cookie(
        redirect, OIDC_STATE_COOKIE, state_cookie, OIDC_STATE_TTL_SECONDS, samesite="lax"
    )
    return redirect


@router.get("/api/auth/oidc/callback", tags=["auth"])
async def oidc_callback(
    request: Request,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    session: Session = Depends(get_session),
) -> RedirectResponse:
    """Receive the auth code, swap for tokens, validate, provision the local
    user, set the IPMaze auth cookie. Failures collapse to a
    /login?oidc_error=<slug> redirect, where the slug identifies the
    specific failure (see `_OidcError.code` and `LoginPage.tsx`)."""
    try:
        return await _oidc_callback_impl(request, code, state, error, session)
    except _OidcError as exc:
        log.warning("OIDC callback failed (%s): %s", exc.code, exc)
        if exc.code in _AUDITABLE_FAILURE_CODES:
            _audit_oidc_login_failed(
                request, reason=exc.code, actor_label="oidc"
            )
        return _redirect_with_error(exc.code)
    except Exception:
        log.exception("Unhandled OIDC callback error")
        return _redirect_with_error("oidc_callback_failed")


async def _oidc_callback_impl(
    request: Request,
    code: Optional[str],
    state: Optional[str],
    error: Optional[str],
    session: Session,
) -> RedirectResponse:
    assert auth_config.oidc is not None
    if error:
        raise _OidcError(f"IdP returned error={error!r}", code="idp_error")
    if not code or not state:
        raise _OidcError(
            "missing code or state in callback", code="invalid_state_cookie"
        )

    cookie_value = request.cookies.get(OIDC_STATE_COOKIE)
    if not cookie_value:
        raise _OidcError(
            "missing oidc_state cookie", code="missing_state_cookie"
        )
    try:
        state_payload = _decode_state_cookie(cookie_value)
    except pyjwt.PyJWTError as exc:
        raise _OidcError(
            f"invalid oidc_state cookie: {exc}", code="invalid_state_cookie"
        )

    if state_payload.get("state") != state:
        raise _OidcError("state mismatch", code="state_mismatch")
    code_verifier = state_payload.get("code_verifier")
    nonce = state_payload.get("nonce")
    if not code_verifier or not nonce:
        raise _OidcError(
            "oidc_state cookie missing code_verifier or nonce",
            code="invalid_state_cookie",
        )

    # ---- token exchange
    discovery = await _get_discovery()
    token_endpoint = discovery.get("token_endpoint")
    if not token_endpoint:
        raise _OidcError(
            "discovery document is missing token_endpoint",
            code="discovery_failed",
        )

    async with httpx.AsyncClient(timeout=10.0) as client:
        token_resp = await client.post(
            token_endpoint,
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": auth_config.oidc.redirect_uri,
                "client_id": auth_config.oidc.client_id,
                "client_secret": auth_config.oidc.client_secret,
                "code_verifier": code_verifier,
            },
            headers={"Accept": "application/json"},
        )
    if token_resp.status_code != 200:
        raise _OidcError(
            f"token endpoint returned {token_resp.status_code}",
            code="token_exchange_failed",
        )
    tokens = token_resp.json()
    id_token = tokens.get("id_token")
    if not id_token:
        raise _OidcError(
            "token response missing id_token", code="token_exchange_failed"
        )

    claims = await _validate_id_token(id_token, nonce)

    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub:
        raise _OidcError(
            "ID token missing sub claim", code="id_token_invalid"
        )

    access_token = tokens.get("access_token")
    userinfo_claims: Dict[str, Any] = {}
    if isinstance(access_token, str) and access_token:
        userinfo_claims = await _get_userinfo(access_token)
        userinfo_sub = userinfo_claims.get("sub")
        if userinfo_sub and userinfo_sub != sub:
            log.warning(
                "OIDC userinfo sub mismatch: id_token=%r userinfo=%r",
                sub,
                userinfo_sub,
            )
            userinfo_claims = {}

    identity_claims = {**userinfo_claims, **claims}
    email = _resolve_email(identity_claims)

    # ---- email allowlist
    rejected = _allowlist_verdict(
        identity_claims, email, auth_config.oidc.allowed_emails
    )
    if rejected:
        log.info(
            "OIDC login rejected by allowlist (%s, email=%r sub=%s)",
            rejected,
            email,
            sub,
        )
        _audit_oidc_login_failed(
            request,
            reason=rejected,
            actor_label=email or sub or "oidc",
        )
        return _redirect_with_error(rejected)

    username = _resolve_username(identity_claims)
    full_name = _resolve_full_name(identity_claims)

    # ---- provision-or-find
    #
    # Wrapped in a one-shot retry because two callbacks racing on the
    # same `username` can each pass the SELECT-then-INSERT check and
    # then collide on the UNIQUE(username) constraint at commit time.
    # `_disambiguate_username` rolls a random 8-hex suffix, so a fresh
    # call after a rollback will almost certainly pick a different
    # bucket.
    for attempt in range(2):
        user = session.exec(select(User).where(User.oidc_sub == sub)).first()
        if user is None:
            existing = session.exec(
                select(User).where(User.username == username)
            ).first()
            if _may_link_local(existing, identity_claims, email):
                # Claim a previously-local account with the same username
                # AND the same verified email (#310). Only under the
                # explicit opt-in flag — this merges two identities, so it
                # leaves a security audit trail.
                existing.oidc_sub = sub
                user = existing
                record_audit(
                    session,
                    category="security",
                    action="oidc.account_linked",
                    tenant_id=None,
                    actor_user_id=existing.id,
                    actor_label=existing.username,
                    metadata={"sub": sub},
                    **request_fields(request),
                )
            else:
                if (
                    OIDC_LINK_LOCAL_BY_USERNAME
                    and existing is not None
                    and existing.oidc_sub is None
                ):
                    log.info(
                        "OIDC link to local account %r refused: no verified "
                        "email matching it (sub=%s)",
                        existing.username,
                        sub,
                    )
                # No implicit claim of local accounts: a same-username
                # local user keeps their account untouched and the OIDC
                # arrival gets a fresh user. On any collision (local OR
                # a *different* OIDC identity) the new arrival's username
                # is suffixed with a random 8-hex token (see
                # `_disambiguate_username`) so they can still sign in
                # — they can rename themselves in Settings afterwards.
                unique_username = _disambiguate_username(session, username)
                if unique_username != username:
                    log.info(
                        "OIDC username collision: %r → %r (sub=%s)",
                        username,
                        unique_username,
                        sub,
                    )
                user = User(
                    username=unique_username,
                    full_name=full_name,
                    email=email,
                    password_hash=None,
                    oidc_sub=sub,
                )
                session.add(user)
        else:
            _sync_oidc_profile(session, user, username, full_name, email)

        if user is not None and user.oidc_sub is not None and user.password_hash is not None:
            _sync_oidc_profile(session, user, username, full_name, email)
        try:
            session.commit()
        except IntegrityError:
            session.rollback()
            log.warning(
                "OIDC provisioning hit IntegrityError on attempt %d for sub=%s",
                attempt + 1,
                sub,
            )
            if attempt == 1:
                raise _OidcError(
                    "could not provision OIDC user after retry",
                    code="provisioning_failed",
                )
            continue
        break
    session.refresh(user)
    log.info("OIDC login: user=%s id=%s", user.username, user.id)

    # Account-level (tenant_id NULL, category "security") audit — surfaces to
    # admins of every tenant the user belongs to — and the sign-in time.
    # Best-effort: record_audit never raises, but guard the commit so a
    # failure can't break the login.
    mark_signed_in(session, user)
    record_audit(
        session,
        category="security",
        action="auth.login.success",
        tenant_id=None,
        actor_user_id=user.id,
        actor_label=user.username,
        metadata={"method": "oidc"},
        **request_fields(request),
    )
    try:
        session.commit()
    except Exception:
        session.rollback()
        log.warning(
            "Failed to commit OIDC login-success audit (user=%s)",
            user.username,
            exc_info=True,
        )

    access_token = create_access_token(
        {
            "user_id": user.id,
            "username": user.username,
            "sv": user.session_version,
        }
    )
    redirect = RedirectResponse("/", status_code=302)
    set_access_token_cookie(redirect, access_token)
    clear_security_cookie(redirect, OIDC_STATE_COOKIE, samesite="lax")
    return redirect

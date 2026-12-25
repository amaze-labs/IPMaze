from typing import Optional
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Request, Response
from sqlalchemy import update as sql_update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from api_errors import ApiError, api_error
from account_email import claim_own_email, email_shared, email_taken
from usernames import username_taken
from models import (
    check_username,
    API_TOKEN_SCOPE_READ,
    OWNED_MODELS,
    ROLE_ADMIN,
    Tenant,
    User,
    UserRead,
    UserUpdate,
    TenantMembership,
    RegisterRequest,
    LoginRequest,
    PasswordChangeRequest,
    AccountDeleteRequest,
    UserApiToken,
    UserApiTokenCreate,
    UserApiTokenCreated,
    UserApiTokenRead,
    UserApiTokenUpdate,
    build_gravatar_url,
)
from dependencies import (
    get_session,
    get_password_hash,
    verify_password,
    create_access_token,
    set_access_token_cookie,
    mark_signed_in,
    verify_jwt,
    revoke_session,
    auth_config,
    password_policy,
    assert_password_compliant,
    generate_api_token,
    hash_api_token,
    require_browser_session,
    ACCESS_TOKEN_COOKIE,
    clear_access_token_cookie,
    REGISTRATION_ENABLED,
    EMAIL_REQUIRED,
)
import email_confirm
import mailer
import passkeys
import password_reset
from audit import record_audit, request_fields
from db_lock import hold_and_refresh
from identity_proof import hold_while_signed_in
from logging_config import get_logger
from mfa import create_pending_token, set_pending_cookie
from passkeys import session_claims
from routers._iface_wifi import hold_wifi_links
from routers._personal import personal_workspace_is_empty
from routers.tenants import count_admins
from rate_limit import (
    account_reauth_limiter,
    enforce,
    rate_key,
    register_limiter,
    throttle_login,
    too_many,
)

log = get_logger("users")

OIDC_PROVIDER_MANAGED_USER_FIELDS = {
    "username",
    "full_name",
    "email",
    "avatar_base64",
}

# Public endpoints (register/login) must NOT require a JWT.
router = APIRouter()

# Precomputed Argon2 hash of a throwaway value, verified against when the
# requested username doesn't exist (or has no password, e.g. OIDC users) so
# the 401 takes the same time either way — without this, the fast no-user
# path lets an attacker enumerate usernames by response timing.
_DUMMY_PASSWORD_HASH = get_password_hash("ipmaze-timing-equalizer")


def _reject_in_oidc_mode(code: str) -> None:
    """Raise 403 when AUTH_MODE=oidc. Local-auth-only endpoints call this
    at the top so they're a no-op when the IdP owns identity."""
    if auth_config.mode == "oidc":
        raise api_error(code)


def _reject_oidc_managed_profile_changes(user_db: User, update_data: dict) -> None:
    if auth_config.mode != "oidc":
        return
    assert auth_config.oidc is not None
    if auth_config.oidc.profile_editing_enabled:
        return

    changed_fields = [
        field
        for field in OIDC_PROVIDER_MANAGED_USER_FIELDS
        if field in update_data and update_data[field] != getattr(user_db, field)
    ]
    if changed_fields:
        raise api_error("profile_managed_by_org")


def _require_current_password(user: User, password: Optional[str], missing_code: str) -> None:
    """403 unless `password` is this local account's current one (#306).
    Moving the email (where password recovery goes) or deleting the account
    from a session someone else holds for a minute must not be enough. An
    OIDC account has no password here: the IdP owns its sign-in. 403, not
    401: the SPA reads a 401 as "signed out"."""
    if not user.password_hash:
        return
    if not password:
        raise api_error(missing_code)
    enforce(account_reauth_limiter, f"reauth:{user.id}")
    if not verify_password(password, user.password_hash):
        raise api_error("current_password_incorrect")


def _to_user_read(session: Session, user: User) -> UserRead:
    personal_empty = personal_workspace_is_empty(session, user.id)
    return UserRead(
        id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        avatar_base64=user.avatar_base64,
        gravatar_url=build_gravatar_url(user.email),
        default_tenant_id=user.default_tenant_id,
        # The EFFECTIVE value (#294): a row that lands in Personal through the
        # API, or a default tenant deleted under the user (SET NULL), brings
        # Personal back without anyone touching the preference.
        hide_personal_workspace=(
            user.hide_personal_workspace
            and personal_empty
            and user.default_tenant_id is not None
        ),
        personal_workspace_empty=personal_empty,
        mfa_enabled=user.mfa_enabled,
        language=user.language,
        email_shared=email_shared(user),
        pending_email=user.pending_email,
        email_verified=user.email_verified_at is not None,
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


def _audit_account(
    http_request: Request,
    session: Session,
    *,
    action: str,
    actor_user_id: Optional[UUID],
    actor_label: str,
    metadata: Optional[dict] = None,
) -> None:
    """Stage an account-level security audit row (tenant_id NULL) and mark
    the request handled. Caller commits the session."""
    record_audit(
        session,
        category="security",
        action=action,
        tenant_id=None,
        actor_user_id=actor_user_id,
        actor_label=actor_label,
        metadata=metadata,
        **request_fields(http_request),
    )
    http_request.state.audit_handled = True


@router.get("/api/auth/password-policy", tags=["auth"])
def password_policy_endpoint() -> dict:
    """Public — describes the active password policy so the SPA can
    render live checks. NIST SP 800-63B Rev 4 alignment: length only,
    no composition rules. `breach_check_enabled` toggles a
    server-side HaveIBeenPwned screening on submit (the SPA renders
    a note when the flag is on; the check itself stays server-side)."""
    return {
        "enabled": password_policy.enabled,
        "min_length": password_policy.min_length if password_policy.enabled else None,
        "breach_check_enabled": password_policy.breach_check_enabled,
    }


@router.get("/api/auth/config", tags=["auth"])
def auth_config_endpoint() -> dict:
    """Public — tells the SPA which login UI to render. Returns:

        { "mode": "local" }
        {
          "mode": "oidc",
          "oidc": {
            "button_label": "...",
            "profile_editing_enabled": true
          }
        }

    No auth required. Safe to expose: it carries no secrets, only the
    OIDC button label, the profile-editing policy and the active mode."""
    if auth_config.mode == "oidc":
        assert auth_config.oidc is not None
        return {
            "mode": "oidc",
            # Self-registration never applies in OIDC mode — the IdP owns
            # provisioning — so the flag is hard false regardless of env.
            "registration_enabled": False,
            "password_reset_enabled": False,
            "email_confirmation_enabled": False,
            "email_required": False,
            "passkeys_enabled": False,
            "oidc": {
                "button_label": auth_config.oidc.button_label,
                "profile_editing_enabled": (
                    auth_config.oidc.profile_editing_enabled
                ),
            },
        }
    return {
        "mode": "local",
        "registration_enabled": REGISTRATION_ENABLED,
        # "Forgot password?" needs somewhere to send the link.
        "password_reset_enabled": mailer.configured(),
        # A new address waits for the link sent to it (#614).
        "email_confirmation_enabled": email_confirm.enabled(),
        "email_required": EMAIL_REQUIRED,
        # Needs PUBLIC_BASE_URL on https with a domain name (#663).
        "passkeys_enabled": passkeys.relying_party() is not None,
    }


@router.post("/api/register", tags=["users"])
def register(
    request: RegisterRequest,
    http_request: Request,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
) -> dict:
    """Create a local account (403 when registration is disabled or in OIDC
    mode). It does not sign in: `POST /api/login` follows. Where the server
    sends email, the address waits as `pending_email` until its link is
    opened."""
    _reject_in_oidc_mode("registration_managed_by_idp")
    if not REGISTRATION_ENABLED:
        raise api_error("registration_disabled")
    enforce(register_limiter, f"register:ip:{rate_key(http_request)}")
    if EMAIL_REQUIRED and not request.email:
        raise api_error("email_required")
    assert_password_compliant(request.password)
    if username_taken(session, request.username):
        raise api_error("username_exists")
    # With a link to open, the answer doesn't say that an address is taken:
    # the mailbox is told (#614).
    confirming = bool(request.email) and email_confirm.enabled()
    if request.email and not confirming and email_taken(session, request.email):
        raise api_error("email_taken")

    user = User(
        username=request.username,
        password_hash=get_password_hash(request.password),
        full_name=request.full_name,
        email=None if confirming else request.email,
    )
    session.add(user)
    if confirming:
        session.flush()
        email_confirm.start(
            session, user, request.email, background,
            client=rate_key(http_request), purpose="signup",
        )
    session.commit()
    session.refresh(user)
    log.info("User registered: %s (id=%s)", user.username, user.id)
    return {"detail": "User created successfully"}


@router.post("/api/login", tags=["users"])
def login(
    request: LoginRequest,
    response: Response,
    http_request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Password sign-in for the web app: sets the `access_token` session
    cookie, which is never accepted as a bearer token — a script uses an API
    token instead. With two-factor on it sets no session and answers
    `{"mfa_required": true}`; `POST /api/login/mfa` completes it."""
    _reject_in_oidc_mode("password_login_disabled")
    # Per client IP (one box spraying many accounts) and per username
    # across IPs (a distributed spray against one account), every attempt
    # counted. Over the username limit, an IP idle for a minute still gets
    # one try that only a correct password survives (#309): `on_probation`
    # is then the Retry-After a wrong one answers with.
    # The name as typed, else without the spaces around it (#481):
    # registration trims, and a password manager sends back `alice ` as it
    # was typed there. The exact name wins, so an account stored with a
    # space before #472 still signs in. The per-username limit counts the
    # trimmed name — padding one with spaces buys no attempts.
    typed, trimmed = request.username, request.username.strip()
    on_probation = throttle_login(rate_key(http_request), trimmed)
    found = session.exec(select(User).where(User.username.in_([typed, trimmed]))).all()
    user = next((u for u in found if u.username == typed), found[0] if found else None)
    # Reject password login for OIDC-provisioned users (password_hash is None
    # on those). Same generic 401 to avoid leaking whether the username
    # exists — and the same Argon2 work either way (dummy hash) so the
    # timing doesn't leak it instead.
    if not verify_password(
        request.password,
        user.password_hash if user and user.password_hash else _DUMMY_PASSWORD_HASH,
    ) or not (user and user.password_hash):
        # What was typed is kept only when it names an account (#311):
        # people type their password into the username field, and that
        # must not land in the audit table or the log. No actor_user_id
        # either way, so the row stays out of every tenant's audit view.
        label = user.username if user else "unknown user"
        log.warning("Failed login attempt for username=%r", label)
        _audit_account(
            http_request, session,
            action="auth.login.failed",
            actor_user_id=None,
            actor_label=label,
            metadata={"ip": http_request.client.host if http_request.client else None},
        )
        session.commit()
        if on_probation is not None:
            raise too_many(on_probation)
        raise api_error("login_failed")

    if user.mfa_enabled:
        # Password accepted, second factor still due: NO session yet. The
        # short-lived `mfa_pending` cookie (Path=/api/login, purpose-bound,
        # never accepted by verify_jwt) is what POST /api/login/mfa verifies.
        _audit_account(
            http_request, session,
            action="auth.login.mfa_pending",
            actor_user_id=user.id,
            actor_label=user.username,
        )
        # Signed before the commit, with the version read next to the password
        # that was checked: `user` is read again after it.
        pending = create_pending_token(user)
        session.commit()
        set_pending_cookie(response, pending)
        log.info("MFA challenge issued for user %s (id=%s)", user.username, user.id)
        return {
            "detail": "MFA required",
            "mfa_required": True,
            "username": user.username,
        }

    access_token = create_access_token(session_claims(user, passkey=False))
    _audit_account(
        http_request, session,
        action="auth.login.success",
        actor_user_id=user.id,
        actor_label=user.username,
    )
    mark_signed_in(session, user)
    session.commit()

    # The HttpOnly cookie is the ONLY channel for the JWT session.
    # Swagger reaches authenticated endpoints via the same-origin cookie
    # set here; the legacy "paste the token into Authorize" flow is gone.
    # CLI / agents use a static `ipmz_…` token (Settings → API tokens).
    set_access_token_cookie(response, access_token)

    log.info("User logged in: %s (id=%s)", user.username, user.id)
    return {
        "detail": "Logged in successfully",
        "username": user.username,
    }


@router.post("/api/logout", tags=["users"])
def logout(
    response: Response,
    http_request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Sign this browser session out: clear the cookie AND revoke the
    session's JWT (#463), so a copy of the cookie stops working too. The
    account's other sessions stay signed in (that is "Sign out everywhere").
    Static `ipmz_` tokens are not sessions: nothing to do for them."""
    clear_access_token_cookie(response)

    # Logout needs no session — it stays idempotent — but only a real one
    # is recorded (#453): the same checks as any signed-in request (a live
    # account, not revoked, not a purpose token). Recording every call, as
    # "anonymous", let a loop of anonymous POSTs fill the audit log.
    token = http_request.cookies.get(ACCESS_TOKEN_COOKIE)
    if not token:
        return {"detail": "Logged out"}
    try:
        user_data = verify_jwt(
            http_request, cookie_token=token, header_creds=None, session=session
        )
    except ApiError:
        return {"detail": "Logged out"}
    revoke_session(session, http_request.state.session_token)
    _audit_account(
        http_request, session,
        action="auth.logout",
        actor_user_id=user_data["user_id"],
        actor_label=user_data["username"],
    )
    try:
        session.commit()
    except IntegrityError:
        # The same session signed out twice at once: the other request
        # revoked it and recorded it.
        session.rollback()
    return {"detail": "Logged out"}


@router.put("/api/users/{user_id:uuid}", response_model=UserRead, tags=["users"])
def update_user(
    user_id: UUID,
    user: UserUpdate,
    http_request: Request,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Update your own profile. Where the server sends email, a new address
    comes back as `pending_email` and replaces `email` once the link sent to
    it is opened."""
    # Before the lookup: any other id gets one answer, an account's or not.
    if user_id != user_data["user_id"]:
        raise api_error("not_your_account")
    user_db = session.get(User, user_id)
    if not user_db:
        raise api_error("user_not_found")

    update_data = user.model_dump(exclude_unset=True)
    current_password = update_data.pop("current_password", None)
    _reject_oidc_managed_profile_changes(user_db, update_data)
    # The email is where password recovery goes, the username how the
    # account signs in: an API token may not move either (#305). The rest
    # of the profile (name, avatar, default workspace) stays scriptable.
    if any(
        k in update_data and update_data[k] != getattr(user_db, k)
        for k in ("email", "username")
    ):
        require_browser_session(http_request, "account_identity_browser_only")
    # #585: an email can be changed, never removed. An account that has none
    # still saves the rest of its profile.
    if (
        EMAIL_REQUIRED
        and auth_config.mode == "local"
        and user_db.email
        and "email" in update_data
        and not update_data["email"]
    ):
        raise api_error("email_required")
    confirming = None  # an address that waits for its link (#614)
    if "email" in update_data and update_data["email"] != user_db.email:
        _require_current_password(user_db, current_password, "current_password_required_email")
        if user_db.password_hash and update_data["email"] and email_confirm.enabled():
            confirming = update_data.pop("email")
        elif (
            user_db.password_hash
            and update_data["email"]
            and email_taken(session, update_data["email"], except_user_id=user_db.id)
        ):
            raise api_error("email_taken")
    elif update_data.get("email") and current_password is not None and email_shared(user_db):
        # #612: the address it shares, confirmed with the password — its own
        # once the older account has moved on. Without the password it is a
        # profile save resending what is there, and changes nothing.
        require_browser_session(http_request, "account_identity_browser_only")
        _require_current_password(user_db, current_password, "current_password_required_email")
        if email_confirm.enabled():
            confirming = update_data["email"]
        elif not claim_own_email(session, user_db):
            raise api_error("email_taken")

    # Default workspace: None clears it (Personal); a non-null id must name a
    # tenant the caller currently belongs to. We check membership rather than
    # mere existence so a user can't pin a workspace they can't actually see.
    if "default_tenant_id" in update_data:
        new_default = update_data["default_tenant_id"]
        if new_default is not None:
            membership = session.exec(
                select(TenantMembership).where(
                    TenantMembership.tenant_id == new_default,
                    TenantMembership.user_id == user_db.id,
                )
            ).first()
            if membership is None:
                raise api_error("default_tenant_not_member")

    # Hiding Personal (#294). Checked against the default AFTER this update,
    # so one PUT can hide it and move the default to a tenant together.
    if update_data.get("hide_personal_workspace") is None:
        update_data.pop("hide_personal_workspace", None)  # null = leave it
    if update_data.get("hide_personal_workspace"):
        default_after = update_data.get(
            "default_tenant_id", user_db.default_tenant_id
        )
        if default_after is None:
            raise api_error("hide_personal_needs_default")
        if not personal_workspace_is_empty(session, user_db.id):
            raise api_error("personal_workspace_not_empty")
    elif "default_tenant_id" in update_data and update_data["default_tenant_id"] is None:
        # Personal as the default means Personal on screen.
        update_data["hide_personal_workspace"] = False

    # If the username is being changed, verify it's not already taken.
    new_username = update_data.get("username")
    if new_username is not None and new_username != user_db.username:
        try:
            check_username(new_username)
        except ValueError:
            raise api_error("username_invalid")
        if username_taken(session, new_username, except_user_id=user_db.id):
            raise api_error("username_taken")

    # Where recovery goes and how the account signs in (#471). The address
    # itself is not written to the log: the event is enough to notice.
    previous_username = user_db.username
    email_changed = "email" in update_data and update_data["email"] != user_db.email
    for key, value in update_data.items():
        setattr(user_db, key, value)

    if email_changed:
        # A link already sent sits in the mailbox the account just left (#543).
        password_reset.clear(session, user_db)
        email_confirm.clear(session, user_db)
        _audit_account(
            http_request, session, action="user.email.change",
            actor_user_id=user_db.id, actor_label=user_db.username,
        )
    if user_db.username != previous_username:
        _audit_account(
            http_request, session, action="user.username.change",
            actor_user_id=user_db.id, actor_label=user_db.username,
            metadata={"previous_username": previous_username, "username": user_db.username},
        )
    if confirming:
        email_confirm.start(
            session, user_db, confirming, background, client=rate_key(http_request)
        )
        _audit_account(
            http_request, session, action="user.email.change_requested",
            actor_user_id=user_db.id, actor_label=user_db.username,
        )
    session.add(user_db)
    session.commit()
    session.refresh(user_db)
    log.info("User updated: id=%s", user_db.id)
    return _to_user_read(session, user_db)


@router.get("/api/users/me", response_model=UserRead, tags=["users"])
def read_me(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user = session.get(User, user_data["user_id"])
    if not user:
        raise api_error("user_not_found")
    return _to_user_read(session, user)


@router.post("/api/users/me/password", tags=["users"])
def change_my_password(
    request: PasswordChangeRequest,
    http_request: Request,
    response: Response,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    _reject_in_oidc_mode("password_change_managed_by_idp")
    # How the account signs in: a browser session only (#305, #399).
    require_browser_session(http_request, "account_sign_in_browser_only")
    user_db = session.get(User, user_data["user_id"])
    if not user_db:
        raise api_error("user_not_found")

    # Same budget as the other re-authentications (#454): whoever holds a
    # session must not get unlimited guesses at the account's password.
    enforce(account_reauth_limiter, f"reauth:{user_db.id}")
    if not user_db.password_hash or not verify_password(
        request.old_password, user_db.password_hash
    ):
        log.warning(
            "Failed password change (wrong old password) for user_id=%s",
            user_db.id,
        )
        _audit_account(
            http_request, session,
            action="auth.password_change.failed",
            actor_user_id=user_db.id,
            actor_label=user_db.username,
        )
        session.commit()
        raise api_error("old_password_incorrect")

    # Old password is correct → only now enforce the new-password policy,
    # so a wrong old-password attempt can't be used to enumerate the rules.
    assert_password_compliant(request.new_password)

    new_hash = get_password_hash(request.new_password)
    # Only now, after both slow hashes. The session may have ended meanwhile: a
    # change begun before a password reset must not undo it.
    hold_while_signed_in(http_request, session, user_db)
    user_db.password_hash = new_hash
    # A link sent before must not undo this (#543), nor an address entered
    # with the old password become where recovery goes (#614).
    password_reset.clear(session, user_db)
    email_confirm.clear(session, user_db)
    # Revoke every session cookie, this one included (#415): a password
    # change is the canonical "someone else may have my credentials"
    # moment, and the browser it is made from may be the stolen one. The
    # caller signs in again with the new password.
    user_db.session_version += 1
    session.add(user_db)
    _audit_account(
        http_request, session,
        action="auth.password_change",
        actor_user_id=user_db.id,
        actor_label=user_db.username,
    )
    session.commit()
    clear_access_token_cookie(response)
    log.info("Password changed for user_id=%s", user_db.id)
    return {"detail": "Password updated"}


@router.post("/api/users/me/logout-all", tags=["users"])
def logout_all_sessions(
    http_request: Request,
    response: Response,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Revoke every outstanding session cookie for the caller by bumping
    `session_version` (the JWT "sv" claim stops matching), then clear the
    cookie on this response too. Static `ipmz_` API tokens are NOT
    affected — revoke those from Settings → API tokens. A browser session
    only (#399): a leaked token must not sign its owner out of every browser."""
    require_browser_session(http_request, "account_sign_in_browser_only")
    user_db = session.get(User, user_data["user_id"])
    if not user_db:
        raise api_error("user_not_found")
    # Counted from what the row says now, or a session issued since it was read
    # would carry the version written here. Never refused, not even when this
    # session has ended meanwhile.
    hold_and_refresh(session, user_db)
    user_db.session_version += 1
    session.add(user_db)
    _audit_account(
        http_request, session,
        action="auth.logout_all",
        actor_user_id=user_db.id,
        actor_label=user_db.username,
    )
    session.commit()
    clear_access_token_cookie(response)
    log.info("All sessions revoked for user_id=%s", user_db.id)
    return {"detail": "All sessions revoked"}


# ---- Personal API tokens (#319) -------------------------------------
# Browser session only: a token never mints, lists, renames or revokes
# tokens (#305). Audited with the token's name, never the token.

_TOKEN_SESSION_ONLY = "api_tokens_browser_only"


def _token_read(tok: UserApiToken) -> UserApiTokenRead:
    return UserApiTokenRead.model_validate(tok, from_attributes=True)


def _my_token(session: Session, user_id: UUID, token_id: UUID) -> UserApiToken:
    tok = session.get(UserApiToken, token_id)
    if tok is None or tok.user_id != user_id:
        raise api_error("api_token_not_found")
    return tok


@router.get(
    "/api/users/me/api-tokens",
    response_model=list[UserApiTokenRead],
    tags=["users"],
)
def list_my_api_tokens(
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """The caller's API tokens, oldest first — never the tokens themselves."""
    require_browser_session(http_request, _TOKEN_SESSION_ONLY)
    rows = session.exec(
        select(UserApiToken)
        .where(UserApiToken.user_id == user_data["user_id"])
        .order_by(UserApiToken.created_at)
    ).all()
    return [_token_read(t) for t in rows]


@router.post(
    "/api/users/me/api-tokens",
    response_model=UserApiTokenCreated,
    status_code=201,
    tags=["users"],
)
def create_my_api_token(
    body: UserApiTokenCreate,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Mint a token. The response is the only place it is ever shown."""
    require_browser_session(http_request, _TOKEN_SESSION_ONLY)
    token = generate_api_token()
    tok = UserApiToken(
        user_id=user_data["user_id"],
        name=body.name,
        scope=body.scope,
        token_hash=hash_api_token(token),
        hint=token[-4:],
    )
    session.add(tok)
    _audit_account(
        http_request, session,
        action="user.api_token.create",
        actor_user_id=user_data["user_id"],
        actor_label=user_data["username"],
        metadata={"name": tok.name, "scope": tok.scope},
    )
    session.commit()
    session.refresh(tok)
    log.info("API token created for user_id=%s", user_data["user_id"])
    return UserApiTokenCreated(**_token_read(tok).model_dump(), token=token)


@router.patch(
    "/api/users/me/api-tokens/{token_id}",
    response_model=UserApiTokenRead,
    tags=["users"],
)
def rename_my_api_token(
    token_id: UUID,
    body: UserApiTokenUpdate,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Rename a token and/or lower its scope from `read-write` to `read`
    (#386), the token itself unchanged: its next write is a 403. The scope
    never goes up — a read-only token may sit somewhere trusted less because
    it couldn't write — so `read` → `read-write` is a 422: mint a new token."""
    require_browser_session(http_request, _TOKEN_SESSION_ONLY)
    tok = _my_token(session, user_data["user_id"], token_id)
    # Refuse before touching anything, so a refused raise renames nothing.
    lowering = body.scope is not None and body.scope != tok.scope
    if lowering and body.scope != API_TOKEN_SCOPE_READ:
        raise api_error("api_token_scope_raise")
    if body.name is not None:
        old_name, tok.name = tok.name, body.name
        _audit_account(
            http_request, session,
            action="user.api_token.rename",
            actor_user_id=user_data["user_id"],
            actor_label=user_data["username"],
            metadata={"name": tok.name, "previous_name": old_name},
        )
    if lowering:
        old_scope, tok.scope = tok.scope, body.scope
        _audit_account(
            http_request, session,
            action="user.api_token.scope",
            actor_user_id=user_data["user_id"],
            actor_label=user_data["username"],
            metadata={"name": tok.name, "scope": tok.scope, "previous_scope": old_scope},
        )
    session.add(tok)
    session.commit()
    session.refresh(tok)
    return _token_read(tok)


@router.delete("/api/users/me/api-tokens/{token_id}", tags=["users"])
def revoke_my_api_token(
    token_id: UUID,
    http_request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Revoke a token: the next request carrying it is a 401."""
    require_browser_session(http_request, _TOKEN_SESSION_ONLY)
    tok = _my_token(session, user_data["user_id"], token_id)
    session.delete(tok)
    _audit_account(
        http_request, session,
        action="user.api_token.revoke",
        actor_user_id=user_data["user_id"],
        actor_label=user_data["username"],
        metadata={"name": tok.name},
    )
    session.commit()
    log.info("API token revoked for user_id=%s", user_data["user_id"])
    return {"detail": "API token revoked"}


@router.delete("/api/users/me", tags=["users"])
def delete_me(
    http_request: Request,
    body: Optional[AccountDeleteRequest] = Body(default=None),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Permanently delete the authenticated user and their Personal
    workspace. What they created in a shared workspace stays there (#443)."""
    require_browser_session(http_request, "account_delete_browser_only")
    user_id = user_data["user_id"]
    user_db = session.get(User, user_id)
    if not user_db:
        raise api_error("user_not_found")
    _require_current_password(
        user_db, body.password if body else None, "current_password_required_delete"
    )

    # Never leave a workspace without an admin (#452): nobody could revoke
    # its service tokens, manage its members or delete it. Handing the role
    # over, or deleting the workspace, is the caller's choice to make.
    admin_of = session.exec(
        select(Tenant)
        .join(TenantMembership, TenantMembership.tenant_id == Tenant.id)
        .where(
            TenantMembership.user_id == user_id,
            TenantMembership.role == ROLE_ADMIN,
        )
        .order_by(Tenant.name)
    ).all()
    for tenant in admin_of:
        if count_admins(session, tenant.id) <= 1:
            raise api_error("account_delete_last_admin", tenant=tenant.name)

    hold_wifi_links(session, user_id=user_id)
    # A workspace row keeps its creator's `user_id`, and that foreign key
    # cascades — it is what removes the Personal rows below. Detach the
    # workspace ones first (#443): they belong to the workspace, and other
    # members' rows may hang under them. NULL is what a service token's
    # rows already carry.
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.user_id == user_id, model.tenant_id.is_not(None))
            .values(user_id=None)
        )
    # Recorded before the row goes: the event keeps the name (its actor
    # link is set NULL with the account, #471).
    _audit_account(
        http_request, session, action="user.delete",
        actor_user_id=user_id, actor_label=user_db.username,
    )
    session.delete(user_db)
    session.commit()
    log.info("Account deleted: user_id=%s", user_id)
    return {"detail": "Account deleted"}

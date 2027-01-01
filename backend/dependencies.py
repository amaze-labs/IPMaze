import hashlib
import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Annotated, Optional, Tuple
from uuid import UUID

from sqlalchemy import delete, event, inspect
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.orm.exc import ObjectDeletedError
from sqlmodel import Session, SQLModel, create_engine, select
from passlib.context import CryptContext
import jwt
from jwt import exceptions as jwt_exceptions
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import Depends, Header, Request, Response

from api_errors import REGISTRY, api_error
from env_secrets import check_secret_files, env_secret
import schema_doc
from token_limits import Limits
from fastapi.security import (
    APIKeyCookie,
    HTTPAuthorizationCredentials,
    HTTPBearer,
)
from dotenv import load_dotenv

if TYPE_CHECKING:
    from site_access import SiteAccess
    from token_workspaces import Kept

# Load .env if present (no-op if the file doesn't exist)
load_dotenv()
check_secret_files()

# ---------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------
# Two backends, SQLite is the default. If DATABASE_URL is set it wins and is
# used verbatim (aside from a psycopg-3 scheme normalisation); otherwise we
# fall back to a local SQLite file named by DATABASE_FILE.
#
#   - unset            -> sqlite:///{DATABASE_FILE}  (default, homelab)
#   - postgresql://... -> normalised to postgresql+psycopg://... (psycopg 3)
#   - any other URL    -> passed through as-is
#
# DATABASE_FILE is SQLite-only and ignored when DATABASE_URL is set.
_database_url_env = env_secret("DATABASE_URL").strip()

if _database_url_env:
    database_url = _database_url_env
    # SQLAlchemy defaults `postgresql://` to the psycopg2 driver. We want
    # psycopg 3 (`psycopg[binary]`), so rewrite the bare scheme. URLs that
    # already name a driver (postgresql+psycopg://, postgresql+asyncpg://)
    # are left untouched.
    if database_url.startswith("postgresql://"):
        database_url = "postgresql+psycopg://" + database_url[len("postgresql://"):]
else:
    sqlite_file_name = os.getenv("DATABASE_FILE", "database.db")
    database_url = f"sqlite:///{sqlite_file_name}"

_is_sqlite = database_url.startswith("sqlite")

# `check_same_thread` is a SQLite-only pysqlite arg; passing it to psycopg
# would raise. Postgres instead gets `pool_pre_ping` so a stale pooled
# connection (idle timeout, DB restart) is transparently recycled.
# SQLite has ONE writer: a request that writes while another write is in
# progress (an import of a few thousand rows takes seconds) waits for the
# lock. pysqlite's default 5 s made a writer behind a long import fail
# (#446); 30 s covers the largest import, and a wait still longer is a 503
# `database_busy` with Retry-After (`main.py`), never a 500.
SQLITE_BUSY_TIMEOUT_SECONDS = 30

# `hide_parameters`: an error names its statement, never the values (#545) —
# the log would hold a Wi-Fi password, a hash, a token.
if _is_sqlite:
    engine = create_engine(
        database_url,
        hide_parameters=True,
        connect_args={"check_same_thread": False, "timeout": SQLITE_BUSY_TIMEOUT_SECONDS},
    )
else:
    engine = create_engine(database_url, pool_pre_ping=True, hide_parameters=True)


# Enforce foreign-key constraints on SQLite (off by default).
# This is what makes `ondelete="CASCADE"` and `ondelete="SET NULL"` work.
# `secure_delete`: what an update or a delete removes is overwritten in the
# file, or a secret would stay readable there after it is encrypted (#657).
# Whether it is on by default depends on how SQLite was built.
if engine.dialect.name == "sqlite":

    @event.listens_for(engine, "connect")
    def _enable_sqlite_fk(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA secure_delete=ON")
        cursor.close()
        # `db_types.folded`: SQLite's own lower() knows A-Z only.
        dbapi_connection.create_function(
            "ipmaze_lower", 1, lambda text: text if text is None else text.lower(), deterministic=True
        )


class RequestSession(Session):
    def refresh(self, instance, *args, **kwargs) -> None:
        """A row another request deleted right after our commit is an
        `ObjectDeletedError`, as when one of its fields is read (#589), not
        the `InvalidRequestError` every wrong use of the session raises."""
        try:
            super().refresh(instance, *args, **kwargs)
        except InvalidRequestError as exc:
            state = inspect(instance)
            if type(exc) is InvalidRequestError and state.persistent:
                raise ObjectDeletedError(state) from exc
            raise


def get_session():
    with RequestSession(engine) as session:
        yield session


# ---------------------------------------------------------------------
# Auth / JWT
# ---------------------------------------------------------------------
# SECRET_KEY MUST come from the environment, or from SECRET_KEY_FILE.
# Generate a secure value with:
#     python -c "import secrets; print(secrets.token_hex(32))"
SECRET_KEY = env_secret("SECRET_KEY")
if not SECRET_KEY:
    raise RuntimeError(
        "SECRET_KEY environment variable is not set (nor SECRET_KEY_FILE). "
        "Generate one with: "
        "python -c \"import secrets; print(secrets.token_hex(32))\""
    )
if len(SECRET_KEY) < 32:
    # HS256 security degrades directly with key entropy — a short key
    # makes every session cookie brute-forceable offline.
    raise RuntimeError(
        "SECRET_KEY must be at least 32 characters long. "
        "Generate a strong one with: "
        "python -c \"import secrets; print(secrets.token_urlsafe(48))\""
    )

ALGORITHM = "HS256"


def _load_session_signing_key() -> Ed25519PrivateKey | None:
    # Empty or blank is "not set" (#470): that is how a `.env` leaves it.
    pem = env_secret("SESSION_SIGNING_PRIVATE_KEY").strip()
    if not pem:
        return None
    # A `.env` / docker `env_file` holds one line per variable: the PEM's
    # line breaks are written there as `\n`.
    pem = pem.replace("\\n", "\n")
    try:
        key = load_pem_private_key(pem.encode(), password=None)
    except (ValueError, TypeError):
        raise RuntimeError("SESSION_SIGNING_PRIVATE_KEY must be an unencrypted Ed25519 PEM key") from None
    if not isinstance(key, Ed25519PrivateKey):
        raise RuntimeError("SESSION_SIGNING_PRIVATE_KEY must be an unencrypted Ed25519 PEM key")
    return key


_session_signing_key = _load_session_signing_key()
# A browser session lasts exactly this long from sign-in (#415): never
# renewed while it is used — a refresh any caller could trigger would let a
# stolen cookie live for ever. Twelve hours: a working day. Static `ipmz_`
# tokens have no expiry; revoking a session is `session_version` (logout
# everywhere, a password change).
ACCESS_TOKEN_EXPIRE_SECONDS = int(os.getenv("ACCESS_TOKEN_EXPIRE_SECONDS", "43200"))


# Prefix that marks an Authorization header value as a static API token
# (instead of a JWT). Lets `verify_jwt` decide which code path to take
# without a stray base64 decode on every request.
STATIC_TOKEN_PREFIX = "ipmz_"

# Prefix that marks an Authorization header value as a tenant service-account
# token (format `ipmzt_…`). Resolved by `get_context`, NOT by `verify_jwt`:
# these tokens belong to a tenant, not a user, so they never produce a
# verify_jwt identity. Note `ipmzt_` does NOT start with `ipmz_` (the user
# static-token prefix has a trailing underscore), so the two channels never
# overlap.
TENANT_TOKEN_PREFIX = "ipmzt_"

# TTL of the `oidc_state` HttpOnly cookie that carries the
# state / nonce / PKCE verifier across the IdP round-trip. Default is
# 10 minutes; increase if your IdP triggers slow MFA prompts.
OIDC_STATE_TTL_SECONDS = int(os.getenv("OIDC_STATE_TTL_SECONDS", "600"))


def generate_api_token() -> str:
    """Build a fresh static API token. 32 bytes of urlsafe entropy ≈
    256 bits — collision-free at any plausible user count."""
    return STATIC_TOKEN_PREFIX + secrets.token_urlsafe(32)


def hash_api_token(token: str) -> str:
    """What `UserApiToken.token_hash` stores (#319). SHA-256, not a slow
    hash: the token is 256-bit random, and this runs on every request."""
    return hashlib.sha256(token.encode()).hexdigest()


# `last_used_at` is rewritten at most this often per token, so a scraper
# polling every 15 s doesn't turn every read into a write.
API_TOKEN_LAST_USED_RESOLUTION = timedelta(minutes=1)

# The methods a `read` token may use. Anything else is refused once, in
# `resolve_api_token`, whatever the route — account, workspace and resource
# routes alike.
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def generate_tenant_token() -> str:
    """Build a fresh tenant service-account token. Same entropy as a user
    static token (~256 bits), distinct `ipmzt_` prefix so `get_context` can
    route it without a DB hit."""
    return TENANT_TOKEN_PREFIX + secrets.token_urlsafe(32)

# Whether to set the `Secure` flag on the auth cookie. Required (true) in
# production over HTTPS, must be false on http://localhost during dev.
# `main.py` warns at startup when it is false (here would be too early:
# this module is imported before logging is configured, #284).
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"

# SameSite policy for the auth cookie. "strict" prevents the cookie from
# being sent on any cross-site request (best CSRF protection).
COOKIE_SAMESITE = os.getenv("COOKIE_SAMESITE", "strict").lower()
if COOKIE_SAMESITE not in {"strict", "lax", "none"}:
    raise RuntimeError(
        f"COOKIE_SAMESITE={COOKIE_SAMESITE!r} is not valid. "
        "Allowed values: strict, lax, none."
    )
if COOKIE_SAMESITE == "none" and not COOKIE_SECURE:
    # Browsers reject SameSite=None cookies without the Secure flag, so
    # this combination silently breaks every login. Fail fast instead.
    raise RuntimeError(
        "COOKIE_SAMESITE=none requires COOKIE_SECURE=true "
        "(browsers refuse SameSite=None cookies without Secure)."
    )

# The browser session cookie (#417). Over HTTPS it carries the `__Host-`
# prefix: a browser only accepts that name from THIS host, `Secure`, with
# `Path=/` and no `Domain`, so a sibling subdomain can no longer toss in a
# parent-domain cookie of the same name (Starlette keeps the last of two
# same-named cookies, and the order is the browser's). Browsers refuse the
# prefix without `Secure`, hence the plain name over http (dev).
ACCESS_TOKEN_COOKIE = "__Host-ipmaze_session" if COOKIE_SECURE else "ipmaze_session"
# The name before #417. Never read: a sibling domain can set it. A request
# that still sends it gets it expired (`main.py`), once per browser.
LEGACY_SESSION_COOKIE = "access_token"


def set_security_cookie(
    response: Response, key: str, value: str, max_age: int, *, path: str = "/",
    samesite: Optional[str] = None,
) -> None:
    """Set an HttpOnly auth cookie with this deployment's attributes."""
    response.set_cookie(
        key=key,
        value=value,
        max_age=max_age,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite=samesite or COOKIE_SAMESITE,
        path=path,
    )


def clear_security_cookie(
    response: Response, key: str, *, path: str = "/", samesite: Optional[str] = None,
) -> None:
    """Expire an auth cookie. The attributes repeat the ones it was set
    with: a browser ignores a `__Host-` / `__Secure-` Set-Cookie, an
    expiring one included, that lacks `Secure` (#417)."""
    response.delete_cookie(
        key=key,
        path=path,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite=samesite or COOKIE_SAMESITE,
    )


def clear_access_token_cookie(response: Response) -> None:
    """Sign this browser out: expire the session cookie."""
    clear_security_cookie(response, ACCESS_TOKEN_COOKIE)


def session_cookie_ambiguous(request: Request) -> bool:
    """True when the request carries the session cookie name more than once
    (#417): one of them was set by someone else — a parent domain, over http
    — and nothing in the header says which. Refused, never guessed."""
    count = 0
    for header in request.headers.getlist("cookie"):
        for part in header.split(";"):
            name = part.split("=", 1)[0].strip()
            if name == ACCESS_TOKEN_COOKIE:
                count += 1
    return count > 1


# Whether POST /api/register accepts new sign-ups (AUTH_MODE=local only —
# in OIDC mode provisioning is owned by the IdP and register is always 403).
# Set to false before exposing the instance publicly, otherwise anyone can
# create an account.
REGISTRATION_ENABLED = (
    os.getenv("REGISTRATION_ENABLED", "true").lower() == "true"
)

# Every local account must carry an email (#585): sign-up asks for one and it
# can't be removed. Password recovery mails it. No effect with AUTH_MODE=oidc.
EMAIL_REQUIRED = os.getenv("EMAIL_REQUIRED", "false").lower() == "true"


# ---------------------------------------------------------------------
# Auth mode (local username/password OR OpenID Connect — mutually exclusive)
# ---------------------------------------------------------------------
# Single source of truth for "are we doing local auth or OIDC?". Parsed once
# at import time so every other module can read `auth_config.mode` without
# re-reading env. Validation is fail-fast: misconfigured envs raise during
# import, not at first request.

ALLOWED_AUTH_MODES = {"local", "oidc"}


@dataclass(frozen=True)
class OIDCConfig:
    """Resolved OIDC settings. Only populated when AUTH_MODE=oidc."""
    issuer: str            # without trailing slash
    client_id: str
    client_secret: str
    redirect_uri: str
    scopes: str            # space-separated, e.g. "openid email profile"
    username_claim: str    # preferred claim used to derive `User.username`
    button_label: str      # shown on the SPA login button
    profile_editing_enabled: bool  # true => users may edit username/name/email/avatar
    # Empty tuple means "anyone the IdP authenticates is allowed".
    allowed_emails: Tuple[str, ...]


@dataclass(frozen=True)
class AuthConfig:
    """Top-level auth configuration. `oidc` is None when mode == 'local'."""
    mode: str
    oidc: Optional[OIDCConfig] = None


def _load_auth_config() -> AuthConfig:
    mode = os.getenv("AUTH_MODE", "local").strip().lower()
    if mode not in ALLOWED_AUTH_MODES:
        raise RuntimeError(
            f"AUTH_MODE={mode!r} is not valid. "
            f"Allowed values: {sorted(ALLOWED_AUTH_MODES)}."
        )

    if mode == "local":
        return AuthConfig(mode="local")

    required = {
        "OIDC_ISSUER": os.getenv("OIDC_ISSUER"),
        "OIDC_CLIENT_ID": os.getenv("OIDC_CLIENT_ID"),
        "OIDC_CLIENT_SECRET": env_secret("OIDC_CLIENT_SECRET"),
        "OIDC_REDIRECT_URI": os.getenv("OIDC_REDIRECT_URI"),
    }
    missing = sorted(k for k, v in required.items() if not v)
    if missing:
        raise RuntimeError(
            "AUTH_MODE=oidc requires the following environment variables "
            f"to be set: {', '.join(missing)}."
        )

    issuer = required["OIDC_ISSUER"].rstrip("/")
    scopes = (os.getenv("OIDC_SCOPES") or "openid email profile").strip()
    username_claim = (
        os.getenv("OIDC_USERNAME_CLAIM") or "preferred_username"
    ).strip()
    button_label = (
        os.getenv("OIDC_BUTTON_LABEL") or "Sign in with SSO"
    ).strip()
    profile_editing_enabled = (
        os.getenv("OIDC_PROFILE_EDITING_ENABLED", "true").strip().lower()
        == "true"
    )

    raw_allow = os.getenv("OIDC_ALLOWED_EMAILS", "")
    allowed_emails = tuple(
        s.strip().lower() for s in raw_allow.split(",") if s.strip()
    )

    return AuthConfig(
        mode="oidc",
        oidc=OIDCConfig(
            issuer=issuer,
            client_id=required["OIDC_CLIENT_ID"],
            client_secret=required["OIDC_CLIENT_SECRET"],
            redirect_uri=required["OIDC_REDIRECT_URI"],
            scopes=scopes,
            username_claim=username_claim,
            button_label=button_label,
            profile_editing_enabled=profile_editing_enabled,
            allowed_emails=allowed_emails,
        ),
    )


# Singleton, materialised at import time so a bad config never produces a
# partially-booted server. Other modules import this directly.
#
# IMPORTANT: AUTH_MODE is resolved exactly ONCE, here, at module import.
# Editing AUTH_MODE in .env requires a full process restart — running
# `fastapi --reload` (or relying on dev-server hot reload) is NOT enough,
# because main.py registers the OIDC router based on auth_config.mode at
# boot. If you flip the mode you must `docker compose restart ipmaze`
# (or kill+rerun your local `uv run fastapi ...`).
auth_config: AuthConfig = _load_auth_config()


# ---------------------------------------------------------------------
# Password policy (NIST SP 800-63B Rev 4)
# ---------------------------------------------------------------------
# Length-only policy. NIST SP 800-63B Rev 4 §3.1.1.2 sets the floor at
# 15 characters when the password is the sole authenticator (no MFA),
# and explicitly *discourages* composition rules (required upper / lower /
# digit / symbol) and forced rotation. We honor those constraints:
#
#   - minimum 15 characters
#   - no composition rules
#   - no forced rotation (none implemented anywhere in the codebase)
#   - Unicode / spaces / emoji accepted as-is (Pydantic str passthrough)
#
# PASSWORD_MAX (128) is enforced at the SQLModel layer and well above
# the 64-char floor NIST asks providers to "support up to".

@dataclass(frozen=True)
class PasswordPolicy:
    enabled: bool
    min_length: int = 15
    breach_check_enabled: bool = False


password_policy = PasswordPolicy(
    enabled=os.getenv("PASSWORD_POLICY_ENABLED", "true").lower() == "true",
    breach_check_enabled=os.getenv(
        "PASSWORD_BREACH_CHECK_ENABLED", "false"
    ).lower()
    == "true",
)


def is_password_pwned(password: str) -> bool:
    """K-anonymity check against HaveIBeenPwned Pwned Passwords.
    Returns True if the password appears in any known breach.

    Only a 5-char SHA-1 prefix leaves the backend; the password
    itself never crosses the wire. Fails OPEN on any error so HIBP
    downtime can't lock users out — the local length policy stays
    the enforced baseline."""
    if not password_policy.breach_check_enabled:
        return False
    import hashlib
    import httpx
    sha1 = hashlib.sha1(password.encode("utf-8")).hexdigest().upper()
    prefix, suffix = sha1[:5], sha1[5:]
    try:
        with httpx.Client(timeout=5.0) as client:
            resp = client.get(
                f"https://api.pwnedpasswords.com/range/{prefix}",
                # `Add-Padding: true` makes HIBP pad the response with
                # bogus entries up to a fixed size, mitigating traffic
                # analysis of the response length.
                headers={"Add-Padding": "true"},
            )
        resp.raise_for_status()
    except Exception:
        from logging_config import get_logger
        get_logger("password_policy").warning(
            "HIBP lookup failed; allowing password (fail-open)"
        )
        return False
    for line in resp.text.splitlines():
        hash_suffix, _, _ = line.partition(":")
        if hash_suffix.strip().upper() == suffix:
            return True
    return False


def assert_password_compliant(password: str) -> None:
    """Raise 400 with the full violation list if any rule fails. Routers
    call this before hashing the password. The body keeps its shape —
    `detail: {message, errors: [...]}` — and `params.violations` names each
    rule by its code (#332) so the SPA can say them in its language."""
    violations = []
    if password_policy.enabled and len(password) < password_policy.min_length:
        violations.append({"code": "password_too_short", "params": {"min_length": password_policy.min_length}})
    if is_password_pwned(password):
        violations.append({"code": "password_breached", "params": {}})
    if violations:
        raise api_error(
            "password_policy",
            detail={
                "message": REGISTRY["password_policy"][1],
                "errors": [REGISTRY[v["code"]][1].format(**v["params"]) for v in violations],
            },
            violations=violations,
        )


pwd_context = CryptContext(schemes=["argon2"], deprecated="auto")


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


def create_access_token(data: dict) -> str:
    """Encode a JWT access token. UUID values are serialized as strings."""
    to_encode = {k: (str(v) if isinstance(v, UUID) else v) for k, v in data.items()}
    # Every token gets its own id, so one session can be revoked on its own
    # (#463, `RevokedSession`).
    to_encode.setdefault("jti", secrets.token_urlsafe(16))
    expire = datetime.now(timezone.utc) + timedelta(seconds=ACCESS_TOKEN_EXPIRE_SECONDS)
    to_encode["exp"] = expire
    if _session_signing_key is not None:
        kid = hashlib.sha256(_session_signing_key.public_key().public_bytes_raw()).hexdigest()
        return jwt.encode(to_encode, _session_signing_key, algorithm="EdDSA", headers={"kid": kid})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def decode_access_token(token: str) -> dict:
    if _session_signing_key is None:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    key = _session_signing_key.public_key()
    kid = hashlib.sha256(key.public_bytes_raw()).hexdigest()
    if jwt.get_unverified_header(token).get("kid") != kid:
        raise jwt.InvalidTokenError("Unknown session key ID")
    return jwt.decode(token, key, algorithms=["EdDSA"], options={"require": ["exp"]})


def set_access_token_cookie(response: Response, token: str) -> None:
    """Set the IPMaze auth cookie on `response`. Shared by the local login
    endpoint and the OIDC callback so the cookie attributes never drift."""
    set_security_cookie(response, ACCESS_TOKEN_COOKIE, token, ACCESS_TOKEN_EXPIRE_SECONDS)


def mark_signed_in(session: Session, user) -> None:
    """Record that `user` just signed in (#380): `User.last_login_at`.
    Called where a sign-in completes and a NEW session is issued — password
    login without a second factor, the MFA step, a passkey, the OIDC callback,
    the invitation-link sign-up — and nowhere else: the other callers of
    `set_access_token_cookie` re-issue an existing session
    (`tests/test_last_login.py` pins the list). The caller commits."""
    user.last_login_at = datetime.now(timezone.utc)
    session.add(user)


# Two security schemes, mutually exclusive at the request level:
#  - `cookie_scheme`        → JWT session, set on login by the backend itself.
#                              Read from the session HttpOnly cookie
#                              (`ACCESS_TOKEN_COOKIE`, `__Host-` over HTTPS).
#                              This is the SPA's channel; Swagger also rides
#                              it via the same-origin cookie set by /api/login.
#  - `static_token_scheme`  → static long-lived API token, format `ipmz_…`.
#                              For CLI / agents / cron. Sent as
#                              `Authorization: Bearer ipmz_<token>`. NOT a
#                              session — never expires, never refreshes.
#
# A JWT presented via `Authorization: Bearer <jwt>` is explicitly rejected
# with a 401 carrying an explanatory message: the hybrid path was removed,
# clients still using it must migrate to the cookie or to a static token.
cookie_scheme = APIKeyCookie(name=ACCESS_TOKEN_COOKIE, auto_error=False)
static_token_scheme = HTTPBearer(
    scheme_name="StaticAPIToken",
    description=(
        "Static API token (prefix `ipmz_`). Create one from "
        "Settings → Personal tokens in the SPA, `read` or `read-write`. "
        "Long-lived; not a session."
    ),
    auto_error=False,
)


def _throttle_invalid_token(request: Request) -> None:
    """Count an invalid Authorization-header credential against the
    caller's IP; raises 429 (Retry-After set) once the budget is gone.
    Lazy import for the same reason verify_jwt lazy-imports models."""
    from rate_limit import enforce, invalid_token_limiter, rate_key

    enforce(invalid_token_limiter, f"badtok:{rate_key(request)}")


def resolve_api_token(request: Request, session: Session, token: str):
    """The (User, UserApiToken) behind an `ipmz_` token, shared by
    `verify_jwt` and `get_context`. 401 (throttled) for an unknown token,
    403 for a `read` token on a non-safe method, or when the account is
    suspended (#681): it works again after a cancel. Records its last use and
    from which address, at most once per `API_TOKEN_LAST_USED_RESOLUTION`. A token with limits
    (#688) is a 403 on a route that doesn't know how to apply them. An expired
    one (#741) is a 401 before all of this, and leaves no trace of the call.
    What it is kept to goes on `request.state.token_workspaces`: whoever knows
    which workspace the call is about checks it."""
    from account_schedule import is_suspended
    from limited_answers import limit_request
    from models import API_TOKEN_SCOPE_READ, User, UserApiToken
    from token_addresses import record_use
    from token_expiry import is_expired
    from token_workspaces import kept_to

    tok = session.exec(
        select(UserApiToken).where(
            UserApiToken.token_hash == hash_api_token(token)
        )
    ).first()
    user = session.get(User, tok.user_id) if tok else None
    if user is None:
        # A revoked / unknown token gets a generic 401 (no enumeration
        # leak); too many from one IP within the window answer 429.
        _throttle_invalid_token(request)
        raise api_error("invalid_token")
    if is_expired(tok):
        raise api_error("token_expired")
    if is_suspended(user):
        raise api_error("account_suspended")
    request.state.token_workspaces = kept_to(session, [tok]).get(tok.id)
    record_use(request, session, tok, API_TOKEN_LAST_USED_RESOLUTION)
    if tok.scope == API_TOKEN_SCOPE_READ and request.method not in SAFE_METHODS:
        raise api_error("read_only_token")
    limit_request(request, tok.limits)
    return user, tok


def session_is_over(session: Session, user, claims: dict) -> bool:
    """Was the session these claims come from ended before its `exp`?"""
    from models import RevokedSession

    # Session revocation epoch: the cookie's "sv" claim must match the
    # user row. A missing claim counts as 0 so sessions minted before the
    # claim existed stay valid until the user's first revocation.
    if claims.get("sv", 0) != user.session_version:
        return True
    # A session signed out on its own (#463). A token without a `jti` was
    # minted before it existed and simply runs to its `exp`.
    jti = claims.get("jti")
    return isinstance(jti, str) and session.get(RevokedSession, jti) is not None


def revoke_session(session: Session, claims: dict) -> None:
    """End the one session these claims come from (#463), with the caller's
    commit. An IntegrityError when it is written means that another request
    has just ended it."""
    from models import RevokedSession

    now = datetime.now(timezone.utc)
    session.exec(delete(RevokedSession).where(RevokedSession.expires_at < now))
    if isinstance(claims.get("jti"), str):
        session.add(RevokedSession(
            jti=claims["jti"],
            expires_at=datetime.fromtimestamp(claims["exp"], tz=timezone.utc),
        ))


def verify_jwt_suspended_too(
    request: Request,
    cookie_token: Optional[str] = Depends(cookie_scheme),
    header_creds: Optional[HTTPAuthorizationCredentials] = Depends(
        static_token_scheme
    ),
    session: Session = Depends(get_session),
) -> dict:
    """`verify_jwt`, for the few routes that still answer a suspended account
    (#681): reading itself and its deletion, cancelling it, signing out. A
    route takes `verify_jwt` instead, always. An API token of such an account
    is refused here too.

    Resolve the request to a User and return
    {'user_id': UUID, 'username': str}.

    Two channels, mutually exclusive at the request level:
    - `Authorization: Bearer ipmz_<token>` → static API token, looked up
      by hash in `UserApiToken` (`resolve_api_token`, which also refuses a
      `read` token on a non-safe method). The cookie is ignored on this
      path so a leaked cookie cannot piggyback on a CLI-style call.
    - the session HttpOnly cookie (`ACCESS_TOKEN_COOKIE`) → JWT session,
      decoded and verified; the name sent twice is a 401 (#417).

    Any `Authorization: Bearer <value>` whose value does NOT start with
    `ipmz_` is explicitly rejected with a 401 explaining the policy
    change — we deliberately do not silently fall through to the cookie
    when the caller chose the header channel.

    Returns 401 for ANY of: missing token, malformed, bad signature,
    expired, missing user_id claim, or user_id pointing to a
    non-existent user (e.g. after the user was deleted or the DB was
    dropped).

    `request.state.signed_in_with` says how the session was opened:
    "passkey", or None for any other way, an API token included.
    `request.state.session_token` is what the accepted session cookie says, or
    None for an API token: `session_is_over` and `revoke_session` take it.
    `request.state.token_workspaces` is what an API token is kept to (#741),
    None for every other caller: see token_workspaces.py."""
    # Lazy import to keep dependencies importable before models is fully loaded.
    from models import User

    request.state.signed_in_with = None
    request.state.session_token = None
    request.state.token_workspaces = None

    if header_creds is not None:
        token = header_creds.credentials
        if token.startswith(STATIC_TOKEN_PREFIX):
            # Static API token path — header only.
            user, _ = resolve_api_token(request, session, token)
            result = {"user_id": user.id, "username": user.username}
            # CLAUDE.md: "verify_jwt return shape MUST stay {user_id,
            # username}". Downstream call sites unpack it positionally /
            # by key; sneaking in a third key would silently rebind
            # `user_data["username"]` elsewhere. Assert so the drift
            # explodes in dev instead of producing subtle bugs in prod.
            assert set(result.keys()) == {"user_id", "username"}, (
                "verify_jwt return shape changed — downstream code "
                "depends on exactly these two keys"
            )
            return result

        # Authorization header was set but doesn't carry an `ipmz_` token.
        # The legacy "JWT via Bearer" path is gone; tell the caller
        # explicitly instead of silently falling back on the cookie.
        # Same throttling as an invalid static token — it's the same
        # header channel and the same probing surface.
        _throttle_invalid_token(request)
        raise api_error("jwt_bearer_refused")

    # Cookie-only JWT path.
    if not cookie_token:
        raise api_error("not_authenticated")
    if session_cookie_ambiguous(request):
        raise api_error("session_cookie_ambiguous")

    try:
        payload = decode_access_token(cookie_token)
        # Purpose-bound tokens, such as MFA challenges, are never sessions.
        if payload.get("purpose") is not None:
            raise api_error("invalid_token")
        user_id_str = payload.get("user_id")
        username = payload.get("username")
        if user_id_str is None:
            raise api_error("invalid_token")
        user_id = UUID(user_id_str)
    except (jwt_exceptions.PyJWTError, ValueError, RecursionError):
        raise api_error("invalid_token")

    user = session.get(User, user_id)
    if not user:
        raise api_error("invalid_token")

    if session_is_over(session, user, payload):
        raise api_error("session_revoked")

    request.state.session_token = payload
    if payload.get("how") == "passkey":
        request.state.signed_in_with = "passkey"
    result = {"user_id": user_id, "username": username}
    assert set(result.keys()) == {"user_id", "username"}, (
        "verify_jwt return shape changed — downstream code depends on "
        "exactly these two keys"
    )
    return result


def verify_jwt(
    request: Request,
    cookie_token: Optional[str] = Depends(cookie_scheme),
    header_creds: Optional[HTTPAuthorizationCredentials] = Depends(
        static_token_scheme
    ),
    session: Session = Depends(get_session),
) -> dict:
    """Who is calling: everything about it is in `verify_jwt_suspended_too`,
    and here an account whose deletion has begun is refused as well (#681).
    403, not 401: it is signed in, and can still cancel."""
    from account_schedule import is_suspended
    from models import User

    user_data = verify_jwt_suspended_too(request, cookie_token, header_creds, session)
    if is_suspended(session.get(User, user_data["user_id"])):
        raise api_error("account_suspended")
    return user_data


def workspace_mfa_gap(
    session: Session, tenant_id: UUID, user_id: UUID, *, signed_in_with: str | None = None
) -> bool:
    """True when the workspace requires two-factor authentication (#414)
    and this caller doesn't meet it: a LOCAL account (it signs in with a
    password here) without MFA on, in a session not opened with a passkey
    (#663). Accounts whose sign-in an identity provider owns are trusted to
    it — AUTH_MODE=oidc, or an account with no password. A personal `ipmz_`
    token is no way around it (it is the same account, and carries no
    passkey); a workspace's own `ipmzt_` service tokens are not accounts and
    never reach this.

    `signed_in_with` is what `verify_jwt` found for THIS request, never
    whether the account has a passkey. Left out, the caller is refused."""
    from models import Tenant, User

    tenant = session.get(Tenant, tenant_id)
    if tenant is None or not tenant.require_mfa:
        return False
    return lacks_required_mfa(session.get(User, user_id), signed_in_with=signed_in_with)


def lacks_required_mfa(user, *, signed_in_with: str | None = None) -> bool:
    """Would a workspace that requires MFA refuse this caller (#414)? Only
    a local account (a password here, AUTH_MODE=local) with MFA off, in a
    session not opened with a passkey."""
    return (
        user is not None
        and auth_config.mode != "oidc"
        and bool(user.password_hash)
        and not user.mfa_enabled
        and signed_in_with != "passkey"
    )


def require_workspace_mfa(
    session: Session, tenant_id: UUID, user_id: UUID, *, signed_in_with: str | None = None
) -> None:
    """403 `workspace_mfa_required` when `workspace_mfa_gap` — shared by the
    data routes (`get_context`) and the workspace's own routes."""
    if workspace_mfa_gap(session, tenant_id, user_id, signed_in_with=signed_in_with):
        raise api_error("workspace_mfa_required")


def is_token_call(authorization: Optional[str]) -> bool:
    """An `ipmz_` / `ipmzt_` API token in a Bearer header: the one channel a
    browser never attaches by itself."""
    scheme, _, value = (authorization or "").strip().partition(" ")
    value = value.strip()
    return scheme.lower() == "bearer" and value.startswith(
        (STATIC_TOKEN_PREFIX, TENANT_TOKEN_PREFIX)
    )


def require_browser_session(request: Request, code: str) -> None:
    """403 unless the caller signed in with the session cookie (#305).

    For the routes that change who the account IS or how it gets in —
    two-factor, the email / username, its API token, deleting it. A static
    `ipmz_` token is for scripts and leaks with them (CI, cron, env files):
    it may read and write data, never take the account over. Any other
    header is not one: behind a proxy with basic auth the browser re-sends
    `Basic …` on its own, and `verify_jwt` used the cookie (#559)."""
    if is_token_call(request.headers.get("authorization")):
        raise api_error(code)


def workspace_admin_session(
    request: Request, user_data: dict = Depends(verify_jwt)
) -> None:
    """Route dependency for workspace administration (#325): membership,
    service tokens, deleting or converting a workspace. A browser session
    only — an `ipmz_` token reaches data, never who can get in. After
    `verify_jwt`, so a bad credential is still a (throttled) 401."""
    require_browser_session(request, "workspace_admin_browser_only")


# ---------------------------------------------------------------------
# Request context — tenant scoping layer
# ---------------------------------------------------------------------
# Resolves the authenticated caller PLUS the optional tenant scope into a
# single immutable value the routers can lean on. This sits ON TOP of
# `verify_jwt` and never touches its return shape: identity stays owned by
# verify_jwt, scope is layered here.
#
# Scope is chosen by the `X-Tenant-ID` request header:
#   - absent  → personal scope: tenant_id=None, role=None. Behaves exactly
#               like the pre-tenancy app (the caller owns their own rows).
#   - present → tenant scope: the header must be a UUID the caller is a
#               member of, otherwise 400 (bad UUID) / 403 (not a member).
#               The caller's role in that tenant is carried on the context.


@dataclass(frozen=True)
class RequestContext:
    """Authenticated caller + the scope this request operates in.

    Two kinds of caller:
      - a real user (`user_id` set, `service_account_id` None) — via cookie
        session or `ipmz_` static token,
      - a tenant service account (`user_id` None, `service_account_id` set,
        `username` is `svc:<token name>`) — via an `ipmzt_` token. Always
        tenant-scoped.

    `tenant_id`/`role` are both None in personal scope, both set in tenant
    scope (and always set for a service account). The pair never disagrees."""
    user_id: Optional[UUID]
    username: str
    tenant_id: Optional[UUID]
    role: Optional[str]
    service_account_id: Optional[UUID] = None
    # The scope of the `ipmz_` token the user authenticated with (#319),
    # None for a cookie session or a service account.
    token_scope: Optional[str] = None
    # "passkey" when that opened this session (#663), else None: see
    # `verify_jwt`.
    signed_in_with: Optional[str] = None
    # What the token may see (#688), None for a caller without limits. Applied
    # to the answer by `LimitedAnswerMiddleware`: a route needs it only when it
    # writes text.
    limits: Optional[Limits] = None
    # What the `ipmz_` token is kept to (#741), None for every other caller.
    # `get_context` has checked the scope: only a route judged by something
    # else (`SITE_OWNED_ROUTES`) looks at it.
    kept: Optional["Kept"] = None
    # The sites a member or a service token is kept to (#742), None = all of
    # them. `site_access.py` holds the session to it: a route looks at it only
    # to say so, never to filter.
    sites: Optional["SiteAccess"] = None


# What a site's agent calls with a personal key and no `X-Tenant-ID` (method,
# route path): the caller is judged by the SITE, its membership included
# (`site_accessible`, `require_site_writable`), never by the scope of the
# request. So they need no personal workspace (#735). A route that reads or
# writes by scope never goes here.
SITE_OWNED_ROUTES = frozenset({
    ("POST", "/api/sites/{site_id}/agent/report"),
    ("PUT", "/api/sites/{site_id}/public-ip"),
    ("GET", "/api/sites/{site_id}/speedtests"),
})


def _refuse_without_personal(request: Request, session: Session, user_id: UUID) -> None:
    """409 for a request that names no tenant from an account with no personal
    workspace (#735): it never falls into a tenant the caller didn't name. 403
    first for a token that isn't kept to Personal (#741)."""
    # Lazy imports keep this module importable before models is fully loaded.
    from models import User
    from routers._personal import personal_workspace_exists
    from token_workspaces import refuse_outside

    route = request.scope.get("route")
    if (request.method, getattr(route, "path", None)) in SITE_OWNED_ROUTES:
        return
    refuse_outside(request, None)
    user = session.get(User, user_id)
    if user is None or not personal_workspace_exists(session, user):
        raise api_error("personal_workspace_missing")


def get_context(
    request: Request,
    # A UUID, in the schema too (#421); the check below stays the runtime one.
    x_tenant_id: Optional[Annotated[str, schema_doc.UUID]] = Header(
        default=None, alias="X-Tenant-ID",
        description="The shared workspace to work in; absent = the personal one (409 if you have none).",
    ),
    cookie_token: Optional[str] = Depends(cookie_scheme),
    header_creds: Optional[HTTPAuthorizationCredentials] = Depends(
        static_token_scheme
    ),
    session: Session = Depends(get_session),
) -> RequestContext:
    """FastAPI dependency: resolve identity + tenant scope.

    This does NOT take `verify_jwt` as a dependency, because `verify_jwt`
    401s on any non-`ipmz_` Authorization header — including our `ipmzt_`
    tenant tokens. Instead it inspects the header first:

      - `Authorization: Bearer ipmzt_<token>` → tenant service account,
        looked up by hash. The token names its tenant and role; no user, no
        membership lookup. 401 if the token is unknown.
      - `Authorization: Bearer ipmz_<token>` → the user's API token,
        through the same `resolve_api_token` as `verify_jwt`, so its scope
        lands on the context;
      - anything else → delegate to `verify_jwt` (cookie session).
    Both user paths then apply the `X-Tenant-ID` membership logic: no
    header = personal scope, a 409 for an account without one (#735); a header must be a UUID (400) naming a tenant
    the caller belongs to (403 otherwise). A token kept to some workspaces
    (#741) is a 403 in any other, asked first. Either way a write is a 403 in a
    workspace whose admins are all suspended (#681)."""
    from account_schedule import refuse_if_read_only
    from limited_answers import STATE_KEY, limit_context, limit_request
    from site_access import access_of
    from site_answers import limit_to_sites
    from token_expiry import is_expired
    from token_workspaces import refuse_outside

    request.state.signed_in_with = None  # `verify_jwt` sets it for a session
    request.state.token_workspaces = None  # `resolve_api_token` does
    # ---- Tenant service-account token path (ipmzt_) ----
    if header_creds is not None and header_creds.credentials.startswith(
        TENANT_TOKEN_PREFIX
    ):
        # Lazy import keeps this module importable before models is fully
        # loaded (same pattern as verify_jwt).
        from models import TenantToken
        from token_addresses import record_use

        # Looked up by hash, like a personal token (#323).
        tok = session.exec(
            select(TenantToken).where(
                TenantToken.token_hash == hash_api_token(header_creds.credentials)
            )
        ).first()
        if tok is None:
            # Same budget as an unknown `ipmz_` token (#308): one IP probing
            # tokens gets 429s, whichever prefix it tries.
            _throttle_invalid_token(request)
            raise api_error("invalid_token")
        if is_expired(tok):  # (#741)
            raise api_error("token_expired")
        record_use(request, session, tok, API_TOKEN_LAST_USED_RESOLUTION)
        if request.method not in SAFE_METHODS:
            refuse_if_read_only(session, tok.tenant_id)
        limits = limit_request(request, tok.limits)
        ctx = RequestContext(
            user_id=None,
            username=f"svc:{tok.name}",
            tenant_id=tok.tenant_id,
            role=tok.role,
            service_account_id=tok.id,
            limits=limits,
            sites=access_of(session, tok),
        )
        # Stash the resolved context so the post-response audit middleware
        # knows the actor + tenant without redoing auth.
        request.state.audit_ctx = ctx
        limit_to_sites(request, session, ctx)
        limit_context(request, session, ctx)
        return ctx

    # ---- User path: an ipmz_ token (resolved here, to keep its scope) or
    # whatever verify_jwt accepts (the cookie session) ----
    token_scope: Optional[str] = None
    if header_creds is not None and header_creds.credentials.startswith(
        STATIC_TOKEN_PREFIX
    ):
        user, tok = resolve_api_token(request, session, header_creds.credentials)
        user_id: UUID = user.id
        username: str = user.username
        token_scope = tok.scope
    else:
        user_data = verify_jwt(
            request, cookie_token, header_creds, session
        )
        user_id = user_data["user_id"]
        username = user_data["username"]
    signed_in_with = request.state.signed_in_with
    limits = getattr(request.state, STATE_KEY, None)
    kept = request.state.token_workspaces

    if x_tenant_id is None:
        _refuse_without_personal(request, session, user_id)
        ctx = RequestContext(
            user_id=user_id, username=username, tenant_id=None, role=None,
            token_scope=token_scope, signed_in_with=signed_in_with, limits=limits,
            kept=kept,
        )
        request.state.audit_ctx = ctx
        limit_context(request, session, ctx)
        return ctx

    try:
        tenant_id = UUID(x_tenant_id)
    except (ValueError, AttributeError):
        raise api_error("invalid_tenant_header")
    refuse_outside(request, tenant_id)

    # Lazy import keeps this module importable before models is fully loaded
    # (same pattern as verify_jwt).
    from models import TenantMembership, current

    membership = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
            current(),  # on every request: an access may have ended (#742)
        )
    ).first()
    if membership is None:
        raise api_error("not_a_member")
    require_workspace_mfa(session, tenant_id, user_id, signed_in_with=signed_in_with)
    if request.method not in SAFE_METHODS:
        refuse_if_read_only(session, tenant_id)

    ctx = RequestContext(
        user_id=user_id,
        username=username,
        tenant_id=tenant_id,
        role=membership.role,
        token_scope=token_scope,
        signed_in_with=signed_in_with,
        limits=limits,
        kept=kept,
        sites=access_of(session, membership),
    )
    request.state.audit_ctx = ctx
    limit_to_sites(request, session, ctx)
    limit_context(request, session, ctx)
    return ctx


def ctx_can_write(ctx: RequestContext) -> bool:
    """True when the caller may mutate resources in this scope.

    Personal scope is always writable (the owner). Tenant scope is writable
    for every role except `viewer` (read-only). A `read` API token never
    writes — `resolve_api_token` already refused its non-safe request; this
    keeps the answer right for a caller asking without writing."""
    from models import API_TOKEN_SCOPE_READ, ROLE_VIEWER

    if ctx.token_scope == API_TOKEN_SCOPE_READ:
        return False
    if ctx.tenant_id is None:
        return True
    return ctx.role != ROLE_VIEWER


def require_write(ctx: RequestContext) -> None:
    """Raise 403 unless the caller may write in this scope."""
    if not ctx_can_write(ctx):
        raise api_error("read_only_role")


def require_admin(ctx: RequestContext) -> None:
    """Raise 403 unless this is tenant scope and the caller is an admin.
    Personal scope has no admin concept and is always rejected here —
    membership management only exists for tenants."""
    from models import ROLE_ADMIN

    if ctx.tenant_id is None or ctx.role != ROLE_ADMIN:
        raise api_error("admin_required")

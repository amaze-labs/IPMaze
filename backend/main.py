import asyncio
import gc
import math
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import SpooledTemporaryFile

from alembic import command
from alembic.config import Config
from anyio import CancelScope
from fastapi import FastAPI, Request, Depends
from fastapi.exception_handlers import http_exception_handler as fastapi_http_exception_handler
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import Response as StarletteResponse
from starlette.datastructures import UploadFile
from starlette.routing import Match
from starlette.concurrency import run_in_threadpool
from starlette.types import Scope as StarletteScope
from sqlalchemy import text
from sqlalchemy.exc import DataError, IntegrityError, OperationalError
from sqlalchemy.orm.exc import ObjectDeletedError, StaleDataError
from sqlmodel import Session

from routers import (
    account_deletion,
    appliance_overview,
    appliances,
    auth_oidc,
    bonds,
    clusters,
    counts,
    host_links,
    in_line_devices,
    host_overview,
    inventory,
    hosts,
    interfaces,
    labels,
    metrics,
    mfa,
    networks,
    overlay_sites,
    overlays,
    pages,
    passkeys,
    email_confirm,
    password_reset,
    public_addresses,
    reservations,
    search,
    search_choices,
    site_access,
    site_overview,
    wifi_overview,
    wifi_vault,
    site_vpns,
    sites,
    tenants,
    token_limits as token_limits_routes,
    invitations,
    topology,
    transfer,
    users,
    vips,
    wifis,
    ui,
    workspace,
)
from models import GRAVATAR_ENABLED
from dependencies import (
    COOKIE_SAMESITE,
    COOKIE_SECURE,
    LEGACY_SESSION_COOKIE,
    auth_config,
    cookie_scheme,
    engine,
    get_context,
    get_session,
    password_policy,
    static_token_scheme,
)
from api_errors import TEXT_MAX, ApiError, api_error, cut
from mfa import reseal_secrets
from models import ROLE_ADMIN
from rate_limit import import_turn, import_upload
from routers._import_document import IMPORT_TURN, check_marks, is_json
import api_docs
import csrf
import openapi_contract
import mailer
from limited_answers import LimitedAnswerMiddleware
from account_deletion import run_job as delete_accounts_when_due
from app_version import app_version
from audit import record_audit, actor_from_ctx
from logging_config import (
    configure_logging,
    db_message,
    get_logger,
    reset_request_id,
    set_request_id,
)

# ---------------------------------------------------------------------
# Logging — configure as early as possible
# ---------------------------------------------------------------------
configure_logging()
log = get_logger()
access_log = get_logger("access")

if not COOKIE_SECURE:
    log.warning(
        "COOKIE_SECURE=false — the session cookie will be sent over plain "
        "HTTP. Do NOT expose this instance publicly without TLS "
        "(set COOKIE_SECURE=true behind HTTPS)."
    )

if os.getenv("OIDC_LINK_LOCAL_BY_USERNAME", "").strip().lower() == "true":
    # Retired (#410): a local account's email is unverified, so matching it
    # could hand someone's SSO sign-in to whoever registered their address.
    log.warning(
        "OIDC_LINK_LOCAL_BY_USERNAME is retired and ignored: an SSO sign-in "
        "always gets its own account. Move a local account's data with an "
        "export from it, imported into the SSO account."
    )

# Module-level toggle for the access-log middleware. Read once at boot:
# flipping the env at runtime would require a process restart anyway
# (uvicorn workers reuse the same module).
_ACCESS_LOG_ENABLED = os.getenv("LOG_ACCESS_ENABLED", "true").lower() == "true"

# Characters allowed in an incoming `X-Request-ID` header. We accept the
# header to keep request_id continuity when a reverse proxy injects one,
# but we slugify it (strip anything not in this charset, cap length) so a
# misbehaving client can't smuggle control chars / newlines into our log.
_REQUEST_ID_RE = re.compile(r"[A-Za-z0-9._-]+")
_REQUEST_ID_MAX = 64

# Filenames that must never be browser-cached: the service worker script(s)
# and the PWA manifest must always be re-validated on every request so the
# browser picks up new builds without a manual cache clear.
_NO_CACHE_FILENAMES: frozenset[str] = frozenset(
    {"sw.js", "registerSW.js", "manifest.webmanifest"}
)


class _ImmutableStaticFiles(StaticFiles):
    """StaticFiles subclass for Vite's hashed ``/assets/*`` bundles.

    Vite names every output file with a content-hash suffix
    (e.g. ``index-8f3a1c.js``), so two files with the same name always
    have identical content. It is safe—and desirable—to let browsers
    cache them forever. This subclass appends
    ``Cache-Control: public, max-age=31536000, immutable``
    to every response, overriding Starlette's default ETag-only strategy.
    """

    async def get_response(
        self, path: str, scope: StarletteScope
    ) -> StarletteResponse:
        response = await super().get_response(path, scope)
        if response.status_code < 400:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


# ---------------------------------------------------------------------
# Schema migrations
#
# Runs `alembic upgrade head` against the same SQLite file the app
# reads. Invoked from the lifespan so the API never serves a request
# against an out-of-date schema. Idempotent: when the DB is already
# at head it's a no-op.
# ---------------------------------------------------------------------
def _run_migrations() -> None:
    cfg_path = Path(__file__).parent / "alembic.ini"
    cfg = Config(str(cfg_path))
    # script_location in alembic.ini is `alembic` (relative). When the
    # app is started from outside backend/ that relative path breaks;
    # pin it to the absolute folder next to this file.
    cfg.set_main_option("script_location", str(cfg_path.parent / "alembic"))
    # Keep alembic.ini's logging out of the app: it would hang a handler
    # with its own format on the root logger (#284). `configure_logging()`
    # already routes `alembic` through ours. The CLI still loads it.
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "head")


# Bounded startup wait for an external database (Postgres). A SQLite file is
# always locally available, so this only runs for non-sqlite dialects — e.g.
# under docker compose where the `db` service may still be booting when the
# API container starts. Retries a trivial `SELECT 1` with linear backoff,
# then raises a clear error instead of letting `alembic upgrade` explode with
# a raw connection-refused traceback.
_DB_CONNECT_MAX_ATTEMPTS = 10
_DB_CONNECT_BACKOFF_SECONDS = 2


def _wait_for_database() -> None:
    if engine.dialect.name == "sqlite":
        return
    last_exc: Exception | None = None
    for attempt in range(1, _DB_CONNECT_MAX_ATTEMPTS + 1):
        try:
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            log.info("Database reachable (attempt %d)", attempt)
            return
        except Exception as exc:  # noqa: BLE001 — any driver error means "not ready yet"
            last_exc = exc
            log.warning(
                "Database not ready (attempt %d/%d): %s",
                attempt,
                _DB_CONNECT_MAX_ATTEMPTS,
                exc,
            )
            if attempt < _DB_CONNECT_MAX_ATTEMPTS:
                time.sleep(_DB_CONNECT_BACKOFF_SECONDS * attempt)
    raise RuntimeError(
        f"Database unreachable after {_DB_CONNECT_MAX_ATTEMPTS} attempts. "
        "Check DATABASE_URL and that the database is running."
    ) from last_exc


def _database_file_problem() -> str | None:
    """Why the SQLite file can't be opened, in words an operator can act on;
    None when it can. The usual reason is a host folder, mounted in place of
    the named volume, that the app's user may not write (#646)."""
    if engine.dialect.name != "sqlite" or not engine.url.database:
        return None
    file = Path(engine.url.database).absolute()
    folder = file.parent
    failure = None
    try:
        engine.connect().close()
    except OperationalError as exc:
        failure = f"Can't open the database file {file}: {exc.orig}."
    if not folder.is_dir():
        hint = f"The folder {folder} does not exist."
    elif blocked := next((p for p in (folder, file) if p.exists() and not os.access(p, os.W_OK)), None):
        hint = (
            f"{blocked} is not writable by uid {os.getuid()}, the user IPMaze runs as. "
            "If it is a folder of the host mounted in the container, run on the host: "
            f"sudo chown -R {os.getuid()}:{os.getgid()} <host folder>"
        )
    else:
        return failure
    if failure is None:
        # Readable: it starts as it always did, and says why nothing saves.
        log.error("The database is read-only: nothing can be saved. %s", hint)
        return None
    return f"{failure} {hint}"


# ---------------------------------------------------------------------
# Lifespan: replaces the deprecated @app.on_event("startup"/"shutdown")
# ---------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("Starting IPMaze API")
    if (why := mailer.misconfiguration()) is not None:
        log.warning("%s", why)
    _wait_for_database()
    log.info("Running database migrations")
    _run_migrations()
    log.info("Database up to date")
    # Data invariants that a schema migration can't express: every host
    # bond has a device interface (bonds from before that existed get one
    # here, so they're bridge targets right away). Idempotent + cheap.
    with Session(engine) as session:
        created = bonds.backfill_bond_devices(session)
        # Not caught: starting without a key the stored secrets need would
        # refuse every code of the accounts they belong to.
        reseal_secrets(session)
    if created:
        log.info("Backfilled device interfaces for %d host bond(s)", created)
    # Not waited for: a long list of accounts must not hold the start up.
    stop = asyncio.Event()
    deletions = asyncio.create_task(delete_accounts_when_due(stop))
    yield
    log.info("Shutting down IPMaze API")
    stop.set()
    await deletions
    engine.dispose()


# Interactive API docs. Default on (handy for homelab users exploring the
# API); set DOCS_ENABLED=false for public exposure to remove /docs, /redoc
# and the OpenAPI schema endpoint entirely.
_DOCS_ENABLED = os.getenv("DOCS_ENABLED", "true").lower() == "true"

_API_DESCRIPTION = """\
IP address management for homelabs and small networks: sites, networks,
hosts and their interfaces, appliances and their ports, Wi-Fis, overlays.

Authenticate with `Authorization: Bearer ipmz_…` (a personal API token) or
`ipmzt_…` (a workspace's service token); add `X-Tenant-ID` to reach a shared
workspace with a personal token. A `PUT` is a partial update: an omitted
field is left as it is, `null` clears an optional one. Errors carry a
stable `code`.

**New here, or an AI agent?** Read [`/llms.txt`](/llms.txt) first: a short
primer on authentication, the useful reads and the rules a write must respect.
"""

# One line per tag, in the order /docs shows them. Domain rules live in
# llms.txt, not here — don't write them twice.
_OPENAPI_TAGS = [
    {"name": "sites", "description": "Physical locations. A site owns its networks; `/api/sites/overview` is the joined read."},
    {"name": "networks", "description": "IPv4 subnets of a site: usage, next free address, every allocated address."},
    {"name": "public-addresses", "description": "Addresses and subnets that come in at a site or on one of its Internet lines, and who has them."},
    {"name": "reservations", "description": "Addresses held in a network without an owner, so `next-ip` skips them."},
    {"name": "hosts", "description": "Servers, VMs, devices. `/api/hosts/overview` returns every host with its interfaces in one call."},
    {"name": "interfaces", "description": "A host's NICs: address, network, addressing mode, cable or Wi-Fi."},
    {"name": "host-links", "description": "Host-to-host cables and VM-interface → bridge attachments."},
    {"name": "bonds", "description": "Link aggregation of host interfaces or appliance ports."},
    {"name": "vips", "description": "Floating addresses (CARP / VRRP / keepalived) shared by several hosts."},
    {"name": "clusters", "description": "What a group of hosts runs (k8s, Proxmox VE, …)."},
    {"name": "labels", "description": "Free tags on hosts; also select hosts for the inventory exports."},
    {"name": "appliances", "description": "Switches, routers, APs: ports, front panel, cables."},
    {"name": "in-line-devices", "description": "Patch panels, wall sockets, PoE injectors, surge protectors, modems, ONTs: what a cable or an Internet line passes through."},
    {"name": "wifis", "description": "SSIDs, the networks they carry and the APs that broadcast them."},
    {"name": "site-vpns", "description": "Site-to-site tunnels."},
    {"name": "overlays", "description": "Mesh / hub-and-spoke overlay networks (filled by integrations): members and routes."},
    {"name": "pages", "description": "The workspace's documentation: Markdown pages that link records by id."},
    {"name": "topology", "description": "The graph of the workspace as nodes and edges."},
    {"name": "inventory", "description": "Ansible inventory and ssh_config generated from labelled hosts."},
    {"name": "transfer", "description": "Export and import of a whole workspace as one JSON document."},
    {"name": "metrics", "description": "Prometheus scrape of the workspace."},
    {"name": "tenants", "description": "Shared workspaces: members, roles, service tokens, audit log."},
    {"name": "workspace", "description": "How many records it holds. Personal workspace: wipe, convert to or from a shared one."},
    {"name": "users", "description": "Accounts, sign-in, API tokens, two-factor."},
    {"name": "auth", "description": "Sign-in configuration, password policy and reset, OIDC."},
    {"name": "ui", "description": "Settings the web app reads."},
    {"name": "health", "description": "Liveness probe and version."},
]

app = FastAPI(
    title="IPMaze API",
    version=app_version() or "dev",
    description=_API_DESCRIPTION,
    openapi_tags=_OPENAPI_TAGS,
    # operationId = the route function's name (`read_hosts_overview`), not
    # FastAPI's `read_hosts_overview_api_hosts_overview_get`: clients and
    # tool generators name their methods after it. So route function names
    # are unique across routers (tests/test_openapi.py).
    generate_unique_id_function=lambda route: route.name,
    lifespan=lifespan,
    # /docs and /redoc are our own pages (`api_docs.py`, #456): FastAPI's
    # load unpinned CDN code from an inline script the CSP blocks.
    docs_url=None,
    redoc_url=None,
    openapi_url="/openapi.json" if _DOCS_ENABLED else None,
)
if _DOCS_ENABLED:
    app.include_router(api_docs.router)
# /openapi.json says what the API really answers: its errors, its statuses,
# how to authenticate (#419). Documentation only.
openapi_contract.install(app)

# ---------------------------------------------------------------------
# CORS
# Override allowed origins via the CORS_ALLOWED_ORIGINS env var (comma-separated).
# ---------------------------------------------------------------------
allowed_origins = [
    o.strip()
    for o in os.getenv(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173,http://localhost:3000",
    ).split(",")
    if o.strip()
]

# Added first = the innermost: no other middleware sees what it takes out.
app.add_middleware(LimitedAnswerMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------
# Request body size limit
# ---------------------------------------------------------------------
# Reject request bodies above MAX_BODY_BYTES with 413. The biggest single
# field is a site photo (~500k base64 chars), so 2 MB covers every route but
# one: `POST /api/import` carries a whole export, every photo included, and
# five photos already pass 2 MB (#396). It gets its own ceiling — the
# document's every field is bounded by its own validator — so a workspace's
# own backup restores.
MAX_BODY_BYTES = int(os.getenv("MAX_BODY_BYTES", str(2 * 1024 * 1024)))
MAX_IMPORT_BYTES = int(os.getenv("MAX_IMPORT_BYTES", str(32 * 1024 * 1024)))
# The body of an import has this long to arrive: 32 MB in two minutes is
# about 2 Mbit/s.
IMPORT_UPLOAD_SECONDS = 120
# What a body may take in memory while it arrives; the rest is in a file.
IMPORT_SPOOL_BYTES = 1024 * 1024
# Asked, not compared with the path: the router takes one a comparison
# wouldn't (its `$` matches before a final newline).
_IMPORT_ROUTE = next(r for r in transfer.router.routes if r.path == "/api/import")


async def _importer(scope) -> uuid.UUID | None:
    """The user behind the request when its credentials could run an import:
    the owner of their Personal scope, or the admin of the `X-Tenant-ID`
    workspace — the same rule `import_all` applies (#444). Else None.

    The import's ceiling can't be granted by the path alone: FastAPI reads
    and parses a body before any dependency runs, so an anonymous caller
    would make the worker parse `MAX_IMPORT_BYTES` of JSON to be told 401.
    This resolves the caller from the headers only — never the body — with
    the route's own `get_context`, in a session that is rolled back (a
    token's `last_used_at` is written by the route's own call). A refused
    credential just gets the ordinary ceiling here; the route still answers
    the real 401 / 403."""
    request = Request(scope)
    cookie = await cookie_scheme(request)
    creds = await static_token_scheme(request)
    if cookie is None and creds is None:
        return None

    def resolve() -> uuid.UUID | None:
        with Session(engine) as session:
            try:
                ctx = get_context(
                    request,
                    x_tenant_id=request.headers.get("x-tenant-id"),
                    cookie_token=cookie,
                    header_creds=creds,
                    session=session,
                )
            except StarletteHTTPException:
                return None
            finally:
                session.rollback()
            may = ctx.tenant_id is None or ctx.role == ROLE_ADMIN
            return ctx.user_id if may else None

    return await run_in_threadpool(resolve)


class BodySizeLimitMiddleware:
    """Pure-ASGI middleware: fail fast on a Content-Length above the cap,
    and count chunked/streamed bodies as they arrive so a client that
    lies about (or omits) Content-Length is cut off at the same limit.
    The import's larger cap is only for a caller who may import (#444).

    It is also where such an import waits for its body and takes its turn
    (#538): FastAPI reads and parses the body before the route or a
    dependency could refuse it. The body goes to a temporary file, and only a
    complete one takes the process's import slot — how fast a client sends
    must never decide how long everyone else waits. A caller who may not
    import takes no part in any of it."""

    def __init__(self, app, max_bytes: int, import_max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes
        self.import_max_bytes = import_max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        importer = None
        if _IMPORT_ROUTE.matches(scope)[0] is Match.FULL:
            importer = await _importer(scope)
        max_bytes = self.max_bytes if importer is None else self.import_max_bytes

        for name, value in scope.get("headers", []):
            if name == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = -1
                if declared > max_bytes:
                    await self._refuse(api_error("request_body_too_large"), scope, receive, send)
                    return
                break

        received = 0
        response_started = False

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_bytes:
                    raise _BodyTooLarge()
            return message

        async def tracking_send(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            if importer is None:
                await self.app(scope, limited_receive, tracking_send)
            else:
                await self._import(importer, scope, limited_receive, tracking_send)
        except (_BodyTooLarge, ApiError) as exc:
            # Only answer if the app hadn't started responding yet —
            # otherwise the connection is already committed and the
            # server will tear it down.
            if not response_started:
                error = exc if isinstance(exc, ApiError) else api_error("request_body_too_large")
                await self._refuse(error, scope, receive, send)

    async def _import(self, importer, scope, receive, send):
        # Before the upload: FastAPI hands a body of any other type over as it
        # is, unparsed, and its 422 would say nothing useful.
        if not is_json(Request(scope).headers.get("content-type")):
            raise api_error("import_not_json")
        with import_upload(importer), SpooledTemporaryFile(max_size=IMPORT_SPOOL_BYTES) as file:
            if not await self._store_body(receive, UploadFile(file)):
                # The client left half way: the app answers as on any route.
                await self.app(scope, receive, send)
                return
            await run_in_threadpool(check_marks, file, transfer.MAX_IMPORT_ROWS)
            with import_turn(importer):
                # In one piece: a parser needs it whole, and joining chunks
                # would hold it twice.
                file.seek(0)
                body = [await run_in_threadpool(file.read)]
                file.close()

                async def replay():
                    if body:
                        return {"type": "http.request", "body": body.pop(), "more_body": False}
                    return await receive()

                scope[IMPORT_TURN] = True
                try:
                    await self.app(scope, replay, send)
                finally:
                    # An error and the frames it went through refer to each
                    # other, the document with them: only the collector frees
                    # those, and the next import needs the memory now. In a
                    # thread, the last one used: it lets go of the route's
                    # error before it takes this, while from here the
                    # collection could run first and miss the document.
                    with CancelScope(shield=True):
                        await run_in_threadpool(gc.collect)

    @staticmethod
    async def _store_body(receive, file: UploadFile) -> bool:
        """Write the body to `file`, to its end and within
        IMPORT_UPLOAD_SECONDS. False when the client leaves first."""
        try:
            async with asyncio.timeout(IMPORT_UPLOAD_SECONDS):
                more = True
                while more:
                    message = await receive()
                    if message["type"] != "http.request":
                        return False
                    await file.write(message.get("body", b""))
                    more = message.get("more_body", False)
        except TimeoutError:
            # The rest of the body is still on its way: close, don't wait.
            raise api_error(
                "import_upload_timeout",
                seconds=IMPORT_UPLOAD_SECONDS,
                headers={"Connection": "close"},
            ) from None
        await file.seek(0)
        return True

    @staticmethod
    async def _refuse(error: ApiError, scope, receive, send):
        # The API's error shape (#419), sent from here: FastAPI — and its
        # exception handlers — never see the request.
        response = JSONResponse(
            status_code=error.status_code,
            content={"detail": error.detail, "code": error.code, "params": error.params},
            headers=error.headers,
        )
        await response(scope, receive, send)


class _BodyTooLarge(Exception):
    pass


app.add_middleware(
    BodySizeLimitMiddleware,
    max_bytes=MAX_BODY_BYTES,
    import_max_bytes=MAX_IMPORT_BYTES,
)


class SpaGzipMiddleware:
    """gzip for the web app's files — never for `/api` (#469).

    Nothing compressed before: unless the reverse proxy did, every new
    browser downloaded the 2 MB entry script and ~9 MB of service-worker
    precache as they are. The API stays out: its answers are small, and a
    compressed answer carrying a secret next to text the caller chose is
    what BREACH-style attacks measure. Level 6, not gzip's 9: the files
    are compressed per request, on the one worker."""

    def __init__(self, app):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=1024, compresslevel=6)

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "") if scope["type"] == "http" else ""
        if scope["type"] != "http" or path == "/api" or path.startswith("/api/"):
            await self.app(scope, receive, send)
            return
        await self.gzip(scope, receive, send)


app.add_middleware(SpaGzipMiddleware)


class DatabaseFileMiddleware:
    """Refuses to start on a database file that can't be opened. Here and not
    in the lifespan: an exception there is logged with the traceback of every
    router's own lifespan, some 300 lines, and nobody finds the reason in it."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan" and (problem := _database_file_problem()):
            await receive()
            await send({"type": "lifespan.startup.failed", "message": problem})
            return
        await self.app(scope, receive, send)


app.add_middleware(DatabaseFileMiddleware)


# ---------------------------------------------------------------------
# Security response headers
# ---------------------------------------------------------------------
_CSP_ENABLED = os.getenv("CSP_ENABLED", "true").lower() == "true"

# Baseline CSP, written against what the SPA actually loads:
#   - img-src: OpenFreeMap sprites and the Natural Earth raster underlay of
#     the basemap (MiniMap.tsx), plus Gravatar avatars (build_gravatar_url
#     in models.py; not with GRAVATAR_ENABLED=false, #435); data:/blob:
#     for Leaflet marker icons, PWA assets and locally-rendered base64
#     avatars.
#   - connect-src: MapLibre pulls vector tiles and glyph ranges from
#     tiles.openfreemap.org over fetch/XHR, not as <img>.
#   - worker-src / child-src blob:: MapLibre spawns its render workers from
#     a blob URL. child-src is the fallback for browsers predating
#     worker-src. MapLibre uses no eval.
#   - script-src 'wasm-unsafe-eval' (#351): the Argon2id that derives the
#     Wi-Fi vault key runs as WebAssembly (hash-wasm), and compiling a
#     module needs it. It allows WebAssembly only — `eval` / `new Function`
#     stay blocked, and no remote script is allowed.
#   - connect-src api.pwnedpasswords.com (#351), only with
#     PASSWORD_BREACH_CHECK_ENABLED: the browser checks the vault passphrase
#     itself (k-anonymity), so the hash prefix never reaches this server,
#     which holds the verifier it could narrow a guess with.
#   - style-src 'unsafe-inline': React Aria (under HeroUI) positions its
#     overlays and ThemeContext writes the accent variables through style
#     attributes at runtime; the Vite bundle itself is same-origin.
#   - no eval, no remote scripts, no embedding (frame-ancestors 'none').
def _img_src(gravatar: bool) -> str:
    return "img-src 'self' data: blob: https://tiles.openfreemap.org" + (
        " https://www.gravatar.com" if gravatar else ""
    )


_CSP_POLICY = "; ".join(
    [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        _img_src(GRAVATAR_ENABLED),
        "font-src 'self' data:",
        "connect-src 'self' https://tiles.openfreemap.org"
        + (" https://api.pwnedpasswords.com" if password_policy.breach_check_enabled else ""),
        "worker-src 'self' blob:",
        "child-src blob:",
        "manifest-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ]
)


@app.middleware("http")
async def csrf_boundary(request: Request, call_next):
    """Refuse an unsafe /api request a page of another origin may have
    started with the session cookie (#412) — rules in `csrf.py`. Inside
    `security_headers` (defined after it, so it wraps it): the 403 still
    gets the cache policy and the security headers."""
    if csrf.rejected(
        method=request.method,
        path=request.url.path,
        headers=request.headers,
        own_origin=f"{request.url.scheme}://{request.url.netloc}",
        trusted=csrf.trusted_origins(mailer.public_base_url(), allowed_origins),
    ):
        log.warning(
            "Refused a cross-site %s %s (Origin=%r, Sec-Fetch-Site=%r)",
            request.method, request.url.path,
            request.headers.get("origin"), request.headers.get("sec-fetch-site"),
        )
        return await api_error_handler(request, api_error("csrf_rejected"))
    return await call_next(request)


def _api_cache_policy(request: Request, response) -> None:
    """Every /api/* answer is `no-store` (#411): inventory, members, tokens,
    audit rows, exports — and the errors, redirects and sign-in steps around
    them. ASSIGNED, not `setdefault`: no route may opt one answer into a
    cache by accident. The offline copy the SPA keeps is an explicit,
    opt-in feature of its own (the service worker never caches /api)."""
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"


def _expire_legacy_session(request: Request, response) -> None:
    """The session cookie before #417 (`access_token`) is never read: a
    sibling subdomain can set one. A browser that still sends it gets the
    host-only copy expired, so it stops travelling with every request (a
    parent-domain copy is beyond this host's reach — and ignored too)."""
    if LEGACY_SESSION_COOKIE in request.cookies:
        response.delete_cookie(
            key=LEGACY_SESSION_COOKIE, path="/", httponly=True,
            secure=COOKIE_SECURE, samesite=COOKIE_SAMESITE,
        )


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    _api_cache_policy(request, response)
    _expire_legacy_session(request, response)
    headers = response.headers
    headers.setdefault("X-Content-Type-Options", "nosniff")
    headers.setdefault("X-Frame-Options", "DENY")
    # `strict-origin-when-cross-origin` is the modern browser default: it
    # leaks only scheme+host — never the path or query — and sends nothing
    # at all on an HTTPS→HTTP downgrade. Kept in preference to `same-origin`
    # because tile providers commonly gate on a valid Referer.
    headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    headers.setdefault(
        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
    )
    # HSTS only when the deployment says it's on HTTPS — emitting it on a
    # plain-HTTP lab instance would pin browsers to an https:// origin
    # that doesn't exist.
    if COOKIE_SECURE:
        headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000"
        )
    if _CSP_ENABLED:
        headers.setdefault("Content-Security-Policy", _CSP_POLICY)
    return response


# ---------------------------------------------------------------------
# Request access log + request-id middleware
# ---------------------------------------------------------------------
def _resolve_request_id(request: Request) -> str:
    """Honor an incoming `X-Request-ID` header when it's well-formed,
    otherwise mint a fresh 12-char hex id. The sanitisation step matters:
    the value ends up in our log lines and in the response header, so a
    raw client-supplied string would let a misbehaving caller smuggle
    newlines / control chars."""
    incoming = request.headers.get("x-request-id")
    if incoming:
        match = _REQUEST_ID_RE.match(incoming)
        if match:
            candidate = match.group(0)[:_REQUEST_ID_MAX]
            if candidate:
                return candidate
    return uuid.uuid4().hex[:12]


@app.middleware("http")
async def log_requests(request: Request, call_next):
    rid = _resolve_request_id(request)
    token = set_request_id(rid)
    start = time.perf_counter()
    try:
        response = await call_next(request)
        duration_ms = (time.perf_counter() - start) * 1000
        # Echo the request id back so the client can correlate too. Set
        # before we (optionally) emit the access line so the same id is
        # visible to whatever debugger is reading the response.
        response.headers["X-Request-ID"] = rid
        if _ACCESS_LOG_ENABLED:
            access_log.info(
                "%s %s %d %.1fms client=%s",
                request.method,
                request.url.path,
                response.status_code,
                duration_ms,
                request.client.host if request.client else "-",
            )
        return response
    finally:
        reset_request_id(token)


# ---------------------------------------------------------------------
# Application-event audit middleware
# ---------------------------------------------------------------------
# Registered AFTER the access-log middleware, so it's the OUTERMOST layer:
# on the way out it runs last, once `X-Request-ID` is on the response and the
# status is known. It records a generic audit row for tenant-scoped mutating
# requests that weren't already covered by an explicit `record_audit` call
# (those set `request.state.audit_handled = True`). Personal-scope mutations
# (tenant_id None) are deliberately not audited.
_AUDIT_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_AUDIT_VERB = {"POST": "create", "PUT": "update", "PATCH": "update", "DELETE": "delete"}


def _looks_like_uuid(s: str) -> bool:
    try:
        uuid.UUID(s)
        return True
    except (ValueError, AttributeError):
        return False


def _derive_audit_action(method: str, path: str) -> tuple[str, str, str | None]:
    """Return (target_type, verb, target_id) from an /api/<resource>[/<id>...]
    path. `target_type` is the leading resource segment singularised by
    dropping a trailing 's'; `target_id` is a trailing UUID if present."""
    rest = path[len("/api/"):] if path.startswith("/api/") else path
    segs = [s for s in rest.split("/") if s]
    resource = segs[0] if segs else "resource"
    singular = resource[:-1] if resource.endswith("s") else resource
    target_id = segs[-1] if segs and _looks_like_uuid(segs[-1]) else None
    return singular, _AUDIT_VERB.get(method, "update"), target_id


@app.middleware("http")
async def audit_application_events(request: Request, call_next):
    response = await call_next(request)
    try:
        method = request.method
        path = request.url.path
        if (
            method in _AUDIT_METHODS
            and path.startswith("/api/")
            and "/audit" not in path
            and not getattr(request.state, "audit_handled", False)
        ):
            ctx = getattr(request.state, "audit_ctx", None)
            # Only tenant-scope mutations are audited here.
            if ctx is not None and ctx.tenant_id is not None:
                status = response.status_code
                target_type, verb, target_id = _derive_audit_action(method, path)
                denied = status in (401, 403)
                actor_user_id, actor_token_id, actor_label = actor_from_ctx(ctx)
                ip = request.client.host if request.client else None
                request_id = response.headers.get("X-Request-ID")

                def write() -> None:
                    with Session(engine) as audit_session:
                        record_audit(
                            audit_session,
                            category="security" if denied else "application",
                            action="access.denied" if denied else f"{target_type}.{verb}",
                            tenant_id=ctx.tenant_id,
                            actor_user_id=actor_user_id,
                            actor_token_id=actor_token_id,
                            actor_label=actor_label,
                            target_type=target_type,
                            target_id=target_id,
                            status=status,
                            method=method,
                            path=path,
                            ip=ip,
                            request_id=request_id,
                        )
                        audit_session.commit()

                # A write can wait for SQLite's lock (#446): in a thread, so
                # the event loop — every other request — never waits with it.
                await run_in_threadpool(write)
    except Exception:
        # Auditing must never break the response.
        log.warning("Audit middleware failed", exc_info=True)
    return response


# ---------------------------------------------------------------------
# Global exception handlers
# ---------------------------------------------------------------------
@app.exception_handler(ApiError)
async def api_error_handler(request: Request, exc: ApiError):
    """Every error the API raises on purpose (#332): the English `detail` as
    always, plus the registry `code` and its `params`. Headers kept
    (WWW-Authenticate, Retry-After)."""
    return JSONResponse(
        status_code=exc.status_code,
        content=_json_safe({"detail": exc.detail, "code": exc.code, "params": exc.params}),
        headers=exc.headers,
    )


# The router's and FastAPI's own errors — no route for the path (404), not
# this method (405), a body that is not JSON (400) — in the API's shape,
# with a code like every other error (#419). Any other status keeps
# FastAPI's default answer.
_HTTP_ERROR_CODES = {
    400: "request_body_unreadable",
    404: "path_not_found",
    405: "method_not_allowed",
}


def _allowed_methods(request: Request) -> list[str]:
    """Every method some route serves on this path. Starlette's 405 lists
    only the first route that matched the path, and each method here is a
    route of its own."""
    from starlette.routing import Match

    scope = {"type": "http", "path": request.url.path, "method": request.method, "root_path": ""}
    methods: set[str] = set()
    for route in app.router.routes:
        if route.matches(scope)[0] in (Match.PARTIAL, Match.FULL):
            methods |= set(getattr(route, "methods", None) or ())
    return sorted(methods)


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    code = _HTTP_ERROR_CODES.get(exc.status_code)
    if code is None:
        return await fastapi_http_exception_handler(request, exc)
    headers = dict(exc.headers or {})
    if exc.status_code == 405:
        headers["Allow"] = ", ".join(_allowed_methods(request))
    return await api_error_handler(request, api_error(code, headers=headers or None))


# What an error repeats of a request, whatever was sent. How deep: no body the
# API takes nests half as much, and every step after this one
# (`jsonable_encoder`, `json.dumps`) recurses on the same value. How much:
# characters, a value counting one more; one text is cut at `TEXT_MAX` before.
_ECHO_MAX_DEPTH = 32
_ECHO_MAX_SIZE = 20_000
# Entries of a 422's list, which has one per wrong value.
_MAX_VALIDATION_ERRORS = 100
# Fields an error never repeats, wherever they are in what was sent: a private
# key pasted there by mistake must not come back (#618).
_NEVER_ECHOED = frozenset({"ssh_options"})


class _Room:
    """What is left of `_ECHO_MAX_SIZE` for the values that share it."""

    def __init__(self):
        self.left = _ECHO_MAX_SIZE


def _json_safe(value, room: _Room | None = None, depth: int = _ECHO_MAX_DEPTH):
    """`value` as an answer can carry it: JSON has no Infinity / NaN and no
    bytes (a body whose Content-Type isn't JSON reaches the validation as it
    came), half a surrogate pair can't be encoded (#562), and what is longer
    or nests deeper than the ceilings above is cut to "…"."""
    room = room or _Room()
    room.left -= 1
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "(not JSON)"
    if isinstance(value, str):
        text = cut(value, max(0, min(TEXT_MAX, room.left)))
        room.left -= len(text)
        return text.encode("utf-8", "replace").decode("utf-8")
    if isinstance(value, (dict, list, tuple)) and depth == 0:
        return "…"
    if isinstance(value, dict):
        safe = {}
        for k, v in value.items():
            if room.left <= 0:
                safe["…"] = "…"
                break
            safe[_json_safe(k, room)] = "…" if k in _NEVER_ECHOED else _json_safe(v, room, depth - 1)
        return safe
    if isinstance(value, (list, tuple)):
        items = []
        for v in value:
            if room.left <= 0:
                items.append("…")
                break
            items.append(_json_safe(v, room, depth - 1))
        return items
    return value


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    """FastAPI's own 422, which repeats the refused input: what JSON can't
    carry, or nests too deep to write, made the answer itself a 500
    (#548, #562). The inputs share one room — for a missing key it is
    everything around it, once per key — and never take it from the rest of
    an entry, which says what is wrong and where."""
    inputs = _Room()
    errors = [
        {k: _json_safe(v, inputs if k == "input" else None) for k, v in error.items()}
        for error in exc.errors()[:_MAX_VALIDATION_ERRORS]
    ]
    for error in errors:
        if "input" in error and not _NEVER_ECHOED.isdisjoint(error["loc"]):
            error["input"] = "…"
    return await request_validation_exception_handler(request, RequestValidationError(errors))


@app.exception_handler(IntegrityError)
async def integrity_error_handler(request: Request, exc: IntegrityError):
    """SQLAlchemy IntegrityError (unique violation, missing FK, etc.) -> 409."""
    log.warning(
        "DB integrity error on %s %s: %s",
        request.method,
        request.url.path,
        db_message(exc),
    )
    return await api_error_handler(request, api_error("integrity_violation"))


@app.exception_handler(StaleDataError)
@app.exception_handler(ObjectDeletedError)
async def deleted_meanwhile_handler(request: Request, exc: Exception):
    """The row was deleted by another request while this one saved it, or
    before it read it back -> 404, as if this one had come second (#589)."""
    log.warning("Row deleted meanwhile on %s %s", request.method, request.url.path)
    return await api_error_handler(request, api_error("deleted_meanwhile"))


@app.exception_handler(DataError)
async def data_error_handler(request: Request, exc: DataError):
    """A value the database refuses as data — PostgreSQL rejects a NUL
    character in text and a string longer than its column; SQLite stores
    both — is the caller's input: 422, not the 500 it was (#459)."""
    log.warning(
        "Value not storable on %s %s: %s",
        request.method, request.url.path, db_message(exc),
    )
    response = await api_error_handler(request, api_error("value_not_storable"))
    _api_cache_policy(request, response)
    return response


@app.exception_handler(UnicodeEncodeError)
async def unicode_error_handler(request: Request, exc: UnicodeEncodeError):
    """Half a surrogate pair (`"\\ud800"` in JSON) that no field check caught:
    no database stores it (#562)."""
    log.warning("Value not storable on %s %s: %s", request.method, request.url.path, exc.reason)
    response = await api_error_handler(request, api_error("value_not_storable"))
    _api_cache_policy(request, response)
    return response


@app.exception_handler(OperationalError)
async def operational_error_handler(request: Request, exc: OperationalError):
    """SQLite's write lock still held after the wait (#446), or the request
    PostgreSQL gave up to end a deadlock (#576) -> 503 with Retry-After: the
    request did nothing and can simply be sent again.
    Any other OperationalError is a real fault: the 500."""
    orig = getattr(exc, "orig", exc)
    if "database is locked" in str(orig) or getattr(orig, "sqlstate", None) == "40P01":
        log.warning("Database busy on %s %s", request.method, request.url.path)
        response = await api_error_handler(
            request, api_error("database_busy", headers={"Retry-After": "5"})
        )
        _api_cache_policy(request, response)
        return response
    return await unhandled_exception_handler(request, exc)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    """Last-resort handler. Logs the traceback and returns a generic 500
    so we never leak internals to the client."""
    log.exception(
        "Unhandled exception while processing %s %s",
        request.method,
        request.url.path,
    )
    # Built by Starlette's outermost middleware, past every `@app.middleware`:
    # the cache policy has to be set here (#411).
    response = await api_error_handler(request, api_error("internal_error"))
    _api_cache_policy(request, response)
    return response


# ---------------------------------------------------------------------
# Health check
# ---------------------------------------------------------------------
@app.get("/health", tags=["health"])
def health_check(session: Session = Depends(get_session)):
    """Liveness + DB connectivity probe. No auth required."""
    try:
        session.exec(text("SELECT 1"))
        return {"status": "ok", "db": True}
    except Exception:
        log.exception("Health check failed: DB unreachable")
        return JSONResponse(
            status_code=503,
            content={"status": "degraded", "db": False},
        )


@app.get("/api/version", tags=["health"])
def get_version() -> dict:
    """Public: the version this instance runs, shown by the web app. Null
    on a development build, or when the operator hides it."""
    return {"version": app_version() or None}


# The primer for agents and newcomers (#338, the llms.txt convention): what
# the schema doesn't say. Documentation like /docs, so the same switch.
if _DOCS_ENABLED:
    _LLMS_TXT = (Path(__file__).parent / "llms.txt").read_text(encoding="utf-8")

    @app.get("/llms.txt", include_in_schema=False)
    def llms_txt():
        return StarletteResponse(_LLMS_TXT, media_type="text/markdown; charset=utf-8")


# ---------------------------------------------------------------------
# Routers
# ---------------------------------------------------------------------
# Before appliances.router: /api/appliances/{appliance_id} is UUID-typed (see host_overview).
app.include_router(appliance_overview.router)
app.include_router(appliances.router)
app.include_router(bonds.router)
app.include_router(clusters.router)
app.include_router(counts.router)
app.include_router(search.router)
app.include_router(search_choices.router)
app.include_router(host_links.router)
app.include_router(in_line_devices.router)
# host_overview must precede /api/hosts/{host_id}: that route is UUID-typed
# and would answer 422 for the literal "overview".
app.include_router(host_overview.router)
app.include_router(hosts.router)
app.include_router(interfaces.router)
app.include_router(inventory.router)
app.include_router(labels.router)
app.include_router(networks.router)
app.include_router(public_addresses.router)
app.include_router(overlay_sites.router)
app.include_router(overlays.router)
app.include_router(pages.router)
app.include_router(site_vpns.router)
# Before sites.router: /api/sites/{site_id} is UUID-typed (see host_overview).
app.include_router(site_overview.router)
app.include_router(site_access.router)
app.include_router(sites.router)
app.include_router(tenants.router)
app.include_router(invitations.router)
app.include_router(topology.router)
app.include_router(transfer.router)
app.include_router(ui.router)
app.include_router(users.router)
app.include_router(account_deletion.router)
app.include_router(mfa.router)
app.include_router(passkeys.router)
# Prometheus scrape endpoint (#318), scoped like the API. Default on, like
# the docs; METRICS_ENABLED=false removes the route.
if os.getenv("METRICS_ENABLED", "true").lower() == "true":
    app.include_router(metrics.router)
app.include_router(password_reset.router)
app.include_router(token_limits_routes.router)
app.include_router(email_confirm.router)
app.include_router(reservations.router)
app.include_router(vips.router)
# Before wifis.router: /api/wifis/{wifi_id} is UUID-typed (see host_overview).
app.include_router(wifi_overview.router)
app.include_router(wifis.router)
app.include_router(wifi_vault.router)
app.include_router(workspace.router)

# OIDC routes are only mounted when AUTH_MODE=oidc. In local mode the
# /api/auth/oidc/* URLs return a natural 404, so the frontend can probe
# them safely (and the IdP doesn't get accidental traffic).
if auth_config.mode == "oidc":
    app.include_router(auth_oidc.router)


# ---------------------------------------------------------------------
# Frontend SPA (production / Docker)
#
# In Docker the built frontend (`vite build`) is copied into the image
# and `STATIC_DIR` points at it. The order matters: this block MUST
# come AFTER all API `include_router` calls because the SPA fallback
# uses a catch-all path matcher and FastAPI resolves routes in
# registration order.
#
# During local dev no `STATIC_DIR` is set → this block is a no-op and
# the frontend is served by `vite dev` on its own port with CORS
# allowing the API origin (legacy two-process setup).
# ---------------------------------------------------------------------


def _spa_file(root: Path, full_path: str) -> Path | None:
    """The bundled file at this URL path, None when there is none (the SPA's
    own route). A path outside the bundle, or one no file can have (a NUL,
    a name too long), is a 404, not the 500 the file system's error was
    (#562)."""
    if not full_path:
        return None
    try:
        candidate = (root / full_path).resolve()
        candidate.relative_to(root.resolve())
        return candidate if candidate.is_file() else None
    except (ValueError, OSError):
        raise api_error("path_not_found")


_STATIC_DIR = os.getenv("STATIC_DIR")
if _STATIC_DIR:
    static_path = Path(_STATIC_DIR)
    if static_path.is_dir():
        # Vite emits hashed assets under `assets/`. We mount that
        # subdirectory directly so HeroUI/font/leaflet bundles get
        # streamed with the right `Content-Type` and cache headers.
        # `_ImmutableStaticFiles` adds `Cache-Control: public,
        # max-age=31536000, immutable` because every file under
        # `assets/` carries a content-hash in its name.
        assets_path = static_path / "assets"
        if assets_path.is_dir():
            app.mount(
                "/assets",
                _ImmutableStaticFiles(directory=str(assets_path)),
                name="assets",
            )

        # SPA fallback — every GET that didn't match an API route
        # returns `index.html` so client-side routing (react-router)
        # can take over. The `{full_path:path}` matcher must NOT
        # collide with API prefixes, so we explicitly reject any path
        # that starts with `api/` or `health` (those would otherwise
        # 404 through here instead of returning the API's own error).
        index_html = static_path / "index.html"

        @app.get("/{full_path:path}", include_in_schema=False)
        async def _spa_fallback(full_path: str):
            # `full_path` is the URL path WITHOUT the leading slash:
            #   /api          -> "api"
            #   /api/         -> "api/"
            #   /api/foo      -> "api/foo"
            #   /health       -> "health"  (only hits us if the specific
            #                                 @app.get("/health") above
            #                                 didn't match — shouldn't
            #                                 happen, but defend anyway)
            if (
                full_path in ("api", "health")
                or full_path.startswith("api/")
            ):
                raise api_error("path_not_found")

            # Serve real static files at the root (logo.svg, favicon.ico,
            # manifest.webmanifest, apple-touch-icon-*.png, pwa-*.png,
            # maskable-icon-*.png, sw.js, registerSW.js, ...) BEFORE
            # falling back to the SPA index. Without this, every
            # root-level public asset would receive index.html as
            # response body. /assets/* still goes through the
            # _ImmutableStaticFiles mount above and never reaches here.
            candidate = _spa_file(static_path, full_path)
            if candidate is not None:
                # Service-worker script, registerSW shim, and the PWA
                # manifest must never be served from a stale cache:
                # browsers detect SW updates by byte-comparing the
                # fetched script, which only works if the fetch goes
                # to the network.  The manifest is read on every install
                # / update check and must also stay fresh.
                if candidate.name in _NO_CACHE_FILENAMES:
                    return FileResponse(
                        candidate,
                        headers={
                            "Cache-Control": "no-cache, no-store, must-revalidate"
                        },
                    )
                return FileResponse(candidate)

            if not index_html.is_file():
                raise api_error("spa_bundle_missing")
            # `index.html` is never hashed and must always be fresh so that
            # a new build is discovered on the next page load / navigation.
            return FileResponse(
                index_html,
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )

        log.info("Serving frontend SPA from %s", static_path)
    else:
        log.warning(
            "STATIC_DIR=%s is set but the directory does not exist; "
            "frontend will NOT be served.",
            _STATIC_DIR,
        )

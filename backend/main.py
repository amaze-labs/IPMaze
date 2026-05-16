import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

# Image version baked in at build time via the Dockerfile `ARG APP_VERSION`.
# Empty in dev (no Docker build → no ARG) → the SPA hides the version
# tag in the sidebar.
APP_VERSION = os.getenv("APP_VERSION", "").strip()

from alembic import command
from alembic.config import Config
from fastapi import FastAPI, HTTPException, Request, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

from routers import (
    auth_oidc,
    clusters,
    hosts,
    interfaces,
    labels,
    networks,
    site_vpns,
    sites,
    transfer,
    users,
    vips,
    wifis,
)
from dependencies import auth_config, engine, get_session
from logging_config import configure_logging, get_logger

# ---------------------------------------------------------------------
# Logging — configure as early as possible
# ---------------------------------------------------------------------
configure_logging()
log = get_logger()
access_log = get_logger("access")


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
    command.upgrade(cfg, "head")


# ---------------------------------------------------------------------
# Lifespan: replaces the deprecated @app.on_event("startup"/"shutdown")
# ---------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("Starting IPMaze API")
    log.info("Running database migrations")
    _run_migrations()
    log.info("Database up to date")
    yield
    log.info("Shutting down IPMaze API")
    engine.dispose()


app = FastAPI(title="IPMaze API", lifespan=lifespan)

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

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------
# Request access log middleware
# ---------------------------------------------------------------------
@app.middleware("http")
async def log_requests(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - start) * 1000
    access_log.info(
        "%s %s -> %d (%.1f ms)",
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
    )
    return response


# ---------------------------------------------------------------------
# Global exception handlers
# ---------------------------------------------------------------------
@app.exception_handler(IntegrityError)
async def integrity_error_handler(request: Request, exc: IntegrityError):
    """SQLAlchemy IntegrityError (unique violation, missing FK, etc.) -> 409."""
    log.warning(
        "DB integrity error on %s %s: %s",
        request.method,
        request.url.path,
        getattr(exc, "orig", exc),
    )
    return JSONResponse(
        status_code=409,
        content={
            "detail": (
                "Database integrity violation "
                "(likely a duplicate or missing reference)."
            )
        },
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    """Last-resort handler. Logs the traceback and returns a generic 500
    so we never leak internals to the client."""
    log.exception(
        "Unhandled exception while processing %s %s",
        request.method,
        request.url.path,
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
    )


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
    """Public — returns the image version baked in at build time
    (empty string in dev → null in the response, populated in prod
    images). The SPA reads this to render the version tag in the
    sidebar; null means "hide the tag entirely"."""
    return {"version": APP_VERSION or None}


# ---------------------------------------------------------------------
# Routers
# ---------------------------------------------------------------------
app.include_router(clusters.router)
app.include_router(hosts.router)
app.include_router(interfaces.router)
app.include_router(labels.router)
app.include_router(networks.router)
app.include_router(site_vpns.router)
app.include_router(sites.router)
app.include_router(transfer.router)
app.include_router(users.router)
app.include_router(vips.router)
app.include_router(wifis.router)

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
_STATIC_DIR = os.getenv("STATIC_DIR")
if _STATIC_DIR:
    static_path = Path(_STATIC_DIR)
    if static_path.is_dir():
        # Vite emits hashed assets under `assets/`. We mount that
        # subdirectory directly so HeroUI/font/leaflet bundles get
        # streamed with the right `Content-Type` and cache headers.
        assets_path = static_path / "assets"
        if assets_path.is_dir():
            app.mount(
                "/assets",
                StaticFiles(directory=str(assets_path)),
                name="assets",
            )

        # SPA fallback — every GET that didn't match an API route
        # returns `index.html` so client-side routing (react-router)
        # can take over. The `{full_path:path}` matcher must NOT
        # collide with API prefixes, so we explicitly reject any path
        # that starts with `api/` or `health` (those would otherwise
        # 404 through here instead of returning the API's own error).
        index_html = static_path / "index.html"

        @app.get("/{full_path:path}")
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
                raise HTTPException(status_code=404)

            # Serve real static files at the root (logo.jpg, favicon.ico,
            # manifest.webmanifest, apple-touch-icon-*.png, pwa-*.png,
            # maskable-icon-*.png, sw.js, registerSW.js, ...) BEFORE
            # falling back to the SPA index. Without this, every
            # root-level public asset would receive index.html as
            # response body. /assets/* still goes through the
            # StaticFiles mount above and never reaches here.
            if full_path:
                candidate = (static_path / full_path).resolve()
                try:
                    candidate.relative_to(static_path.resolve())
                except ValueError:
                    # Path traversal attempt → deny.
                    raise HTTPException(status_code=404)
                if candidate.is_file():
                    return FileResponse(candidate)

            if not index_html.is_file():
                raise HTTPException(status_code=500, detail="SPA bundle missing")
            return FileResponse(index_html)

        log.info("Serving frontend SPA from %s", static_path)
    else:
        log.warning(
            "STATIC_DIR=%s is set but the directory does not exist; "
            "frontend will NOT be served.",
            _STATIC_DIR,
        )

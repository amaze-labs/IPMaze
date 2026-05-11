import os
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

from routers import (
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
from dependencies import create_db_and_tables, engine, get_session
from logging_config import configure_logging, get_logger

# ---------------------------------------------------------------------
# Logging — configure as early as possible
# ---------------------------------------------------------------------
configure_logging()
log = get_logger()
access_log = get_logger("access")


# ---------------------------------------------------------------------
# Lifespan: replaces the deprecated @app.on_event("startup"/"shutdown")
# ---------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("Starting IPMaze API")
    create_db_and_tables()
    log.info("Database ready")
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

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routers import hosts, interfaces, labels, networks, sites, users, wifis
from dependencies import create_db_and_tables, engine


# ---------------------------------------------------------------------
# Lifespan: replaces the deprecated @app.on_event("startup"/"shutdown")
# ---------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    # --- startup ---
    create_db_and_tables()
    yield
    # --- shutdown ---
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
# Routers
# ---------------------------------------------------------------------
app.include_router(hosts.router)
app.include_router(interfaces.router)
app.include_router(labels.router)
app.include_router(networks.router)
app.include_router(sites.router)
app.include_router(users.router)
app.include_router(wifis.router)

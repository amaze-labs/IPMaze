# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze — single-image production build.
#
# Three stages:
#   1. frontend-builder → `vite build` produces the static SPA bundle.
#   2. backend-builder  → `uv sync` materialises the Python deps into a venv.
#   3. runtime          → minimal Python image that bundles the venv + the
#                          built SPA, served by uvicorn on port 8000 (not
#                          `fastapi run`: see the CMD below, #283).
#
# Build from the repo root:
#   docker build -t ipmaze .
#
# Run (DB persisted on a host bind-mount):
#   docker run -d --name ipmaze -p 8000:8000 \
#     -e SECRET_KEY="$(python -c 'import secrets;print(secrets.token_hex(32))')" \
#     -v $PWD/ipmaze-data:/data ipmaze
#
# Or use the bundled `docker compose up -d` (see docker-compose.yml).
# =============================================================================


# -----------------------------------------------------------------------------
# 1. Frontend builder
# -----------------------------------------------------------------------------
# The bundle is static files, the same for every architecture: build it on
# the build machine's own platform, once, instead of under QEMU for arm64
# (#520 — an emulated `npm ci` took minutes and failed releases).
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS frontend-builder

WORKDIR /build

# Copy only the manifest first so the npm install layer is cached as long as
# the lockfile is unchanged. The actual sources land after `npm ci`.
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
RUN npm run build


# -----------------------------------------------------------------------------
# 2. Backend builder (Python venv with `uv`)
# -----------------------------------------------------------------------------
FROM python:3.15-slim-bookworm@sha256:498829c717b1e59fc42f0e7865eafe4e04ca0f70a3769d4ae70ba218df54507c AS backend-builder

# uv is a fast, drop-in pip replacement that reads pyproject.toml + uv.lock
# directly. Installed once at the image level.
RUN pip install --no-cache-dir uv==0.11.14 \
 && apt-get update \
 && apt-get install -y --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Lockfile + manifest first → docker cache for the dep-install layer.
COPY backend/pyproject.toml backend/uv.lock ./

# `--frozen` requires uv.lock to be in sync with pyproject.toml — that's what
# we want for a reproducible image build. `--no-dev` skips the pytest group.
# `UV_PROJECT_ENVIRONMENT` puts the venv in a stable path we'll COPY in the
# runtime stage.
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_LINK_MODE=copy
RUN uv sync --frozen --no-dev --no-install-project


# -----------------------------------------------------------------------------
# 3. Runtime
# -----------------------------------------------------------------------------
FROM python:3.15-slim-bookworm@sha256:498829c717b1e59fc42f0e7865eafe4e04ca0f70a3769d4ae70ba218df54507c AS runtime

# Image version baked at build time. Default is empty so a plain
# `docker build .` (no --build-arg) produces an image whose
# /api/version returns null → the SPA hides the version tag in the
# sidebar. Set via `docker build --build-arg APP_VERSION=v1.2.3 .`
# or `APP_VERSION=v1.2.3 docker compose build`.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION

# Runtime-only deps: curl is used by the HEALTHCHECK. No build-essential here.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

# Run as an unprivileged user. The /data volume gets chowned at build time so
# the bind-mount inherits the right ownership when nothing is mounted; if a
# host volume IS mounted, the user must ensure it's writable by uid 1000.
RUN groupadd --system --gid 1000 app \
 && useradd --system --uid 1000 --gid 1000 --home /home/app --create-home app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    # glibc keeps a pool of freed memory per thread, up to 8 per CPU: a large
    # import would leave its own behind in each thread it happens to run on.
    MALLOC_ARENA_MAX=2 \
    PATH="/opt/venv/bin:$PATH" \
    # Defaults that the user can override at `docker run -e ...`
    DATABASE_FILE=/data/database.db \
    STATIC_DIR=/app/static \
    ACCESS_TOKEN_EXPIRE_SECONDS=43200 \
    COOKIE_SECURE=false \
    COOKIE_SAMESITE=strict \
    LOG_LEVEL=INFO \
    # Empty allowlist by default — same-origin SPA needs no CORS. Override
    # if you put a reverse proxy on a different hostname.
    CORS_ALLOWED_ORIGINS="" \
    # Which peers are trusted to set X-Forwarded-* (uvicorn reads this
    # env var). Default is loopback only: with `*` ANY direct client
    # could spoof its IP via X-Forwarded-For and bypass IP-keyed rate
    # limits / pollute the audit log. When running behind a reverse
    # proxy (Caddy / Traefik / nginx), set this to the proxy's IP or
    # CIDR so the app sees real client addresses.
    FORWARDED_ALLOW_IPS="127.0.0.1"

# Bring in the venv first so changes to source code don't bust this layer.
COPY --from=backend-builder /opt/venv /opt/venv

WORKDIR /app

# Backend source, then the built SPA.
COPY --chown=app:app backend/ ./
COPY --from=frontend-builder --chown=app:app /build/dist ./static

# The licence this image is under, and those of what it bundles (#553).
COPY LICENSE THIRD-PARTY-NOTICES.md /usr/share/licenses/ipmaze/

# /data is the SQLite home — must be writable, and an empty volume should
# work out of the box.
RUN mkdir -p /data && chown -R app:app /data /app

USER app
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost:8000/health >/dev/null || exit 1

# Started with uvicorn directly, not `fastapi run` (#283): fastapi-cli
# imports main.py first (to find the app) and only then hands uvicorn its
# own logging config, which re-installs uvicorn's handlers over the ones
# `configure_logging()` set up — every request was logged twice, and
# uvicorn's messages skipped LOG_FORMAT / LOG_UVICORN_LEVEL. uvicorn applies
# its config first and imports the app after, so ours has the last word.
# `--proxy-headers` honours X-Forwarded-* from the reverse proxy; which
# peers may set them is the `FORWARDED_ALLOW_IPS` env var (see above),
# read by uvicorn itself.
#
# We pin `--workers 1` because the app uses SQLite — multiple worker
# processes would each open their own connection pool and contend on
# the single-writer database lock. Switch to Postgres if you ever
# need horizontal scaling.
CMD ["uvicorn", "main:app", \
     "--host", "0.0.0.0", \
     "--port", "8000", \
     "--workers", "1", \
     "--proxy-headers"]

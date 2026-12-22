# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze → MazeDNS sync sidecar (Python).
# Build: docker build -t ipmaze-mazedns ./integrations/mazedns
# One container per IPMaze account (or tenant). Configure entirely via env
# (see .env.example).
# =============================================================================

# The dependencies are the ones in uv.lock, exactly (#464): installed with
# uv from the lock in a builder stage, never resolved from pyproject's
# ranges at build time. The package itself is not built or installed — it
# runs from /app with `python -m` — so no build backend is fetched either.
FROM python:3.15-slim@sha256:08a4c22c92b79ec821a7ad49768480039ee5b7accac3955228e75366e30abc8e AS builder

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

# The same uv as the API image's builder.
RUN pip install uv==0.11.14

WORKDIR /build
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project


FROM python:3.15-slim@sha256:08a4c22c92b79ec821a7ad49768480039ee5b7accac3955228e75366e30abc8e

# - PYTHONUNBUFFERED: logs stream immediately (no stdio buffering in the loop).
# - PYTHONDONTWRITEBYTECODE: no .pyc clutter in the layer.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/opt/venv/bin:$PATH"

COPY --from=builder /opt/venv /opt/venv

WORKDIR /app
COPY mazedns_sync ./mazedns_sync
COPY LICENSE /usr/share/licenses/ipmaze/

# Drop privileges — the sidecar only needs outbound HTTP.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin mazedns
USER 1000

ENV SYNC_INTERVAL_SECONDS=300 \
    LOG_LEVEL=INFO

# Default to the loop entry point; `--check` is available for a healthcheck:
#   docker run --rm --env-file mazedns.env ghcr.io/amaze-labs/ipmaze-mazedns:latest --check
ENTRYPOINT ["python", "-m", "mazedns_sync"]

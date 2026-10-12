# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze ↔ NetBird sync sidecar (Python).
# Build: docker build -t ipmaze-netbird ./integrations/netbird
# ONE container per NetBird ACCOUNT (not per Site — NetBird spans them all).
# Configure entirely via env (see .env.example).
# =============================================================================

FROM python:3.14-slim AS base

# - PYTHONUNBUFFERED: logs stream immediately (no stdio buffering in the loop).
# - PYTHONDONTWRITEBYTECODE: no .pyc clutter in the layer.
# - PIP_NO_CACHE_DIR: smaller image.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY pyproject.toml README.md ./
COPY netbird_sync ./netbird_sync
RUN pip install .

# Drop privileges — the sidecar only needs outbound HTTP.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin netbird
USER 1000

ENV SYNC_INTERVAL_SECONDS=300 \
    LOG_LEVEL=INFO

# Default to the loop entry point; `--check` is available for a healthcheck:
#   docker run --rm --env-file netbird.env ghcr.io/<owner>/ipmaze-netbird:test-latest --check
ENTRYPOINT ["python", "-m", "netbird_sync"]

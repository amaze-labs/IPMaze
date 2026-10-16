# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze ↔ Omada sync sidecar (Python).
# Build: docker build -t ipmaze-omada ./integrations/omada
# One container per IPMaze Site. Configure entirely via env (see .env.example).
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

# Install dependencies + the package itself. Copying pyproject first would let
# us cache deps, but the dep set is tiny (httpx/pydantic/tenacity) so we just
# copy everything and install once.
COPY pyproject.toml README.md ./
COPY omada_sync ./omada_sync
RUN pip install .

# Drop privileges — the sidecar only needs outbound HTTP.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin omada
USER 1000

ENV SYNC_INTERVAL_SECONDS=300 \
    LOG_LEVEL=INFO

# Default to the loop entry point; `--check` is available for a healthcheck:
#   docker run --rm --env-file omada.env ghcr.io/<owner>/ipmaze-omada:test-latest --check
ENTRYPOINT ["python", "-m", "omada_sync"]

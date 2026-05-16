# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze speedtest agent.
#
# A tiny sidecar that runs Ookla's `speedtest` CLI on a schedule and POSTs
# the result to the IPMaze backend. Meant to be deployed inside the
# network you want to measure (typically one container per Site, set
# `IPMAZE_SITE_ID` accordingly).
#
# Build:
#   docker build -t ipmaze-agent ./agent
#
# Run:
#   docker run -d --name ipmaze-agent \
#     -e IPMAZE_URL=https://ipmaze.example.com \
#     -e IPMAZE_SITE_ID=<uuid> \
#     -e IPMAZE_TOKEN=ipmz_xxx \
#     ipmaze-agent
# =============================================================================

FROM python:3.12-slim-bookworm

# Install Ookla's official speedtest CLI from their Debian repo. The
# repo's setup script handles arch detection (amd64 / arm64 are both
# published) and adds the apt source + signing key. ca-certificates is
# required for HTTPS to api.ipify.org and the IPMaze backend.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl gnupg ca-certificates \
 && curl -fsSL https://packagecloud.io/install/repositories/ookla/speedtest-cli/script.deb.sh | bash \
 && apt-get install -y --no-install-recommends speedtest \
 && apt-get purge -y --auto-remove curl gnupg \
 && rm -rf /var/lib/apt/lists/*

# Unprivileged user — the speedtest CLI doesn't need root.
RUN groupadd --system --gid 1000 agent \
 && useradd --system --uid 1000 --gid 1000 --home /home/agent --create-home agent

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY agent.py ./

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    AGENT_INTERVAL_SECONDS=3600 \
    AGENT_LOG_LEVEL=INFO

USER agent

CMD ["python", "/app/agent.py"]

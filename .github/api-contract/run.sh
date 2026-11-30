#!/usr/bin/env bash
# The API contract run (#419), the same locally and in CI:
#   .github/api-contract/run.sh [extra schemathesis args]
# Starts the API on a temporary SQLite (registration on just long enough to
# create the run's account), restarts it with registration off, and runs
# Schemathesis with .github/api-contract/schemathesis.toml. Needs uv.
# With DATABASE_URL set (an EMPTY PostgreSQL database), the API runs on it
# instead of the temporary SQLite (#459).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
# A free port, not a fixed one: two runs can share a self-hosted runner.
port="${API_CONTRACT_PORT:-$(cd "$repo/backend" && uv run --frozen python -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')}"
base="http://127.0.0.1:${port}"
schemathesis="${SCHEMATHESIS_VERSION:-4.33.1}"
pid=""

stop() { if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; pid=""; fi; }
trap 'stop; rm -rf "$work"' EXIT

start() {
  (cd "$repo/backend" && \
    DATABASE_FILE="$work/contract.db" \
    SECRET_KEY="contract-run-only-0123456789abcdef0123456789abcdef" \
    RATE_LIMIT_ENABLED=false LOG_ACCESS_ENABLED=false LOG_LEVEL=WARNING \
    REGISTRATION_ENABLED="$1" \
    uv run --frozen uvicorn main:app --host 127.0.0.1 --port "$port" > "$work/api-$1.log" 2>&1) &
  pid=$!
  for _ in $(seq 1 60); do
    curl -sf "$base/health" > /dev/null && return 0
    sleep 1
  done
  cat "$work/api-$1.log"
  echo "the API did not start" >&2
  exit 1
}

start true
token="$(cd "$repo/backend" && uv run --frozen python -I "$here/seed.py" "$base" "$repo/docs/demo-workspace.json")"
stop
start false

IPMAZE_TOKEN="$token" uvx --from "schemathesis==${schemathesis}" schemathesis \
  --config-file "$here/schemathesis.toml" \
  run "$base/openapi.json" "$@"

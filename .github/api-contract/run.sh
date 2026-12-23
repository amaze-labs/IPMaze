#!/usr/bin/env bash
# The API contract run (#419), the same locally and in CI:
#   .github/api-contract/run.sh [extra schemathesis args]
# By default the phases that send the same requests every time, Examples and
# Coverage: this run blocks a pull request and a release, so it must not
# depend on luck (#596). Fuzzing, which does, is the nightly run's
# (fuzz-api.yml):
#   .github/api-contract/run.sh --phases fuzzing,stateful --max-time 300 --seed 7
# Starts the API on a temporary SQLite (registration on just long enough to
# create the run's account), restarts it with registration off, and runs
# Schemathesis with .github/api-contract/schemathesis.toml. Needs uv.
# With DATABASE_URL set (an EMPTY PostgreSQL database), the API runs on it
# instead of the temporary SQLite (#459).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
# A free port, not a fixed one: two runs can share a machine.
port="${API_CONTRACT_PORT:-$(cd "$repo/backend" && uv run --frozen python -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')}"
base="http://127.0.0.1:${port}"
schemathesis="${SCHEMATHESIS_VERSION:-4.33.1}"
pid=""

up() { curl -sf "$base/health" > /dev/null; }

# The server runs in a process group of its own (#477): `uv run` starts
# Python as a child, and killing only `uv` left uvicorn listening — the
# seeding server, registration on, was still there when the second one
# failed to bind, and the contract ran against the wrong server.
stop() {
  if [ -n "$pid" ]; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=""
    for _ in $(seq 1 30); do up || return 0; sleep 1; done
    echo "the API on $base did not stop" >&2
    exit 1
  fi
}
# On a failure, what the server logged at ERROR (a 500's traceback): the
# report only shows the request, and $work goes with the trap.
server_errors() {
  grep -h -A 40 '\[ERROR\]' "$work"/api-*.log 2>/dev/null | head -n 400 || true
}
trap 'status=$?; stop; [ "$status" -eq 0 ] || server_errors; rm -rf "$work"' EXIT

start() {
  if up; then
    echo "something already answers on $base" >&2
    exit 1
  fi
  (cd "$repo/backend" && \
    export DATABASE_FILE="$work/contract.db" \
      SECRET_KEY="contract-run-only-0123456789abcdef0123456789abcdef" \
      RATE_LIMIT_ENABLED=false LOG_ACCESS_ENABLED=false LOG_LEVEL=WARNING \
      REGISTRATION_ENABLED="$1" && \
    exec setsid uv run --frozen uvicorn main:app --host 127.0.0.1 --port "$port" > "$work/api-$1.log" 2>&1) &
  pid=$!
  for _ in $(seq 1 60); do
    # Our own server, not whatever else may hold the port.
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    up && return 0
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
  run "$base/openapi.json" --phases examples,coverage "$@"

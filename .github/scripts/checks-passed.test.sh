#!/usr/bin/env bash
# Checks checks-passed.sh against made-up answers of the API. Run from
# anywhere: .github/scripts/checks-passed.test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/checks-passed.sh"
bin=$(mktemp -d)
trap 'rm -rf "$bin"' EXIT
# In place of the real `gh`: prints $ANSWER, or fails when there is none.
# shellcheck disable=SC2016 # expanded when it runs
printf '#!/bin/sh\n[ -n "$ANSWER" ] && printf "%%s" "$ANSWER"\n' > "$bin/gh"
chmod +x "$bin/gh"
export PATH="$bin:$PATH" GITHUB_REPOSITORY=example/repo ANSWER

run() { echo "{\"run_number\":$1,\"status\":\"$2\",\"conclusion\":$3,\"html_url\":\"https://example.com/$1\"}"; }
expect() { # <pass|refuse> <what> <run>...
  local want=$1 what=$2 got=pass; shift 2
  ANSWER="{\"workflow_runs\":[$(IFS=,; echo "$*")]}"
  "$script" abc123 > /dev/null 2>&1 || got=refuse
  [ "$got" = "$want" ] || { echo "FAIL: $what -> $got, want $want" >&2; exit 1; }
}

expect pass   "passed"            "$(run 1 completed '"success"')"
expect refuse "failed"            "$(run 1 completed '"failure"')"
expect refuse "cancelled"         "$(run 1 completed '"cancelled"')"
expect refuse "still running"     "$(run 1 in_progress null)"
expect refuse "never ran"
expect refuse "the latest failed" "$(run 1 completed '"success"')" "$(run 2 completed '"failure"')"
expect pass   "the latest passed" "$(run 2 completed '"success"')" "$(run 1 completed '"failure"')"
ANSWER=""
if "$script" abc123 > /dev/null 2>&1; then
  echo "FAIL: an API that doesn't answer must refuse" >&2; exit 1
fi
echo "checks-passed.sh: all checks passed"

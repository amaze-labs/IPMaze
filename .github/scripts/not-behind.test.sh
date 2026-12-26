#!/usr/bin/env bash
# Checks not-behind.sh against throwaway repositories. Run from anywhere:
#   .github/scripts/not-behind.test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/not-behind.sh"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
git init -q "$dir/repo"
cd "$dir/repo"
git config user.email ci@example.com
git config user.name ci
git config commit.gpgsign false

commit() { git commit -q --allow-empty -m "$1"; }
expect() { # <pass|refuse> <what>
  local got=pass
  "$script" > /dev/null 2>&1 || got=refuse
  [ "$got" = "$1" ] || { echo "FAIL: $2 -> $got, want $1" >&2; exit 1; }
}

commit "feat: a"
expect pass "no release yet"
git tag 3.9.0
expect pass "the release itself"
commit "feat: b"
expect pass "newer than the last release"
failed=$(git rev-parse HEAD)
commit "fix: c"
git tag 3.10.0             # after 3.9.0, though not alphabetically
commit "fix: d"
expect pass "newer than the last release, again"
git clone -q --depth 1 "file://$dir/repo" "$dir/shallow"
git checkout -q "$failed"
expect refuse "a failed release, run again after a newer one"
cd "$dir/shallow"
expect refuse "a clone without the history"
echo "not-behind.sh: all checks passed"

#!/usr/bin/env bash
# Checks what-changed.sh against a throwaway repository with the real
# what-to-check.json. Run from anywhere: .github/scripts/what-changed.test.sh
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT

# A path that is gone would never count as changed: its check would stop
# running and nobody would notice.
jq -r '.images[].paths[], .verify[].paths[]' "$here/../what-to-check.json" | sort -u | while read -r path; do
  [ -e "$here/../../$path" ] || { echo "FAIL: what-to-check.json names $path, which does not exist" >&2; exit 1; }
done

cd "$repo"
git init -q
git config user.email ci@example.com
git config user.name ci
git config commit.gpgsign false
mkdir -p .github
cp "$here/../what-to-check.json" .github/

expect() { # <name> <want> <base>
  local got
  got=$("$here/what-changed.sh" "$3" | sed -n "s/^$1=//p")
  [ "$got" = "$2" ] || { echo "FAIL: $1 from '$3' -> $got, want $2" >&2; exit 1; }
}
change() { mkdir -p "$(dirname "$1")"; echo x >> "$1"; git add -A; git commit -q -m "$1"; }

change README.md
all=$(jq -c '[.verify[].key]' .github/what-to-check.json)
expect verify "$all" ""
change docs/api.md
expect verify '[]' HEAD^
expect rebuild '[]' HEAD^
expect build_matrix '{"include":[]}' HEAD^
expect publish_matrix '{"include":[]}' HEAD^
change docs/demo-workspace.json
expect verify '["backend"]' HEAD^
expect rebuild '[]' HEAD^
change docs/demo-workspace-small.json
expect verify '["backend"]' HEAD^
expect rebuild '[]' HEAD^
change frontend/src/a.ts
expect verify '["frontend","image"]' HEAD^
expect rebuild '["api"]' HEAD^
change integrations/position/main.go
expect verify '["position"]' HEAD^
expect rebuild '["position"]' HEAD^
expect publish_matrix '{"include":[{"key":"position","name":"ipmaze-position","context":"integrations/position"}]}' HEAD^
expect verify '["backend","frontend","image","position"]' HEAD~3
if "$here/what-changed.sh" nope > /dev/null 2>&1; then
  echo "FAIL: an unknown base must be refused" >&2; exit 1
fi
echo "what-changed.sh: all checks passed"

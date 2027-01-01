#!/usr/bin/env bash
# Checks publish-image.sh against a registry that is late (#763), which the
# rehearsal's own never is: a `docker` that fails as many times as it is told.
# Run from anywhere:
#   .github/scripts/publish-image.test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/publish-image.sh"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/bin"
cat > "$dir/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# docker buildx imagetools <create|inspect> …
echo "$3" >> "$FAKE_DIR/calls"
[ "$(grep -cx "$3" "$FAKE_DIR/calls")" -gt "$(cat "$FAKE_DIR/$3")" ]
FAKE
printf '#!/bin/sh\n' > "$dir/bin/sleep"
chmod +x "$dir/bin/docker" "$dir/bin/sleep"

export PATH="$dir/bin:$PATH" FAKE_DIR="$dir" IMAGE=registry.example/app VERSION=1.0.1 PREV=1.0.0 REBUILT=false
export GITHUB_SERVER_URL=https://example.com GITHUB_REPOSITORY=owner/app

expect() { # <pass|fail> <failed writes> <failed reads> <what>
  local got=pass
  : > "$dir/calls"
  echo "$2" > "$dir/create"
  echo "$3" > "$dir/inspect"
  "$script" > /dev/null 2>&1 || got=fail
  [ "$got" = "$1" ] || { echo "FAIL: $4 -> $got, want $1" >&2; exit 1; }
}

expect pass 0 0 "published and readable at once"
expect pass 2 0 "a digest that can't be read yet"
expect pass 0 1 "a new tag that can't be read yet"
expect pass 2 2 "both"
expect fail 9 0 "never published"
expect fail 0 9 "never readable"
echo "publish-image.sh: all checks passed"

#!/usr/bin/env bash
# Start a built IPMaze image and check that it works: ./smoke-test-image.sh <image>
# Publishes no port (it asks from inside the container), so it runs next to
# anything else. Used by verify-image.yml; runs locally too.
set -euo pipefail

image=${1:?usage: smoke-test-image.sh <image>}
name="ipmaze-smoke-$$"
volume="$name"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm -f "$volume" >/dev/null 2>&1 || true' EXIT

fail() {
  echo "::error::$1"
  docker logs --tail 50 "$name" 2>&1 || true
  exit 1
}
get() { docker exec "$name" curl -fsS --max-time 5 "http://localhost:8000$1"; }

echo "1. Without SECRET_KEY it refuses to start and says why"
set +e
output=$(timeout 60 docker run --rm "$image" 2>&1)
status=$?
set -e
[ "$status" -ne 0 ] && [ "$status" -ne 124 ] || fail "expected a refusal to start, got status $status"
grep -q "SECRET_KEY environment variable is not set" <<<"$output" || fail "the refusal does not name SECRET_KEY"

echo "   On a data folder it can't write it does too"
set +e
output=$(timeout 60 docker run --rm --tmpfs /data:uid=0,gid=0,mode=755 \
  -e SECRET_KEY="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" "$image" 2>&1)
status=$?
set -e
[ "$status" -ne 0 ] && [ "$status" -ne 124 ] || fail "expected a refusal to start, got status $status"
grep -q "/data is not writable by uid 1000" <<<"$output" || fail "the refusal does not name the folder"

wait_healthy() {
  for _ in $(seq 60); do
    grep -q '"db":true' <<<"$(get /health 2>/dev/null)" && return 0
    [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail "the container stopped"
    sleep 1
  done
  fail "not healthy after 60 s"
}

echo "2. It starts on an empty volume, migrated"
docker volume create "$volume" >/dev/null
docker run -d --name "$name" -v "$volume:/data" \
  -e SECRET_KEY="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" "$image" >/dev/null
wait_healthy

echo "3. It serves the app and the API"
page=$(get /)
grep -q '<div id="root"' <<<"$page" || fail "/ is not the web interface"
script=$(grep -oE '/assets/[^"]+\.js' <<<"$page" | head -n1)
[ -n "$script" ] || fail "the page names no script"
get "$script" >/dev/null || fail "$script is not served"
# Not `get … | grep -q`: grep leaves at the first match, curl then fails on the
# closed pipe, and with pipefail the check fails at random (#596).
spec=$(get /openapi.json) || fail "/openapi.json is not served"
grep -q '"/api/hosts"' <<<"$spec" || fail "/openapi.json does not describe the API"

echo "4. It carries its licences"
for f in LICENSE THIRD-PARTY-NOTICES.md; do
  docker exec "$name" test -s "/usr/share/licenses/ipmaze/$f" || fail "$f is not in the image"
done

echo "5. It starts again on the same volume"
docker restart "$name" >/dev/null
wait_healthy
echo "The image starts and works."

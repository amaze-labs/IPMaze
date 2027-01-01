#!/usr/bin/env bash
# What a change touches, from .github/what-to-check.json:
#   .github/scripts/what-changed.sh <base>
# Compares HEAD with <base> (empty = everything changed) and prints, one
# `name=value` a line as $GITHUB_OUTPUT takes them:
#   images        every image, as a job matrix
#   rebuild       the keys of the images whose content changed
#   build_matrix  those images, once per architecture, as a job matrix
#   publish_matrix  those images, once each, as a job matrix
#   verify        the keys of the verify-*.yml to run
# One list for the checks (checks.yml) and the release (release.yml).
set -euo pipefail

base=${1-}
root=$(git rev-parse --show-toplevel)
config="$root/.github/what-to-check.json"

# The keys of one section whose paths differ from <base>, as a JSON list.
changed() {
  local key paths keys=()
  while IFS=$'\t' read -r key paths; do
    # shellcheck disable=SC2086 # paths is a space-separated list
    if [ -z "$base" ] || ! git -C "$root" diff --quiet "$base" HEAD -- $paths; then
      keys+=("$key")
    fi
  done < <(jq -r --arg s "$1" '.[$s][] | [.key, (.paths | join(" "))] | @tsv' "$config")
  jq -cn '$ARGS.positional' --args "${keys[@]}"
}

# A wrong base would read as "everything changed" one path at a time.
[ -z "$base" ] || git -C "$root" rev-parse -q --verify "$base^{commit}" > /dev/null \
  || { echo "what-changed.sh: no such commit: $base" >&2; exit 1; }

rebuild=$(changed images)
verify=$(changed verify)
echo "images=$(jq -c '{include: [.images[] | del(.paths)]}' "$config")"
echo "rebuild=$rebuild"
# One build job per rebuilt image and architecture, each on a runner of that
# architecture: nothing is emulated.
echo "build_matrix=$(jq -c --argjson keys "$rebuild" '
  {include: [
    .images[] | select(.key as $k | $keys | index($k)) | del(.paths)
    | . + ({arch: "amd64", runner: "ubuntu-latest", platform: "linux/amd64"},
           {arch: "arm64", runner: "ubuntu-24.04-arm", platform: "linux/arm64"})
  ]}' "$config")"
echo "publish_matrix=$(jq -c --argjson keys "$rebuild" '
  {include: [.images[] | select(.key as $k | $keys | index($k)) | del(.paths)]}' "$config")"
echo "verify=$verify"

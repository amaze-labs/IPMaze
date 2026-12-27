#!/usr/bin/env bash
# Succeeds when HEAD contains the newest release: a release that failed and is
# run again after a newer one would publish its older code and move `latest`
# back to it (#679). Takes nothing; needs the whole history, with the tags.
set -euo pipefail

if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "::error::not-behind.sh needs the whole history (fetch-depth: 0)"
  exit 1
fi
newest=$(git tag --list '[0-9]*.[0-9]*.[0-9]*' --sort=v:refname | tail -n 1)
if [ -n "$newest" ] && ! git merge-base --is-ancestor "$newest" HEAD; then
  echo "::error::not releasing: ${newest} is already out and $(git rev-parse --short HEAD) does not contain it. Start a new release from main."
  exit 1
fi
echo "HEAD contains the newest release (${newest:-none yet})."

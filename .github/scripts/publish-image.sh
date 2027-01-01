#!/usr/bin/env bash
# Tag one image as $VERSION and `latest`. Used by release.yml, by its
# rehearsal on a pull request (rehearse-release.yml) and by a pull request's
# preview image (checks.yml). Environment:
#   IMAGE     full name, without a tag
#   VERSION   the version being released
#   REBUILT   true: a manifest list over the per-architecture digests in
#             $RUNNER_TEMP/digests; anything else: the new tags are added to
#             $PREV's manifest (metadata only, no layers travel, older tags
#             stay put)
#   PREV      the previous version
#   LATEST    false: leave `latest` where it is (a preview is no release)
set -euo pipefail

if [ "$REBUILT" = "true" ]; then
  shopt -s nullglob
  digests=("$RUNNER_TEMP"/digests/*)
  if [ ${#digests[@]} -eq 0 ]; then
    echo "::error::no digest files were found — the build jobs did not upload any"
    exit 1
  fi
  sources=()
  for d in "${digests[@]}"; do sources+=("${IMAGE}@sha256:$(basename "$d")"); done
else
  sources=("${IMAGE}:${PREV}")
fi

tags=(--tag "${IMAGE}:${VERSION}")
if [ "${LATEST:-true}" = "true" ]; then tags+=(--tag "${IMAGE}:latest"); fi

# GHCR sometimes 404s a manifest it accepted seconds earlier: the digests are
# in the registry but briefly not readable through /v2/.../manifests, and
# `imagetools create` fails on an otherwise perfect build. The new tag can be
# as late (#763), so an attempt is good once it can be read too. Retry instead
# of making the operator re-run the whole workflow: writing it again changes
# nothing.
for attempt in 1 2 3 4 5; do
  # The manifest list carries `source` too (#282) — GHCR reads it there for a
  # multi-arch image; a retagged unchanged image gets it the same way.
  if docker buildx imagetools create \
       --annotation "index:org.opencontainers.image.source=${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}" \
       --annotation "index:org.opencontainers.image.licenses=AGPL-3.0-or-later" \
       "${tags[@]}" "${sources[@]}" \
     && docker buildx imagetools inspect "${IMAGE}:${VERSION}"; then
    echo "Published ${IMAGE}:${VERSION} on attempt ${attempt}."
    exit 0
  fi
  if [ "$attempt" -lt 5 ]; then
    wait=$((attempt * 10))
    echo "::warning::could not publish or read back ${IMAGE}:${VERSION} (attempt ${attempt}/5) — GHCR may not have propagated it yet; retrying in ${wait}s"
    sleep "$wait"
  fi
done
echo "::error::could not publish and read back ${IMAGE}:${VERSION} after 5 attempts"
exit 1

#!/usr/bin/env bash
# Succeeds when the checks of a commit of `main` have passed (checks.yml, on
# its push): the release runs none of its own (#679), so a commit whose checks
# failed, were cancelled, are still running or never ran is refused.
#   .github/scripts/checks-passed.sh <commit>
# Needs GITHUB_REPOSITORY, and GH_TOKEN with `actions: read`.
set -euo pipefail

sha=$1
# The latest run, whatever the order they come in. Running again a failed one
# keeps its place and changes its result.
run=$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/checks.yml/runs?head_sha=${sha}&branch=main&event=push" \
  | jq -r '.workflow_runs | max_by(.run_number) // empty | "\(.status) \(.conclusion) \(.html_url)"')
if [ -z "$run" ]; then
  echo "::error::not releasing: the checks never ran on ${sha}"
  exit 1
fi
read -r status conclusion url <<<"$run"
if [ "$status" != "completed" ]; then
  echo "::error::not releasing: the checks of ${sha} have not finished yet (${status}), see ${url}"
  exit 1
fi
if [ "$conclusion" != "success" ]; then
  echo "::error::not releasing: the checks of ${sha} did not pass (${conclusion}), see ${url}"
  exit 1
fi
echo "The checks of ${sha} have passed: ${url}"

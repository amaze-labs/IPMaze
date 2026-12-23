#!/usr/bin/env bash
# The issue body for a failed run of fuzz-api.yml: ./fuzz-report.sh <dir>
# <dir> holds one Schemathesis output per failed database, fuzz-<database>.txt.
# Needs RUN_URL and GITHUB_SHA.
set -euo pipefail

dir=${1:?usage: fuzz-report.sh <dir>}
# An issue holds 65,536 characters; the run has the rest.
limit=25000

echo "The nightly run of \`fuzz-api.yml\` failed on ${GITHUB_SHA}: ${RUN_URL}"
shopt -s nullglob
for f in "$dir"/fuzz-*.txt; do
  database=$(basename "$f" .txt)
  seed=$(sed -n 's/^Seed: \([0-9]*\).*/\1/p' "$f" | tail -n 1)
  echo
  echo "### ${database#fuzz-}${seed:+, seed $seed}"
  echo
  # From the FAILURES banner to the next one.
  found=$(awk '/^=+ [A-Z]+ =+$/ { on = ($2 == "FAILURES" || $2 == "ERRORS") } on' "$f")
  if [ -z "$found" ]; then
    echo "No finding in the output: the run itself broke. Its last lines:"
    echo
    found=$(tail -n 40 "$f")
  fi
  # Tildes, and many: a random string may well contain a code fence.
  echo '~~~~~~~~~~~~text'
  printf '%s\n' "${found:0:limit}"
  [ "${#found}" -le "$limit" ] || echo "[cut: the rest is in the run]"
  echo '~~~~~~~~~~~~'
done
echo
echo "The fix comes with a test in \`backend/tests/\` that sends the failing request: fuzzing may not try it again. A seed repeats a run only roughly, the request above is what reproduces it."

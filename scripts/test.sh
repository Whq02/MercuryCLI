#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
jobs=4
[ "${1:-}" = "-j" ] && { jobs=${2:?-j wants a number}; shift 2; }
suites=("$@")
if [ "${#suites[@]}" = 0 ]; then
  for runner in scripts/*/run-all.sh; do suites+=("$(basename "$(dirname "$runner")")"); done
fi
logs=$(mktemp -d "${TMPDIR:-/tmp}/mercury-test.XXXXXX")
run_one() {
  local suite="$1" t0=$SECONDS rc=0
  bash "scripts/$suite/run-all.sh" >"$logs/$suite.log" 2>&1 || rc=$?
  printf '%s\t%s\t%ss\n' "$suite" "$rc" "$((SECONDS - t0))" >>"$logs/results.tsv"
  [ "$rc" = 0 ] && echo "ok    $suite ($((SECONDS - t0))s)" || echo "FAIL  $suite rc=$rc ($((SECONDS - t0))s) — $logs/$suite.log"
}
for suite in "${suites[@]}"; do
  [ -f "scripts/$suite/run-all.sh" ] || { echo "no such suite: $suite" >&2; exit 2; }
  while [ "$(jobs -rp | wc -l)" -ge "$jobs" ]; do wait -n 2>/dev/null || sleep 0.2; done
  run_one "$suite" &
done
wait
failed=$(awk -F'\t' '$2 != 0' "$logs/results.tsv" | wc -l | tr -d ' ')
echo "${#suites[@]} suites · $failed failed · logs in $logs"
[ "$failed" = 0 ]

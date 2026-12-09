#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
jobs=4
tier=fast
while [ $# -gt 0 ]; do
  case "$1" in
    (-j) jobs=${2:?-j wants a number}; shift 2 ;;
    (--slow) tier=slow; shift ;;
    (--limit) export MERCURY_SUITE_SECONDS=${2:?--limit wants seconds}; shift 2 ;;
    (--shard) export MERCURY_SUITE_SHARD=${2:?--shard wants K/N}; shift 2 ;;
    (-*) echo 'usage: bash scripts/test.sh [-j N] [--slow] [--limit seconds] [--shard K/N] [suite ...]' >&2; exit 2 ;;
    (*) break ;;
  esac
done
export MERCURY_SUITE_TIER=$tier
in_tier() {
  local f slow=0 fast=0
  for f in "scripts/$1"/prove-*; do
    [ -e "$f" ] || continue
    case "${f##*/}" in (prove-slow-*) slow=1 ;; (*) fast=1 ;; esac
  done
  if [ "$tier" = slow ]; then [ "$slow" = 1 ]; else [ "$fast" = 1 ]; fi
}
suites=("$@")
if [ "${#suites[@]}" = 0 ]; then
  for runner in scripts/*/run-all.sh; do
    suite=$(basename "$(dirname "$runner")")
    in_tier "$suite" && suites+=("$suite")
  done
fi
logs=$(mktemp -d "${TMPDIR:-/tmp}/mercury-test.XXXXXX")
: >"$logs/results.tsv"
run_one() {
  local suite="$1" t0=$SECONDS rc=0
  bash "scripts/$suite/run-all.sh" >"$logs/$suite.log" 2>&1 || rc=$?
  printf '%s\t%s\t%ss\n' "$suite" "$rc" "$((SECONDS - t0))" >>"$logs/results.tsv"
  [ "$rc" = 0 ] && echo "ok    $suite ($((SECONDS - t0))s)" || echo "FAIL  $suite rc=$rc ($((SECONDS - t0))s) — $logs/$suite.log"
}
for suite in ${suites[@]+"${suites[@]}"}; do
  [ -f "scripts/$suite/run-all.sh" ] || { echo "no such suite: $suite" >&2; exit 2; }
  while [ "$(jobs -rp | wc -l)" -ge "$jobs" ]; do wait -n 2>/dev/null || sleep 0.2; done
  run_one "$suite" &
done
wait
failed=$(awk -F'\t' '$2 != 0' "$logs/results.tsv" | wc -l | tr -d ' ')
for suite in $(awk -F'\t' '$2 != 0 { print $1 }' "$logs/results.tsv"); do
  echo "── $suite: the tests that failed, with the lines before each"
  grep -B 8 -E '^── scripts/.* rc=[1-9]' "$logs/$suite.log" || tail -n 20 "$logs/$suite.log"
done
echo "$tier tier · ${#suites[@]} suites · $failed failed · $((SECONDS / 60)) min $((SECONDS % 60)) s · logs in $logs"
[ "$failed" = 0 ]

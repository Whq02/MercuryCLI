#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
jobs=""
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
if [ -z "$jobs" ]; then
  host_cpus=4
  if command -v nproc >/dev/null 2>&1; then
    host_cpus=$(nproc 2>/dev/null || echo 4)
  elif command -v sysctl >/dev/null 2>&1; then
    host_cpus=$(sysctl -n hw.ncpu 2>/dev/null || echo 4)
  fi
  eff_cpus=$host_cpus
  if [ -r /sys/fs/cgroup/cpu.max ]; then
    read -r _q _p < /sys/fs/cgroup/cpu.max || true
    if [ "${_q:-max}" != "max" ] && [ "${_p:-0}" -gt 0 ] 2>/dev/null; then
      _cg=$(( (_q + _p - 1) / _p ))
      [ "$_cg" -ge 1 ] && [ "$_cg" -lt "$eff_cpus" ] && eff_cpus=$_cg
    fi
  elif [ -r /sys/fs/cgroup/cpu/cpu.cfs_quota_us ] && [ -r /sys/fs/cgroup/cpu/cpu.cfs_period_us ]; then
    _q=$(cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us 2>/dev/null || echo -1)
    _p=$(cat /sys/fs/cgroup/cpu/cpu.cfs_period_us 2>/dev/null || echo 0)
    if [ "$_q" -gt 0 ] 2>/dev/null && [ "$_p" -gt 0 ] 2>/dev/null; then
      _cg=$(( (_q + _p - 1) / _p ))
      [ "$_cg" -ge 1 ] && [ "$_cg" -lt "$eff_cpus" ] && eff_cpus=$_cg
    fi
  fi
  mem_bytes=0
  if [ -r /proc/meminfo ]; then
    _kb=$(awk '/^MemTotal:/ { print $2; exit }' /proc/meminfo 2>/dev/null || echo 0)
    [ "${_kb:-0}" -gt 0 ] 2>/dev/null && mem_bytes=$(( _kb * 1024 ))
  elif command -v sysctl >/dev/null 2>&1; then
    mem_bytes=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
  fi
  if [ -r /sys/fs/cgroup/memory.max ]; then
    _cgm=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo max)
    if [ "$_cgm" != "max" ] && [ "$_cgm" -gt 0 ] 2>/dev/null && { [ "$mem_bytes" -eq 0 ] || [ "$_cgm" -lt "$mem_bytes" ]; }; then
      mem_bytes=$_cgm
    fi
  elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then
    _cgm=$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || echo 0)
    if [ "$_cgm" -gt 0 ] 2>/dev/null && [ "$_cgm" -lt 1125899906842624 ] && { [ "$mem_bytes" -eq 0 ] || [ "$_cgm" -lt "$mem_bytes" ]; }; then
      mem_bytes=$_cgm
    fi
  fi
  jobs=4
  [ "$eff_cpus" -lt "$jobs" ] && jobs=$eff_cpus
  if [ "$mem_bytes" -gt 0 ]; then
    mem_gib=$(( mem_bytes / 1073741824 ))
    if [ "$tier" = slow ]; then
      mem_jobs=$(( mem_gib / 4 ))
    else
      mem_jobs=$(( mem_gib / 2 ))
    fi
    [ "$mem_jobs" -lt 1 ] && mem_jobs=1
    [ "$mem_jobs" -lt "$jobs" ] && jobs=$mem_jobs
  fi
  [ "$jobs" -lt 1 ] && jobs=1
fi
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
export MERCURY_SUITE_SKIPS="$logs/skipped.tsv"
: >"$MERCURY_SUITE_SKIPS"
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
  grep -B 8 -E '^[[:space:]]*\[FAIL\]|^── scripts/.* rc=[1-9]' "$logs/$suite.log" || tail -n 20 "$logs/$suite.log"
done
skipped=$(grep -c '^whole' "$MERCURY_SUITE_SKIPS")
partly=$(grep -c '^part' "$MERCURY_SUITE_SKIPS")
echo "$tier tier · ${#suites[@]} suites · $failed failed · $skipped proofs skipped, $partly more left a part out · $((SECONDS / 60)) min $((SECONDS % 60)) s · logs in $logs"
[ "$failed" = 0 ]

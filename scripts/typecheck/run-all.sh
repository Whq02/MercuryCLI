#!/usr/bin/env bash
# gate-class: cpu
# gate-env: MERCURY_TYPECHECK_CFG MERCURY_TYPECHECK_BASELINE MERCURY_TYPECHECK_HARDZERO
# gate-watch: tsconfig.json
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
cd "$(dirname "$0")/../.." || exit 1

TSC="node_modules/@typescript/native/bin/tsc"
CFG="${MERCURY_TYPECHECK_CFG:-tsconfig.json}"
BASE="${MERCURY_TYPECHECK_BASELINE:-scripts/typecheck/baseline.txt}"
HARDZERO="${MERCURY_TYPECHECK_HARDZERO:-scripts/typecheck/hard-zero.txt}"

[ -f "$TSC" ]  || { echo "❌ typecheck — TypeScript 7 ($TSC) is missing; run \`bun install\` to install it"; exit 1; }
if [ "${1:-}" = "--version" ]; then
  exec node "$TSC" --version
fi
[ -f "$CFG" ]  || { echo "❌ typecheck — $CFG missing"; exit 1; }
[ -f "$BASE" ] || { echo "❌ typecheck — $BASE missing (regen: scripts/typecheck/regen-baseline.sh)"; exit 1; }

raw=$(mktemp) || { printf 'typecheck: cannot create temporary diagnostic file\n' >&2; exit 1; }
cur=$(mktemp) || { rm -f "$raw"; printf 'typecheck: cannot create temporary fingerprint file\n' >&2; exit 1; }
trap 'rm -f "$raw" "$cur"; suite_home_cleanup' EXIT

ts_ver=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' node_modules/@typescript/native/package.json | head -n 1)
node "$TSC" --noEmit -p "$CFG" > "$raw" 2>&1
rc=$?
MAXOK=2
if [ "$rc" -gt "$MAXOK" ]; then
  echo "❌ typecheck — tsc aborted mid-run (exit $rc): output is untrustworthy, not clean"
  tail -20 "$raw" | sed 's/^/    /'
  exit 1
fi

if [ -s "$BASE" ]; then
  total_base=$(awk -F'\t' '{s+=$1} END{print s+0}' "$BASE" 2>/dev/null || echo 0)
else
  total_base=0
fi

if [ ! -s "$raw" ]; then
  echo "✅ typecheck (TypeScript ${ts_ver}) — no new type/contract breaks (backlog: 0 known / baseline ${total_base})"
  [ 0 -lt "$total_base" ] && echo "   ↓ backlog shrank by ${total_base} — run scripts/typecheck/regen-baseline.sh to lock it in"
  exit 0
fi

if ! grep -qE 'error TS[0-9]+:' "$raw" && grep -qE 'error TS(5[0-9]{3}|6[0-9]{3})' "$raw"; then
  echo "❌ typecheck — tsc aborted on a config error (not a clean tree):"; sed 's/^/    /' "$raw"; exit 1
fi

norm() { grep -E 'error TS[0-9]+:' "$1" | sed -E -f scripts/typecheck/fingerprint.sed; }
norm "$raw" | sort | uniq -c | sed -E 's/^ *([0-9]+) /\1\t/' > "$cur"

total_cur=$(norm "$raw" | wc -l | tr -d ' ')

regress=$(awk -F'\t' -v basef="$BASE" '
  FILENAME==basef { base[$2]=$1; next }
  { if ($1+0 > base[$2]+0) printf "    +%d (baseline %d)  %s\n", $1, base[$2]+0, $2 }
' "$BASE" "$cur")

hzviol=""
if [ -s "$HARDZERO" ]; then
  hzviol=$(awk -v hzf="$HARDZERO" '
    FILENAME==hzf {
      gsub(/\r$/, "")
      if ($0 != "" && substr($0, 1, 1) != "#") hz[$0] = 1
      next
    }
    {
      idx = index($0, "(")
      if (idx > 1 && (substr($0, 1, idx - 1) in hz)) print
    }
  ' "$HARDZERO" "$raw")
fi

if [ -z "$regress" ] && [ -z "$hzviol" ]; then
  echo "✅ typecheck (TypeScript ${ts_ver}) — no new type/contract breaks (backlog: ${total_cur} known / baseline ${total_base})"
  [ "$total_cur" -lt "$total_base" ] && echo "   ↓ backlog shrank by $((total_base - total_cur)) — run scripts/typecheck/regen-baseline.sh to lock it in"
  exit 0
fi

echo "❌ typecheck (TypeScript ${ts_ver}) — NEW type/contract break(s):"
if [ -n "$regress" ]; then
  echo "  ── new vs baseline ──"
  printf '%s\n' "$regress"
  echo "  ── diagnostics ──"
  grep -E 'error TS[0-9]+:' "$raw" | sed 's/^/    /'
fi
[ -n "$hzviol" ]  && { echo "  ── HARD-ZERO path regressed (must stay clean) ──"; printf '%s\n' "$hzviol" | sed '/^$/d;s/^/    /'; }
exit 1

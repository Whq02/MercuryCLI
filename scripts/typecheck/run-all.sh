#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
cd "$(dirname "$0")/../.." || exit 1

TSC="node_modules/@typescript/native/bin/tsc"
CFG="${MERCURY_TYPECHECK_CFG:-tsconfig.json}"

[ -f "$TSC" ]  || { echo "❌ typecheck — TypeScript 7 ($TSC) is missing; run \`bun install\` to install it"; exit 1; }
if [ "${1:-}" = "--version" ]; then
  exec node "$TSC" --version
fi
[ -f "$CFG" ]  || { echo "❌ typecheck — $CFG missing"; exit 1; }
bun scripts/lint/comments.ts || exit 1

raw=$(mktemp) || { printf 'typecheck: cannot create temporary diagnostic file\n' >&2; exit 1; }
trap 'rm -f "$raw"; suite_home_cleanup' EXIT

ts_ver=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' node_modules/@typescript/native/package.json | head -n 1)
check() {
  local part=$1 rc
  shift
  node "$TSC" "$@" > "$raw" 2>&1
  rc=$?
  if [ "$rc" -gt 2 ]; then
    echo "❌ typecheck — tsc aborted mid-run on $part (exit $rc): output is untrustworthy, not clean"
    tail -20 "$raw" | sed 's/^/    /'
    exit 1
  fi
  if grep -qE 'error TS[0-9]+:' "$raw"; then
    echo "❌ typecheck (TypeScript ${ts_ver}) — $(grep -cE 'error TS[0-9]+:' "$raw") type error(s) in $part:"
    grep -E 'error TS[0-9]+:' "$raw" | sed 's/^/    /'
    exit 1
  fi
}
check src --noEmit -p "$CFG"
check scripts -b scripts/typecheck/scripts.tsconfig.json

echo "✅ typecheck (TypeScript ${ts_ver}) — no type errors in src or scripts"

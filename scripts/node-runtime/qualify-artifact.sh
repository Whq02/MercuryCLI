#!/usr/bin/env bash
set -uo pipefail
dist="${1:-dist/mercury.mjs}"
fail() { echo "  [FAIL] $1" >&2; exit 1; }
ok() { echo "  [PASS] $1"; }

command -v node >/dev/null 2>&1 || fail "no node on PATH"
nodev="$(node --version 2>/dev/null || echo none)"
echo "  · qualifying with node $nodev"
[ -f "$dist" ] || fail "artifact missing: $dist"

run_leg() {
  out=$(node "$dist" "$@" </dev/null 2>&1)
  rc=$?
}

run_leg --version
[ "$rc" -eq 0 ] || fail "--version exited $rc on a supported runtime: $out"
printf '%s' "$out" | grep -q "Mercury" || fail "--version output missing the identity banner: $out"
ok "--version → $out"
run_leg --help
[ "$rc" -eq 0 ] || fail "--help exited $rc on a supported runtime"
ok "--help exits 0"
echo "✅ artifact qualification under node $nodev"

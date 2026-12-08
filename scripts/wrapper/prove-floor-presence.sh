#!/usr/bin/env bash
set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../.."
dist="$root/dist/mercury.mjs"
cli=("$dist" "$root"/dist/chunk-*.mjs)
fail=0

if [ ! -f "$dist" ]; then
  echo "  ✗ dist/mercury.mjs not found — run: ~/.bun/bin/bun run build.ts"
  exit 1
fi

eq() {
  local n; n=$(grep -ch -- "$2" "${cli[@]}" 2>/dev/null | awk '{ s += $1 } END { print s + 0 }')
  if [ "$n" = "$3" ]; then echo "  ✓ dist x$3: $1"; else echo "  ✗ dist x$n (want $3): $1"; fail=1; fi
}

echo "############################################################"
echo "# Mercury constitution presence — dist + assembly-seam invariants (#5)"
echo "############################################################"

eq "no blocker lines remain (the runner reads the run, never two fixed lines)" "RESUME WHEN: <the answer or authorisation that permits progress>" 0
eq "no blocker marker remains"    "BLOCKED ON OPERATOR:" 0
eq "no old identity line remains" "You are Mercury, an expert software engineer working in the operator's terminal" 0

echo "############################################################"
if [ "$fail" = 0 ]; then echo "# ✅ CONSTITUTION PRESENCE OK"; else echo "# ❌ CONSTITUTION PRESENCE FAILED"; fi
echo "############################################################"
exit "$fail"

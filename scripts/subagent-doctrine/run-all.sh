#!/usr/bin/env bash
# gate-class: pure
# gate-watch: src/**
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/subagent-doctrine"
root="$(pwd)"
dist="$root/dist/mercury.mjs"
cli=("$dist" "$root"/dist/chunk-*.mjs)
fail=0
echo "############################################################"
echo "# Subagent/agent doctrine — proof harness"
echo "############################################################"

drive_members subagent-doctrine 'scripts/subagent-doctrine/$name' "$here/members.txt" || fail=1

echo ""
echo "── dist-grep: the doctrine ships in the built product (string literals) ──"
if [ ! -f "$dist" ]; then
  echo "  [WARN] $dist not built — run 'bun run build.ts' first; skipping dist-greps"
else
  grep_ship() {
    local n; n=$(grep -Fch -- "$2" "${cli[@]}" 2>/dev/null | awk '{ s += $1 } END { print s + 0 }')
    if [ "${n:-0}" -ge 1 ]; then echo "  [PASS] $1 (x$n)"; else echo "  [FAIL] $1 — not found in dist"; fail=1; fi
  }
  grep_ship "NORMAL subagent doctrine ships"            "one of Mercury's agents, "
  grep_ship "the clause after the seat ships"           ", spawned for one assignment, whose caller reads only the output you return"
  grep_ship "the one seat word ships"                   "a crewmate"
fi

echo "############################################################"
if [ "$fail" = "0" ]; then echo "# ✅ ALL SUBAGENT-DOCTRINE PROOFS PASS"; else echo "# ❌ SOME PROOFS FAILED"; fi
echo "############################################################"
exit "$fail"

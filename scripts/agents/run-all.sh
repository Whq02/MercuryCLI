#!/usr/bin/env bash
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1

fail=0

echo "############################################################"
echo "# agents: the built-in roster, crewmate models and isolation"
echo "############################################################"
drive_members agents 'scripts/agents/$name' - || fail=1

echo "############################################################"
if [ "$fail" = 0 ]; then echo "# ✅ AGENTS SUITE OK"; else echo "# ❌ AGENTS SUITE FAILED"; fi
echo "############################################################"
exit "$fail"

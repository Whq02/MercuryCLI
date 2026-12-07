#!/usr/bin/env bash
# gate-class: pure
# gate-watch: src/integrations/antigravity/** src/crew/crewmates/adapters/antigravity.ts src/crew/crewmates/adapters/acpProfile.ts
# gate-watch: src/commands/crew/index.ts src/boot/main/defaultAction.ts
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/antigravity"
fail=0
drive_members antigravity 'scripts/antigravity/$name' "$here/members.txt" || fail=1
if [ "$fail" = "0" ]; then echo "✅ ANTIGRAVITY SUITE GREEN"; else echo "❌ ANTIGRAVITY SUITE RED"; fi
exit "$fail"

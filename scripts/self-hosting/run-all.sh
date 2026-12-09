#!/usr/bin/env bash
# gate-class: pure
# gate-watch: src/engine/system-prompt/**
# gate-watch: src/platform/config/trust.ts src/screen/cockpit/repoSurfaceMap.ts
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/self-hosting"
fail=0
drive_members self-hosting 'scripts/self-hosting/$name' - '' run || fail=1
exit "$fail"

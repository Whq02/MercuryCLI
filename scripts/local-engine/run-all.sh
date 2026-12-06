#!/usr/bin/env bash
# gate-class: cpu
# gate-watch: src/boot/entrypoints/localEngine.ts src/commands/model/engine/**
# gate-watch: src/daemon/control/ownerWatch.ts
# gate-watch: src/models/local-engine/** src/models/local-server/localWindowFit.ts src/models/roads/local/localDiscovery.ts
# gate-watch: src/platform/archive/*
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78
cd "$(dirname "$0")/../.." || exit 1
here="scripts/local-engine"
fail=0
export MERCURY_CREDENTIAL_STORE="${MERCURY_CREDENTIAL_STORE:-file}"
drive_members local-engine 'scripts/local-engine/$name' "$here/members.txt" || fail=1
echo
if [ "$fail" -eq 0 ]; then echo "LOCAL ENGINE SUITE GREEN"; else echo "LOCAL ENGINE SUITE RED"; fi
exit "$fail"

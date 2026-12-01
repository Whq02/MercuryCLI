#!/usr/bin/env bash
# gate-class: cpu
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
fail=0
drive_members crew-contracts 'scripts/crew-contracts/$name' "scripts/crew-contracts/members.txt" || fail=1
exit "$fail"

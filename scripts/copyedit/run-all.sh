#!/usr/bin/env bash
# gate-class: cpu
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/copyedit"
fail=0
drive_members copyedit 'scripts/copyedit/$name' "$here/members.txt" || fail=1
echo
if [ "$fail" -eq 0 ]; then echo "COPYEDIT SUITE GREEN"; else echo "COPYEDIT SUITE RED"; fi
exit "$fail"

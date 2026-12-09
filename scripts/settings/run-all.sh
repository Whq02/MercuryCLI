#!/usr/bin/env bash
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/settings"
fail=0
echo "############################################################"
echo "# settings — configuration pipeline proof harness"
echo "############################################################"
export TZ=UTC LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
drive_members settings 'scripts/settings/$name' - || fail=1
exit $fail

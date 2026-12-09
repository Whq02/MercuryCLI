#!/usr/bin/env bash
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/language-sidecars"
fail=0
echo "############################################################"
echo "# language-sidecars — native IDE payload suite"
echo "############################################################"
drive_members language-sidecars 'scripts/language-sidecars/$name' - || fail=1
exit "$fail"

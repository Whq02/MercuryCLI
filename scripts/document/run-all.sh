#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78
trap suite_home_cleanup EXIT
cd "$(dirname "$0")/../.." || exit 1
here="scripts/document"
fail=0
drive_members document 'scripts/document/$name' - || fail=1
exit "$fail"

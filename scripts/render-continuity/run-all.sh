#!/usr/bin/env bash
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/render-continuity"
failed=0
drive_members render-continuity 'scripts/render-continuity/$name' - || failed=1

exit "$failed"

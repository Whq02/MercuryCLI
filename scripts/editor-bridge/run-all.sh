#!/usr/bin/env bash
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/editor-bridge"

red=0
drive_members editor-bridge 'scripts/editor-bridge/$name' - '' run || red=1

exit "$red"

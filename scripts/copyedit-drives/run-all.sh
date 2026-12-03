#!/usr/bin/env bash
# gate-class: pty
# gate-watch: src/screen/copyedit/** src/commands/copyedit/**
# gate-watch: src/tools/copyedit/**
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/copyedit-drives"
dist="${MERCURY_DIST:-dist/mercury.mjs}"
if [ ! -f "$dist" ]; then
  printf 'copyedit-drives: bundle absent at %s; run bun run build.ts before the suite\n' "$dist"
  exit 1
fi

failed=0
drive_members copyedit-drives 'scripts/copyedit/$name' "$here/members.txt" || failed=1

exit "$failed"

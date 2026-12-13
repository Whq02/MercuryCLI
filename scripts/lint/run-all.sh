#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78
cd "$(dirname "$0")/../.." || exit 1

OXLINT="node_modules/.bin/oxlint"
[ -x "$OXLINT" ] || { echo "❌ lint — $OXLINT missing (run: bun install)"; exit 1; }

fail=0
bun scripts/lint/comments.ts || fail=1
bun scripts/lint/oxlint.ts || fail=1
drive_members lint 'scripts/lint/$name' - || fail=1
exit "$fail"

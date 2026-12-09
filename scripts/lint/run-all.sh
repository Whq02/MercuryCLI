#!/usr/bin/env bash
# gate-class: cpu
# gate-watch: src/**
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78
cd "$(dirname "$0")/../.." || exit 1

OXLINT="node_modules/.bin/oxlint"
[ -x "$OXLINT" ] || { echo "❌ lint — $OXLINT missing (run: bun install)"; exit 1; }

fail=0
if [ -z "${MERCURY_SUITE_MEMBER:-}" ]; then
  "$OXLINT" -c scripts/lint/oxlint.json --disable-nested-config --ignore-pattern 'src/integrations/extensions/bundled/**' src || fail=1
  "$OXLINT" -c scripts/lint/oxlint-tests.json --disable-nested-config scripts || fail=1
fi
drive_members lint 'scripts/lint/$name' - || fail=1
exit "$fail"

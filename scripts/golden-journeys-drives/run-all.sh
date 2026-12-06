#!/usr/bin/env bash
# gate-class: pty
# gate-watch: scripts/golden-journeys/**
# gate-watch: src/commands/diff/** src/commands/run/** src/commands/runs/** src/engine/run/** src/screen/chat/Chat.tsx src/screen/prompts-panel/** src/screen/workbench/** src/sessions/mission/**
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/golden-journeys-drives"
if [ ! -f dist/mercury.mjs ]; then
  printf '%s\n' 'golden-journeys-drives: dist/mercury.mjs absent; build before running terminal drives'
  exit 1
fi

fail=0
rm -f "${TMPDIR:-/tmp}"/momentum-report-*.json
drive_members golden-journeys-drives 'scripts/golden-journeys/$name' "$here/members.txt" || fail=1
only="${MERCURY_SUITE_MEMBER:-}"
while read -r name _; do
  name="${name%$'\r'}"
  case "$name" in (journey-j[0-9]*.ts) ;; (*) continue ;; esac
  [ -n "$only" ] && [ "$name" != "$only" ] && continue
  j="J${name#journey-j}"
  j="${j%.ts}"
  r="${TMPDIR:-/tmp}/momentum-report-${j}.json"
  if [ ! -s "$r" ]; then
    echo "❌ ${j}: no report written this run (${r})"
    fail=1
  fi
done < "$here/members.txt"
exit $fail

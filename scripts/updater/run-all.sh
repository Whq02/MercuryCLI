#!/usr/bin/env bash
# gate-class: cpu
# gate-watch: scripts/release/**
# gate-watch: src/commands/feedback/BugReport.tsx
# gate-watch: CONTRIBUTING.md
# gate-watch: scripts/lib/captureDriver.ts
# gate-watch: src/daemon/process-sweep/processSweep.ts src/daemon/process-sweep/processSweepPosix.ts src/daemon/process-sweep/processSweepRun.ts src/daemon/process-sweep/processSweepWindows.ts
# gate-watch: src/daemon/runner-link/headlessRun.ts src/integrations/acp/childSession.ts src/models/hosting/jobs.ts src/screen/renderer/termio/*
# gate-watch: docs/README.md docs/NIX.md nix/** src/tools/engines/project-services/serviceManager.ts
set -uo pipefail
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78
cd "$(dirname "$0")/../.." || exit 1
fail=0

echo "── RELEASE CHANNEL — updater/installer proofs ──"
drive_members updater 'scripts/updater/$name' - || fail=1

if [[ "$fail" == "0" ]]; then
  echo ""
  echo "✅ updater suite pass"
  exit 0
fi
echo ""
echo "❌ updater suite FAILED"
exit 1

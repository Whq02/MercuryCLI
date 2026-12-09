#!/usr/bin/env bash
# gate-class: cpu
# gate-watch: src/**
# gate-watch: scripts/lib/*
# gate-env: MERCURY_CLOUD_PROOF_MACHINE MERCURY_CLOUD_PROOF_KEY
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
. "$(dirname "$0")/../lib/drive-members.sh" || exit 78

cd "$(dirname "$0")/../.." || exit 1
here="scripts/host"

failed=0
drive_members host 'scripts/host/$name' - || failed=1

exit "$failed"

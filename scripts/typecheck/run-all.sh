#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.." || exit 1

TSC="node_modules/@typescript/native/bin/tsc"
if [ "${1:-}" = "--version" ]; then
  exec node "$TSC" --version
fi
node "$TSC" --noEmit -p tsconfig.json
exec node "$TSC" -b scripts/typecheck/scripts.tsconfig.json

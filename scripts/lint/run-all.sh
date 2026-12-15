#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.." || exit 1

bun scripts/lint/comments.ts
exec node_modules/.bin/oxlint -c scripts/lint/oxlint.json --disable-nested-config src

#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib/mercury-home.sh"
MERCURY_HOME="$(mercury_resolve_home)"
dst="$MERCURY_HOME/bin/mercury"
[ -x "$MERCURY_HOME/runtime/current/mercury" ] || { echo "deploy-launcher: $MERCURY_HOME/runtime/current carries no native launcher — run scripts/ops/deploy-runtime.sh" >&2; exit 66; }
mkdir -p "$MERCURY_HOME/bin"
ln -sfn ../runtime/current/mercury "$dst.new.$$"
mv -f "$dst.new.$$" "$dst"
echo "deployed → $dst → runtime/current/mercury"
echo "repoint when verified:  ln -sf '$dst' ~/.local/bin/mercury"

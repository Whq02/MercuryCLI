#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
usage: bash scripts/release/release-local.sh --target <release target> [options]

options
  --target <t>             linux-x64 | linux-arm64 | macos-arm64 | macos-x64
                           (the Windows targets build on a Windows machine)
  --root <tree>            the checkout to build (default: the tree this script sits in)
  --out <dir>              copy the archive and its .sig there and refresh <dir>/SHA256SUMS.txt
  --logs <dir>             also write this run's output to <dir>/release-local.log
  --unsigned               ship without the release key, by decision (the name says -unsigned)
  --packager-flag <flag>   handed to package.mjs as given (repeatable)
  --help

environment
  MERCURY_SIGNING_KEY_FILE   the release key's PEM file: package.mjs reads it; nothing here
                             prints, copies or logs it
EOF
}

TARGET=''
ROOT=''
OUT=''
LOGS=''
UNSIGNED=0
PACKAGER_FLAGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --target) TARGET=${2:-}; shift 2 ;;
    --root) ROOT=${2:-}; shift 2 ;;
    --out) OUT=${2:-}; shift 2 ;;
    --logs) LOGS=${2:-}; shift 2 ;;
    --unsigned) UNSIGNED=1; shift ;;
    --packager-flag) PACKAGER_FLAGS+=("$2"); shift 2 ;;
    --help | -h) usage; exit 0 ;;
    *) echo "release-local: unknown argument $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$TARGET" in
  linux-x64) NODE_PACK=linux-x64; RUST_TRIPLE=x86_64-unknown-linux-musl ;;
  linux-arm64) NODE_PACK=linux-arm64; RUST_TRIPLE=aarch64-unknown-linux-musl ;;
  macos-arm64) NODE_PACK=darwin-arm64; RUST_TRIPLE=aarch64-apple-darwin ;;
  macos-x64) NODE_PACK=darwin-x64; RUST_TRIPLE=x86_64-apple-darwin ;;
  '') echo "release-local: --target is required" >&2; usage >&2; exit 2 ;;
  *) echo "release-local: --target wants linux-x64, linux-arm64, macos-arm64 or macos-x64 (got $TARGET)" >&2; exit 2 ;;
esac

[ -n "$ROOT" ] || ROOT=$(cd "$(dirname "$0")/../.." && pwd)
ROOT=$(cd "$ROOT" && pwd) || { echo "release-local: --root $ROOT is not a directory" >&2; exit 2; }
if [ -n "$OUT" ]; then mkdir -p "$OUT" || exit 2; OUT=$(cd "$OUT" && pwd); fi
if [ -n "$LOGS" ]; then mkdir -p "$LOGS" || exit 2; exec > >(tee -a "$LOGS/release-local.log") 2>&1; fi
case "$(uname -s)/$(uname -m)" in
  Darwin/arm64) HOST=macos-arm64 ;;
  Darwin/x86_64) HOST=macos-x64 ;;
  Linux/x86_64) HOST=linux-x64 ;;
  Linux/aarch64 | Linux/arm64) HOST=linux-arm64 ;;
  *) echo "release-local: no release target runs on $(uname -s)/$(uname -m)" >&2; exit 2 ;;
esac
if [ "$UNSIGNED" = 1 ]; then
  [ -z "${MERCURY_SIGNING_KEY_FILE:-}" ] || { echo "release-local: --unsigned given with MERCURY_SIGNING_KEY_FILE set — choose one: sign with the key, or ship unsigned by decision" >&2; exit 2; }
  EXPECT=unsigned
  PACKAGER_FLAGS+=(--unsigned)
else
  [ -n "${MERCURY_SIGNING_KEY_FILE:-}" ] || { echo "release-local: no MERCURY_SIGNING_KEY_FILE and no --unsigned — an unsigned archive is a decision, never an accident: name the release key's PEM file in MERCURY_SIGNING_KEY_FILE, or pass --unsigned deliberately" >&2; exit 2; }
  [ -r "$MERCURY_SIGNING_KEY_FILE" ] || { echo "release-local: MERCURY_SIGNING_KEY_FILE names no readable file" >&2; exit 2; }
  EXPECT=signed
fi
cd "$ROOT"
VERSION=$(node -p "require('$ROOT/package.json').version")
archive_name() {
  node -e '
const { archiveNameFor } = await import(process.argv[1])
const { unsignedArchiveName } = await import(process.argv[2])
const name = archiveNameFor(process.argv[3], process.argv[4])
console.log(process.argv[5] === "1" ? unsignedArchiveName(name) : name)
' --input-type=module "file://$ROOT/dist/verify-artifact.mjs" "file://$ROOT/scripts/release/payloadContract.mjs" "$VERSION" "$TARGET" "$UNSIGNED"
}
collect_step() {
  local archive=$1 f
  [ -n "$OUT" ] || { echo "no --out: the archive stays at $archive"; return 0; }
  cp "$archive" "$OUT/" || return 1
  rm -f "$OUT/$(basename "$archive").sig"
  if [ -f "$archive.sig" ]; then cp "$archive.sig" "$OUT/" || return 1; fi
  (cd "$OUT" && for f in mercury-*.tar.gz mercury-*.zip; do [ -e "$f" ] || continue; if command -v sha256sum > /dev/null 2>&1; then sha256sum "$f"; else shasum -a 256 "$f"; fi; done > SHA256SUMS.txt) || return 1
  echo "collected $(basename "$archive") into $OUT; SHA256SUMS.txt refreshed over $(grep -c . "$OUT/SHA256SUMS.txt") archive(s)"
}

bun install --frozen-lockfile
bun run scripts/vendor/fetch-pdfjs.ts
bun run scripts/vendor/fetch-json-query.ts
bun run scripts/vendor/fetch-pyright.ts
bun run scripts/vendor/fetch-debugpy.ts
bun run scripts/vendor/fetch-js-debug.ts
bun run scripts/vendor/fetch-grammars.ts
bun run scripts/vendor/fetch-node.ts --platform "$NODE_PACK"
bun run scripts/vendor/fetch-python.ts --platform "$NODE_PACK"
bun run scripts/vendor/fetch-platform-packages.ts --target "$TARGET"
bun run scripts/vendor/fetch-brush.ts --platform "$NODE_PACK"
bun run scripts/vendor/build-bash.ts --target "$TARGET"
bun run scripts/vendor/fetch-bash-win.ts --target "$TARGET"
if [ "$HOST" != "$TARGET" ] || [[ "$TARGET" == linux-* ]]; then rustup target add "$RUST_TRIPLE"; fi
bun run scripts/vendor/build-native.ts --pack voice --target "$TARGET"
bun run scripts/vendor/build-native.ts --pack whisper --target "$TARGET"
bun run scripts/vendor/build-native.ts --pack desktop --target "$TARGET"
bun run scripts/vendor/build-native.ts --pack embed --target "$TARGET"
bun run scripts/vendor/fetch-embed-models.ts --default
bun run build.ts --target "$TARGET"
node scripts/release/windowsLauncher.mjs --target "$TARGET"
node scripts/release/package.mjs --target "$TARGET" "${PACKAGER_FLAGS[@]}"
echo "step package rc=0"
ARCHIVE="$ROOT/release-out/$(archive_name)"
node scripts/release/verifyArchive.mjs --archive "$ARCHIVE" --expect "$EXPECT"
collect_step "$ARCHIVE"
echo "TARGET $TARGET OK archive=$ARCHIVE sha256=$(if command -v sha256sum > /dev/null 2>&1; then sha256sum "$ARCHIVE"; else shasum -a 256 "$ARCHIVE"; fi | cut -d' ' -f1)"

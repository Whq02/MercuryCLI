#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
. "$here/lib/mercury-home.sh"
MERCURY_HOME="$(mercury_resolve_home)"
runtime="$MERCURY_HOME/runtime"

dist="$repo/dist"
[ -f "$dist/mercury.mjs" ] || { echo "deploy-runtime: no build at $dist/mercury.mjs — run \`bun run build.ts\` first" >&2; exit 66; }
[ -f "$dist/manifest.json" ] || { echo "deploy-runtime: $dist/manifest.json missing — rebuild" >&2; exit 66; }

dirty="$(git -C "$repo" status --porcelain)"
head_sha="$(git -C "$repo" rev-parse HEAD)"
head_tree="$(git -C "$repo" rev-parse 'HEAD^{tree}')"
build_tree="$(python3 -c "import json;print(json.load(open('$dist/manifest.json')).get('buildTree') or '')")"

runtime_folder_in_use() {
  local dir="$1" real f pid procs line lsof_out lsof_rc link_target cmdline ps_ok=0 proc_seen=0
  runtime_in_use_reason=""
  real="$(cd "$dir" 2>/dev/null && pwd -P)" || return 1
  if procs="$(ps -axo command= 2>/dev/null)" && [ -n "$procs" ]; then
    ps_ok=1
  elif procs="$(ps -A -o args= 2>/dev/null)" && [ -n "$procs" ]; then
    ps_ok=1
  fi
  if [ "$ps_ok" -eq 1 ]; then
    while IFS= read -r line; do
      case "$line" in
        *"$real/"*) runtime_in_use_reason=holder; return 0 ;;
      esac
    done <<< "$procs"
  fi
  if command -v lsof >/dev/null 2>&1; then
    local files=()
    for f in "$real/manifest.json" "$real/mercury.mjs" "$real/vendor/node/bin/node" "$real/vendor/node/node.exe"; do
      [ -f "$f" ] && files+=("$f")
    done
    if [ "${#files[@]}" -gt 0 ]; then
      lsof_rc=0
      lsof_out="$(lsof -w -t -- "${files[@]}" 2>&1)" || lsof_rc=$?
      if [ -n "$lsof_out" ]; then
        while IFS= read -r line; do
          case "$line" in
            ''|*[!0-9]*) ;;
            *) runtime_in_use_reason=holder; return 0 ;;
          esac
        done <<< "$lsof_out"
        runtime_in_use_reason=unknown
        return 0
      elif [ "$lsof_rc" -ne 1 ]; then
        runtime_in_use_reason=unknown
        return 0
      fi
    fi
  fi
  if [ "$ps_ok" -eq 0 ] || ! command -v lsof >/dev/null 2>&1; then
    if [ -d /proc ]; then
      for pid in /proc/[0-9]*; do
        [ -d "$pid" ] || continue
        if [ -r "$pid/cmdline" ] && cmdline="$(LC_ALL=C tr '\0' ' ' 2>/dev/null < "$pid/cmdline")" && [ -n "$cmdline" ]; then
          proc_seen=1
          case "$cmdline" in *"$real/"*) runtime_in_use_reason=holder; return 0 ;; esac
        fi
        if link_target="$(readlink "$pid/exe" 2>/dev/null)" && [ -n "$link_target" ]; then
          proc_seen=1
          case "$link_target" in "$real/"*) runtime_in_use_reason=holder; return 0 ;; esac
        fi
        for f in "$pid"/fd/*; do
          [ -L "$f" ] || continue
          if link_target="$(readlink "$f" 2>/dev/null)" && [ -n "$link_target" ]; then
            proc_seen=1
            case "$link_target" in "$real/"*) runtime_in_use_reason=holder; return 0 ;; esac
          fi
        done
      done
    fi
  fi
  if [ "$ps_ok" -eq 0 ] && [ "$proc_seen" -eq 0 ]; then
    runtime_in_use_reason=unknown
    return 0
  fi
  return 1
}

switch_pointer() {
  local link="$1" target="$2" tmp
  tmp="$link.new.$$"
  rm -f "$tmp"
  ln -s "$target" "$tmp"
  python3 -c 'import os,sys; os.rename(sys.argv[1], sys.argv[2])' "$tmp" "$link"
}

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) launcher_target=macos-arm64 ;;
  Darwin-x86_64) launcher_target=macos-x64 ;;
  Linux-x86_64) launcher_target=linux-x64 ;;
  Linux-aarch64) launcher_target=linux-arm64 ;;
  *) echo "deploy-runtime: no native launcher is built for $(uname -s) $(uname -m)" >&2; exit 64 ;;
esac
node "$repo/scripts/release/windowsLauncher.mjs" --target "$launcher_target" >/dev/null || { echo "deploy-runtime: the $launcher_target launcher did not build (node scripts/release/windowsLauncher.mjs --target $launcher_target)" >&2; exit 65; }

actual_bundle_sha="$(shasum -a 256 "$dist/mercury.mjs" | awk '{print $1}')"
builds="$runtime/builds"
mkdir -p "$builds"
name="${build_tree:-nogit}"
name="${name:0:12}-${actual_bundle_sha:0:8}"
target="$builds/$name"
staging="$builds/.staging-$name.$$"
rm -rf "$staging"
cp -R "$dist" "$staging"
cp "$repo/release-out/launchers/$launcher_target/mercury" "$staging/mercury"

cat > "$staging/runtime-manifest.json" <<EOF
{
  "schema": 1,
  "sourceSha": "$head_sha",
  "sourceTree": "$head_tree",
  "dirty": $([ -n "$dirty" ] && echo true || echo false),
  "bundleSha256": "$actual_bundle_sha",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF

if [ -e "$target" ]; then
  if runtime_folder_in_use "$target"; then
    n=2
    while [ -e "$target-$n" ] && runtime_folder_in_use "$target-$n"; do n=$((n + 1)); done
    target="$target-$n"
    rm -rf "$target"
  else
    rm -rf "$target"
  fi
fi
mv "$staging" "$target"
name="$(basename "$target")"

switch_pointer "$runtime/current" "builds/$name"

if [ -d "$runtime/dist" ] && [ ! -L "$runtime/dist" ]; then
  if runtime_folder_in_use "$runtime/dist"; then
    if [ "$runtime_in_use_reason" = "unknown" ]; then
      echo "runtime/dist is a folder and deploy-runtime could not tell whether a process still runs from it — left in place untouched; runtime/current names the new build until a later deploy finds it free"
    else
      echo "runtime/dist is a folder a running daemon lives in — left in place untouched; runtime/current names the new build until that daemon is gone"
    fi
  else
    rm -rf "$runtime/dist"
    switch_pointer "$runtime/dist" "builds/$name"
  fi
else
  switch_pointer "$runtime/dist" "builds/$name"
fi

if [ -d "$runtime/dist.prev" ] && [ ! -L "$runtime/dist.prev" ]; then
  if runtime_folder_in_use "$runtime/dist.prev"; then
    if [ "$runtime_in_use_reason" = "unknown" ]; then
      echo "runtime/dist.prev — could not tell whether a process still runs from it — left until a later deploy finds it free"
    else
      echo "runtime/dist.prev still has a process running from it — left until a later deploy finds it free"
    fi
  else
    rm -rf "$runtime/dist.prev"
  fi
fi
for b in "$builds"/*/; do
  b="${b%/}"
  [ -d "$b" ] || continue
  [ "$(basename "$b")" = "$name" ] && continue
  case "$(basename "$b")" in .staging-*) rm -rf "$b"; continue ;; esac
  if runtime_folder_in_use "$b"; then
    if [ "$runtime_in_use_reason" = "unknown" ]; then
      echo "kept            → $b (could not tell whether a process still runs from it)"
    else
      echo "kept            → $b (a daemon or session still runs from it)"
    fi
  else
    rm -rf "$b"
  fi
done

echo "deployed runtime → $runtime/current → builds/$name (source $(git -C "$repo" rev-parse --short HEAD))"

bash "$repo/scripts/ops/deploy-launcher.sh"

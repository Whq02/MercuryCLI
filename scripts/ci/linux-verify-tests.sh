#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cd "$repo"

if [ "$(id -u)" -eq 0 ]; then
  umask 022
  id ci >/dev/null 2>&1 || useradd -m -s /bin/bash ci
  mkdir -p /home/ci/.bun/bin /home/ci/.cargo
  bun_bin="$(command -v bun || echo /root/.bun/bin/bun)"
  [ -x "$bun_bin" ] && ln -sf "$bun_bin" /home/ci/.bun/bin/bun
  chown -R ci:ci /home/ci/.bun /home/ci/.cargo
  parent="$(dirname "$repo")"
  chmod 711 "$parent" 2>/dev/null || true
  chown -R ci:ci "$repo"
  rustup_env=""
  [ -d /usr/local/rustup ] && rustup_env="RUSTUP_HOME=/usr/local/rustup"
  exec su -s /bin/bash ci -c "export HOME=/home/ci USER=ci LOGNAME=ci CI=1 ${rustup_env} CARGO_HOME=/home/ci/.cargo PATH=\"/home/ci/.bun/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\" LANG=C.UTF-8 LC_ALL=C.UTF-8 TERM=xterm-256color CI_SHARD_INDEX=\"${CI_SHARD_INDEX:-0}\" CI_SHARD_TOTAL=\"${CI_SHARD_TOTAL:-1}\"; cd $(printf '%q' "$repo") && exec bash scripts/ci/linux-verify-tests.sh"
fi

umask 022
export PATH="$HOME/.bun/bin:${CARGO_HOME:-$HOME/.cargo}/bin:/usr/local/bin:$PATH"
export CI=1 LANG=C.UTF-8 LC_ALL=C.UTF-8 TERM=xterm-256color

cpus="$(nproc 2>/dev/null || echo 4)"
fast_jobs=$(( cpus / 2 ))
[ "$fast_jobs" -lt 2 ] && fast_jobs=2
[ "$fast_jobs" -gt 16 ] && fast_jobs=16

slow_jobs=$(( cpus / 4 ))
[ "$slow_jobs" -lt 2 ] && slow_jobs=2
[ "$slow_jobs" -gt 12 ] && slow_jobs=12

suite_jobs=$(( cpus / 4 ))
[ "$suite_jobs" -lt 2 ] && suite_jobs=2
[ "$suite_jobs" -gt 6 ] && suite_jobs=6

shard_args=()
if [ "${CI_SHARD_TOTAL:-1}" -gt 1 ]; then
  shard_args=(--shard "$(( ${CI_SHARD_INDEX:-0} + 1 ))/${CI_SHARD_TOTAL}")
fi

echo "[linux-verify-tests] user=$(id -un) cpus=$cpus fast_jobs=$fast_jobs slow_jobs=$slow_jobs suite_jobs=$suite_jobs shard=${shard_args[*]:-none}"
node scripts/release/releaseDocuments.mjs check
bash scripts/test.sh -j "$fast_jobs" ${shard_args[@]+"${shard_args[@]}"}
MERCURY_SUITE_JOBS="$suite_jobs" bash scripts/test.sh --slow -j "$slow_jobs" ${shard_args[@]+"${shard_args[@]}"}

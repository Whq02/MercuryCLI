#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cd "$repo"

if [ "$(uname -s)" != "Linux" ]; then
  echo "linux-verify-setup: must run on Linux (got $(uname -s))" >&2
  exit 1
fi

umask 022

t0=$(date +%s)
say() { printf '[linux-verify-setup %ss] %s\n' "$(( $(date +%s) - t0 ))" "$*"; }
die() { printf '[linux-verify-setup FAIL] %s\n' "$*" >&2; exit 1; }

as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die "step '$*' needs root or sudo"
  fi
}

link_system_bin() {
  local src="$1" name="$2"
  local dest="/usr/local/bin/$name"
  [ -x "$src" ] || return 0
  [ "$src" -ef "$dest" ] && return 0
  if [ -w /usr/local/bin ]; then
    ln -sf "$src" "$dest"
  elif command -v sudo >/dev/null 2>&1; then
    sudo ln -sf "$src" "$dest"
  fi
}

arch_raw="$(uname -m)"
case "$arch_raw" in
  x86_64)  node_arch="x64" ;;
  aarch64) node_arch="arm64" ;;
  *) die "unsupported Linux architecture: $arch_raw" ;;
esac

docker_ready=0
if command -v docker >/dev/null 2>&1 && docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
  docker_ready=1
fi

run_system_steps() {
  local pkgs=()
  command -v rg >/dev/null 2>&1 || pkgs+=(ripgrep)
  command -v gdb >/dev/null 2>&1 || pkgs+=(gdb)
  command -v curl >/dev/null 2>&1 || pkgs+=(curl ca-certificates)
  command -v xz >/dev/null 2>&1 || pkgs+=(xz-utils)
  if [ "$docker_ready" -eq 0 ]; then
    command -v patch >/dev/null 2>&1 || pkgs+=(patch)
    command -v gcc >/dev/null 2>&1 || pkgs+=(gcc)
    command -v make >/dev/null 2>&1 || pkgs+=(make)
    command -v strip >/dev/null 2>&1 || pkgs+=(binutils)
  fi
  if [ "${#pkgs[@]}" -gt 0 ]; then
    say "step 1/10: installing system packages (${pkgs[*]})"
    as_root apt-get -o DPkg::Lock::Timeout=120 update -q >/dev/null || die "step 1/10 (apt-get update)"
    as_root env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y -q "${pkgs[@]}" >/dev/null || die "step 1/10 (apt-get install ${pkgs[*]})"
  else
    say "step 1/10: system packages already present"
  fi

  if /usr/bin/python3 -c 'import pyte, PIL, pytest; assert hasattr(pyte, "Screen")' 2>/dev/null \
    && command -v ruff >/dev/null 2>&1 && [ "$(ruff --version 2>/dev/null)" = "ruff 0.15.22" ]; then
    say "step 2/10: python tools already present (pyte, pillow, ruff 0.15.22, pytest)"
  else
    say "step 2/10: installing python tools (pyte, pillow, ruff==0.15.22, pytest)"
    /usr/bin/python3 -m pip install --break-system-packages -q pyte pillow ruff==0.15.22 pytest >/dev/null 2>&1 \
      || as_root /usr/bin/python3 -m pip install --break-system-packages -q pyte pillow ruff==0.15.22 pytest >/dev/null \
      || die "step 2/10 (pip install pyte pillow ruff==0.15.22 pytest)"
  fi

  local want_node
  want_node="$(tr -d '[:space:]' < "$repo/.node-version")"
  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 && [ "$(node --version)" = "v$want_node" ]; then
    say "step 3/10: node v$want_node and npm already present"
  else
    say "step 3/10: installing Node.js v$want_node (with npm) for linux-$node_arch"
    local node_dir="/usr/local/node-$want_node"
    if [ ! -x "$node_dir/bin/node" ] || [ ! -x "$node_dir/bin/npm" ]; then
      local tmp_tar="/tmp/node-v${want_node}-$$.tar.xz"
      curl -fsSL "https://nodejs.org/dist/v${want_node}/node-v${want_node}-linux-${node_arch}.tar.xz" -o "$tmp_tar" \
        || die "step 3/10 (download node v$want_node)"
      as_root rm -rf "$node_dir"
      as_root mkdir -p "$node_dir"
      as_root tar -xJf "$tmp_tar" -C "$node_dir" --strip-components=1 || { rm -f "$tmp_tar"; die "step 3/10 (extract node v$want_node)"; }
      rm -f "$tmp_tar"
    fi
    link_system_bin "$node_dir/bin/node" node
    link_system_bin "$node_dir/bin/npm" npm
    link_system_bin "$node_dir/bin/npx" npx
    export PATH="$node_dir/bin:$PATH"
    [ "$(node --version)" = "v$want_node" ] && command -v npm >/dev/null 2>&1 || die "step 3/10 (verify node v$want_node + npm)"
  fi

  local want_bun="1.4.5"
  if [ "$(id -u)" -eq 0 ] && [ -z "${BUN_INSTALL:-}" ]; then
    export BUN_INSTALL=/usr/local/bun
  fi
  export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:$HOME/.bun/bin:$PATH"
  if command -v bun >/dev/null 2>&1 && [ "$(bun --version)" = "$want_bun" ]; then
    mkdir -p "$HOME/.bun/bin"
    if [ ! -x "$HOME/.bun/bin/bun" ]; then
      ln -sf "$(command -v bun)" "$HOME/.bun/bin/bun"
    fi
    link_system_bin "$(command -v bun)" bun
    say "step 4/10: bun $want_bun already present at $(command -v bun)"
  else
    say "step 4/10: installing bun $want_bun"
    curl -fsSL https://bun.sh/install | bash -s "bun-v$want_bun" >/dev/null 2>&1 || die "step 4/10 (install bun $want_bun)"
    local installed_bun="${BUN_INSTALL:-$HOME/.bun}/bin/bun"
    if [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bun ]; then
      chmod -R a+rX /usr/local/bun 2>/dev/null || true
    fi
    link_system_bin "$installed_bun" bun
    mkdir -p "$HOME/.bun/bin"
    [ "$installed_bun" -ef "$HOME/.bun/bin/bun" ] || ln -sf "$installed_bun" "$HOME/.bun/bin/bun"
    [ "$(bun --version)" = "$want_bun" ] || die "step 4/10 (verify bun $want_bun)"
  fi

  if [ "$(id -u)" -eq 0 ] && [ -z "${RUSTUP_HOME:-}" ]; then
    export RUSTUP_HOME=/usr/local/rustup
    export CARGO_HOME=/usr/local/cargo
  fi
  export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$HOME/.cargo/bin:$PATH"
  if ! command -v rustup >/dev/null 2>&1; then
    say "step 5/10: installing rustup minimal toolchain"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path >/dev/null 2>&1 || die "step 5/10 (install rustup)"
  fi
  for b in cargo rustc rustup; do
    if [ -x "${CARGO_HOME:-$HOME/.cargo}/bin/$b" ]; then
      link_system_bin "${CARGO_HOME:-$HOME/.cargo}/bin/$b" "$b"
    fi
  done
  local musl_target="${arch_raw}-unknown-linux-musl"
  if rustup target list --installed | grep -qx "$musl_target"; then
    say "step 5/10: rust target $musl_target already installed"
  else
    say "step 5/10: adding rust target $musl_target"
    rustup target add "$musl_target" >/dev/null 2>&1 || die "step 5/10 (rustup target add $musl_target)"
  fi
  if [ "$(id -u)" -eq 0 ] && [ -d /usr/local/rustup ]; then
    chmod -R a+rX /usr/local/rustup /usr/local/cargo 2>/dev/null || true
  fi

  if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
    if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = "0" ]; then
      say "step 6/10: kernel.apparmor_restrict_unprivileged_userns already 0"
    elif as_root sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 >/dev/null 2>&1; then
      say "step 6/10: set kernel.apparmor_restrict_unprivileged_userns=0"
    else
      say "step 6/10: kernel.apparmor_restrict_unprivileged_userns read-only in container (continuing)"
    fi
  else
    say "step 6/10: no apparmor_restrict_unprivileged_userns sysctl on this kernel (skipping)"
  fi
}

if command -v flock >/dev/null 2>&1; then
  lock_file="/tmp/mercury-linux-verify-setup-$(id -u).lock"
  exec 9>"$lock_file"
  flock 9
  run_system_steps
  flock -u 9
  exec 9>&-
else
  run_system_steps
fi

export PATH="$HOME/.bun/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"

say "step 7/10: installing dependencies (bun install --frozen-lockfile)"
bun install --frozen-lockfile >/dev/null || die "step 7/10 (bun install --frozen-lockfile)"

say "step 8/10: fetching hash-verified vendor packs"
for pack in pyright debugpy grammars js-debug brush python pdfjs json-query node; do
  bun run "scripts/vendor/fetch-${pack}.ts" >/dev/null || die "step 8/10 (fetch-${pack}.ts)"
done

if [ "$docker_ready" -eq 1 ]; then
  say "step 9/10: ensuring bash pack via pinned Docker builder"
  bun run scripts/vendor/build-bash.ts || die "step 9/10 (build-bash.ts)"
else
  say "step 9/10: ensuring bash pack via --native static musl build (no Docker daemon)"
  bun run scripts/vendor/build-bash.ts --native || die "step 9/10 (build-bash.ts --native)"
fi
bun run scripts/vendor/build-bash.ts --check || die "step 9/10 (build-bash.ts --check)"

say "step 10/10: building the native packs"
bun run scripts/vendor/build-native.ts --pack embed || die "step 10/10 (build-native.ts --pack embed)"

say "done: node $(node --version), npm $(npm --version), bun $(bun --version), $(cargo --version)"

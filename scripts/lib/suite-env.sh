#!/usr/bin/env bash

suite_env_guard() {
  local runner="${1:?suite_env_guard: the path of the runner}" dir name line declared="" foreign=""
  local suite_root="${BASH_SOURCE[0]%/*}/../.." pinned found
  if [ -f "$suite_root/.node-version" ] || [ -f "$suite_root/package.json" ]; then
    IFS= read -r pinned < "$suite_root/.node-version" 2>/dev/null || {
      printf 'suite environment: missing .node-version at %s\n' "$suite_root" >&2
      exit 78
    }
    found=$(node --version 2>/dev/null) || found='no usable node'
    pinned=${pinned%$'\r'}; found=${found%$'\r'}
    if [ "$found" != "v$pinned" ]; then
      printf 'suite environment: put Node v%s (.node-version) first on PATH; found %s. After bun run setup, use vendor/node/extracted/<platform>/bin (the platform folder itself on Windows).\n' "$pinned" "$found" >&2
      exit 78
    fi
  fi
  local -a inputs
  unset GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG GIT_OBJECT_DIRECTORY GIT_DIR GIT_WORK_TREE GIT_IMPLICIT_WORK_TREE GIT_GRAFT_FILE GIT_INDEX_FILE GIT_NO_REPLACE_OBJECTS GIT_REPLACE_REF_BASE GIT_PREFIX GIT_INTERNAL_SUPER_PREFIX GIT_SHALLOW_FILE GIT_COMMON_DIR
  if [ -n "${MERCURY_GATE_FEATURE_TRACE_DIR:-}" ]; then
    mkdir -p -- "$MERCURY_GATE_FEATURE_TRACE_DIR" || exit 78
    MERCURY_FEATURE_TRACE="$(cd -P -- "$MERCURY_GATE_FEATURE_TRACE_DIR" && pwd)/$(basename "$(dirname "$runner")").tsv"
    : >>"$MERCURY_FEATURE_TRACE" || exit 78
    export MERCURY_FEATURE_TRACE
  fi
  export BROWSER="${BROWSER:-/usr/bin/true}"
  suite_home_guard "$runner"
  suite_scratch_init "$runner"
  export MERCURY_LOCAL_PROBE_TARGETS="${MERCURY_LOCAL_PROBE_TARGETS:-none}"
  [ "${MERCURY_SUITE_ENV:-}" = "any" ] && return 0
  suite_dead_letter_fence "$runner"
  if [ ! -r "$runner" ]; then
    echo "suite environment: cannot read runner declarations: $runner" >&2
    exit 78
  fi
  dir="$(cd "$(dirname "$runner")" && pwd)"
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      '# gate-env:'*)
        read -r -a inputs <<<"${line#\# gate-env:}"
        for name in "${inputs[@]}"; do
          if [[ ! "$name" =~ ^MERCURY_[A-Z0-9_]+$ ]]; then
            echo "suite environment: invalid declaration in $runner (exact MERCURY_* names required)" >&2
            exit 78
          fi
          declared="$declared $name"
        done ;;
      '#'*|'') ;;
      *) break ;;
    esac
  done <"$runner"
  for name in $(env | sed -n 's/^\(MERCURY_[A-Z0-9_]*\)=.*/\1/p' | sort -u); do
    case "$name" in
      MERCURY_CONFIG_DIR|MERCURY_HOME|MERCURY_CREDENTIAL_STORE|MERCURY_DAEMON_DIR|MERCURY_NODE|MERCURY_SUITE_ENV|MERCURY_PROCESS_LEDGER_DIR|MERCURY_PROOF) continue ;;
      MERCURY_FEATURE_TRACE|MERCURY_FEATURE_TRACE_PROOF) [ -n "${MERCURY_GATE_FEATURE_TRACE_DIR:-}" ] && continue ;;
      MERCURY_LOCAL_PROBE_TARGETS) [ "${MERCURY_LOCAL_PROBE_TARGETS:-}" = none ] && continue ;;
      MERCURY_AGY_PATH) [ "${MERCURY_AGY_PATH:-}" = none ] && continue ;;
      MERCURY_TMPDIR) [ "${MERCURY_TMPDIR:-}" = "${MERCURY_SUITE_TMPDIR:-}" ] && continue ;;
      MERCURY_GATE_*|MERCURY_CI_*|MERCURY_SUITE_*|MERCURY_SLICE_*|MERCURY_VSHOT_*) continue ;;
      MERCURY_UPDATE_API_BASE_URL|MERCURY_*_BASE) continue ;;
    esac
    case " $declared " in *" $name "*) continue ;; esac
    foreign="$foreign $name"
  done
  [ -z "$foreign" ] && return 0
  echo "suite $(basename "$dir"): refusing to start — foreign MERCURY_* in the environment:$foreign" >&2
  echo "  a proof never reads the machine: unset them (a Mercury session's tool shell scrubs its own stamps by default), or MERCURY_SUITE_ENV=any for a deliberate run" >&2
  exit 78
}

suite_dead_letter_fence() {
  . "$(dirname "${BASH_SOURCE[0]}")/dead-letter-env.sh"
  if dead_letter_fence "$MERCURY_SUITE_TMPDIR"; then
    [ -z "$dead_letter_pid" ] || trap suite_home_cleanup EXIT
    return 0
  fi
  echo "suite $(basename "$(dirname "$1")"): refusing to start — the dead-letter box did not start (scripts/gate/dead-letter.py), so a proof could reach a real provider host" >&2
  echo "  it needs a Python 3 on PATH; MERCURY_SUITE_ENV=any runs the suite on the machine's own environment for a deliberate run" >&2
  exit 78
}

suite_home_physical() {
  local path="$1" rest="" hops=0 link up
  while [ -n "$path" ] && [ "$path" != / ]; do
    if [ -L "$path" ] && [ "$hops" -lt 40 ]; then
      link="$(readlink "$path")"
      hops=$((hops + 1))
      case "$link" in /*) path="$link" ;; *) path="$(dirname "$path")/$link" ;; esac
    else
      rest="/$(basename "$path")$rest"
      up="$(dirname "$path")"
      [ "$up" = "$path" ] && break
      path="$up"
    fi
  done
  printf '%s\n' "${rest:-/}"
}

suite_home_under_account() {
  local path="$1" account="$2" at="" part
  local -a parts
  IFS=/ read -r -a parts <<<"$path"
  for part in ${parts[@]+"${parts[@]}"}; do
    case "$part" in
      ''|.) continue ;;
      ..) at="${at%/*}"; continue ;;
      .[mM][eE][rR][cC][uU][rR][yY]*) [ "${at:-/}" -ef "$account" ] && return 0 ;;
    esac
    at="$at/$part"
  done
  return 1
}

suite_home_guard() {
  local runner="${1:?suite_home_guard: the path of the runner}" suite root pin own p o cand base was bun seeded temp account named
  pin="${MERCURY_CONFIG_DIR:-}"
  own=""
  [ -n "${HOME:-}" ] && own="${HOME%/}/.mercury"
  was=""
  if [ -z "$pin" ]; then
    was="was unset"
  elif [ -n "$own" ]; then
    p="$(cd -P -- "$pin" 2>/dev/null && pwd -P)" || p=""
    o="$(cd -P -- "$own" 2>/dev/null && pwd -P)" || o=""
    for cand in "${pin%/}" "$p"; do
      for base in "$own" "$o"; do
        [ -n "$cand" ] && [ -n "$base" ] && case "$cand" in "$base"|"$base"/*) was="named the operator's own home" ;; esac
      done
    done
  fi
  if [ -n "$pin" ] && [ -z "$was" ]; then
    account="$(env -u HOME "$BASH" -c 'printf %s ~' 2>/dev/null)"
    case "$pin" in /*) named="$pin" ;; *) named="$PWD/$pin" ;; esac
    for cand in "$named" "$(suite_home_physical "$named")"; do
      suite_home_under_account "$cand" "$account" && was="named the operator's own home"
    done
  fi
  [ -n "$was" ] || return 0
  suite="$(basename "$(cd "$(dirname -- "$runner")" 2>/dev/null && pwd)")"
  root="$(cd "$(dirname -- "$runner")/../.." 2>/dev/null && pwd)"
  temp="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
  __suite_home_scratch="$(mktemp -d "${temp%/}/mercury-suite-home-$suite.XXXXXX")" || {
    echo "suite $suite: cannot make a scratch config home under $temp" >&2
    exit 78
  }
  trap suite_home_cleanup EXIT
  export MERCURY_CONFIG_DIR="$__suite_home_scratch"
  export MERCURY_CREDENTIAL_STORE="${MERCURY_CREDENTIAL_STORE:-file}"
  bun="${BUN:-${HOME:-}/.bun/bin/bun}"
  [ -x "$bun" ] || bun="$(command -v bun 2>/dev/null || true)"
  seeded=""
  if [ -n "$bun" ] && [ -n "$root" ] && [ -r "$root/scripts/lib/firstRunSeed.ts" ] && "$bun" run "$root/scripts/lib/firstRunSeed.ts" "$MERCURY_CONFIG_DIR" "$root"; then
    seeded=", seeded for $root"
  fi
  echo "suite $suite: MERCURY_CONFIG_DIR $was; this run's config home is $MERCURY_CONFIG_DIR$seeded; removed at exit" >&2
}

suite_home_cleanup() {
  if [ -n "${dead_letter_pid:-}" ]; then
    kill "$dead_letter_pid" 2>/dev/null
    rm -rf "$dead_letter_dir"
  fi
  [ -n "${__suite_home_scratch:-}" ] && rm -rf "$__suite_home_scratch"
  if [ -n "${__suite_temp_scratch:-}" ]; then
    suite_browser_cleanup >&2
    process_ledger_reap "${MERCURY_PROCESS_LEDGER_DIR:-}" >&2
    rm -rf "$__suite_temp_scratch"
  fi
  return 0
}

suite_browser_cleanup() {
  local ledger="${MERCURY_SUITE_TMPDIR:-}/browser-ledger"
  [ -d "$ledger" ] || return 0
  MERCURY_SUITE_BROWSER_CLEANER=1 "${MERCURY_NODE:-node}" "$(dirname "${BASH_SOURCE[0]}")/proofBrowser.cjs" "$ledger"
}

suite_socket_bound=100

suite_scratch_base() {
  local pair label cand canon probe bytes tried=""
  __suite_scratch_base="${TMPDIR:-/tmp}"
  __suite_scratch_note="TMPDIR as inherited; no socket bound on this host"
  case "$(uname -s)" in (MINGW* | MSYS* | CYGWIN*) return 0 ;; esac
  for pair in "TMPDIR=${TMPDIR:-}" "fallback=/tmp"; do
    label=${pair%%=*}
    cand=${pair#*=}
    [ -n "$cand" ] || continue
    canon="$(cd -P -- "$cand" 2>/dev/null && pwd -P)" || continue
    probe="$canon/mercury-proof-run.XXXXXX/config-home/daemon/control.sock"
    bytes=$(printf '%s' "$probe" | wc -c | tr -d ' ')
    if [ "$bytes" -le "$suite_socket_bound" ]; then
      __suite_scratch_base="$canon"
      __suite_scratch_note="${tried:+$tried; }$label $cand keeps the daemon socket path at $bytes bytes, within the $suite_socket_bound-byte bound"
      return 0
    fi
    tried="${tried:+$tried; }$label $cand would put the daemon socket path at $bytes bytes, past the $suite_socket_bound-byte bound"
  done
  __suite_scratch_base=/tmp
  __suite_scratch_note="$tried; no temp root keeps the daemon socket within the bound, the run root stays under /tmp"
  return 0
}

suite_scratch_init() {
  local subject="${1:-$0}"
  if [ "${MERCURY_SUITE_SCRIPT:-}" != "$subject" ] || [ -z "${MERCURY_SUITE_TMPDIR:-}" ] || [ ! -d "$MERCURY_SUITE_TMPDIR" ]; then
    suite_scratch_base
    __suite_temp_scratch=$(command mktemp -d "${__suite_scratch_base%/}/mercury-proof-run.XXXXXX") || {
      printf 'suite: cannot create temporary proof root under %s\n' "$__suite_scratch_base" >&2
      exit 78
    }
    export MERCURY_SUITE_TMPDIR="$__suite_temp_scratch"
    export MERCURY_SUITE_TMPDIR_NOTE="$__suite_scratch_note"
    export MERCURY_SUITE_SCRIPT="$subject"
    export MERCURY_SUITE_RUNNER_PID="$$"
    export MERCURY_PROCESS_LEDGER_DIR="$__suite_temp_scratch/process-ledger"
    . "$(dirname "${BASH_SOURCE[0]}")/process-ledger.sh" || exit 78
    trap suite_home_cleanup EXIT
    trap 'exit 143' TERM
    trap 'exit 130' INT
    trap 'exit 129' HUP
  fi
  export TMPDIR="$MERCURY_SUITE_TMPDIR"
  export MERCURY_TMPDIR="$MERCURY_SUITE_TMPDIR"
  case "$(uname -s)" in (MINGW* | MSYS* | CYGWIN*) export TEMP="$MERCURY_SUITE_TMPDIR" TMP="$MERCURY_SUITE_TMPDIR" ;; esac
  export BUN_RUNTIME_TRANSPILER_CACHE_PATH="${BUN_RUNTIME_TRANSPILER_CACHE_PATH:-$MERCURY_SUITE_TMPDIR/bun-transpiler-cache}"
  local preload="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/proofScratch.cjs" option
  option="$(suite_node_require_option "$preload")"
  case "${NODE_OPTIONS:-}" in
    *"$option"*) ;;
    *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }$option" ;;
  esac
  option="$(suite_bun_preload_option "$preload")"
  case "${BUN_OPTIONS:-}" in
    *"$option"*) ;;
    *) export BUN_OPTIONS="${BUN_OPTIONS:+$BUN_OPTIONS }$option" ;;
  esac
  export -f mktemp
}

suite_preload_native_path() {
  local file="$1" os="$2" native drive
  case "$os" in
    MINGW* | MSYS* | CYGWIN*)
      if native="$(cygpath -m "$file" 2>/dev/null)" && [ -n "$native" ]; then
        file="$native"
      else
        case "$file" in
          /cygdrive/[A-Za-z]/*) file="${file#/cygdrive/}"; drive="${file%%/*}"; file="$(printf '%s' "$drive" | tr '[:lower:]' '[:upper:]'):${file#?}" ;;
          /[A-Za-z]/*) drive="${file:1:1}"; file="$(printf '%s' "$drive" | tr '[:lower:]' '[:upper:]'):${file:2}" ;;
        esac
        file="${file//\\//}"
      fi ;;
  esac
  printf '%s' "$file"
}

suite_node_require_option() {
  local file
  file="$(suite_preload_native_path "$1" "${2:-$(uname -s)}")"
  file="${file//\\/\\\\}"
  file="${file//\"/\\\"}"
  printf '%s' "--require=\"$file\""
}

suite_bun_preload_option() {
  printf '"--preload=%s"' "$(suite_preload_native_path "$1" "${2:-$(uname -s)}")"
}

mktemp() {
  local arg root="${MERCURY_SUITE_TMPDIR:-}"
  local -a args=()
  for arg in "$@"; do
    if [ -n "$root" ]; then
      case "$arg" in
        "$root"/*|"/private$root"/*|"${root#/private}"/*) ;;
        /private/tmp/mw/*|/tmp/mw/*) arg="$root/${arg##*/}" ;;
      esac
    fi
    args+=("$arg")
  done
  command mktemp "${args[@]}"
}

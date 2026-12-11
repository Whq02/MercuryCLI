#!/usr/bin/env bash
. "$(dirname "${BASH_SOURCE[0]}")/python3.sh"
drive_member_jobs() {
  local jobs="${MERCURY_SUITE_JOBS:-1}"
  case "$jobs" in ('' | *[!0-9]*) jobs=1 ;; esac
  [ "$jobs" -lt 1 ] && jobs=1
  printf '%s' "$jobs"
}

drive_member_tier() {
  case "$1" in (prove-slow-*) printf slow ;; (*) printf fast ;; esac
}

drive_member_in_shard() {
  local shard="${MERCURY_SUITE_SHARD:-}" sum
  [ -n "$shard" ] || return 0
  sum=$(printf '%s' "$1" | cksum)
  [ $(( ${sum%% *} % ${shard#*/} )) -eq $(( ${shard%/*} - 1 )) ]
}

drive_member_names() {
  local dir="${1%/*}" f name
  for f in "$dir"/prove-*; do
    [ -e "$f" ] || continue
    name="${f##*/}"
    if [ -z "${MERCURY_SUITE_MEMBER:-}" ]; then
      [ "$(drive_member_tier "$name")" = "${MERCURY_SUITE_TIER:-fast}" ] || continue
      drive_member_in_shard "${dir##*/}/$name" || continue
    fi
    printf '%s\n' "$name"
  done
  return 0
}

drive_member_run() {
  local suite="$1" f="$2" name="$3" skip="${4:-}" rest="${5:-}" form="${6:-}" tell="${7:-}" bun="${BUN:-bun}" t0=$SECONDS rc=0
  local root="$PWD" i var
  local -a words=()
  read -r -a words <<<"$rest"
  for i in "${!words[@]}"; do
    [[ "${words[$i]}" =~ ^(.*)\$([A-Za-z_][A-Za-z0-9_]*)(.*)$ ]] || continue
    var="${BASH_REMATCH[2]}"
    words[$i]="${BASH_REMATCH[1]}${!var-}${BASH_REMATCH[3]}"
  done
  local p="$f" leave="${MERCURY_SUITE_LEAVE_OUT:-}"
  case "$p" in */scripts/*) p="scripts/${p##*/scripts/}";; ./*) p="${p#./}";; esac
  local trace_proof="$p"
  p="$p${tell:+ ($tell)}"
  if [ -n "$leave" ] && grep -qxF -- "$p" "$leave" 2>/dev/null; then
    printf 'second look: %s was green in the first attempt and is not run again\n' "$p"
    return 0
  fi
  local -a start=()
  case "$name" in
    (*.py) start=("$(python3_door /usr/bin/python3)" "$f") ;;
    (*.sh) start=(bash "$f") ;;
    (*) start=("$bun" ${form:+"$form"} "$f") ;;
  esac
  [ -n "$leave" ] && start=(env -u MERCURY_SUITE_LEAVE_OUT "${start[@]}")
  if [ -n "${MERCURY_GATE_FEATURE_TRACE_DIR:-}" ]; then
    start=(env "MERCURY_FEATURE_TRACE_PROOF=$trace_proof" "${start[@]}")
  fi
  local limit=900
  [ "$(drive_member_tier "$name")" = fast ] && limit="${MERCURY_SUITE_SECONDS:-10}"
  start=("$bun" "$root/scripts/lib/timeLimit.ts" "$limit" "${start[@]}")
  local note left why
  note=$(mktemp "${TMPDIR:-/tmp}/proof-skip.XXXXXX") && start=(env "MERCURY_SUITE_SKIP_NOTE=$note" "${start[@]}")
  printf '── %s: %s\n' "$suite" "$name${rest:+ $rest}"
  "${start[@]}" ${words[@]+"${words[@]}"} || rc=$?
  if [ "$rc" = 0 ] && [ -n "${MERCURY_GATE_FEATURE_TRACE_DIR:-}" ]; then
    printf 'complete\t%s\n' "$trace_proof" >>"$MERCURY_FEATURE_TRACE" || return 1
  fi
  printf '── %s  %ss rc=%s\n' "$p" "$(( SECONDS - t0 ))" "$rc"
  if [ "$rc" = 0 ] && [ -s "$note" ]; then
    left=part
    grep -q '^whole' "$note" && left=whole
    why=$(grep -m 1 "^$left" "$note" | cut -f 2-)
    if [ "$left" = whole ]; then printf '⏭  %s skipped — %s\n' "$p" "$why"; else printf '⏭  %s left a part out — %s\n' "$p" "$why"; fi
    [ -n "${MERCURY_SUITE_SKIPS:-}" ] && printf '%s\t%s\t%s\n' "$left" "$p" "$why" >>"$MERCURY_SUITE_SKIPS"
  fi
  [ -n "$note" ] && rm -f "$note"
  if [ -n "$skip" ] && [ "$rc" = "$skip" ]; then
    printf '⏭  %s SKIP — machine gate honoured (exit %s is the skip code of %s)\n' "$name" "$rc" "$suite"
    return 0
  fi
  return "$rc"
}

drive_members() {
  local suite="$1" template="$2" members="$3" skip="${4:-}" form="${5:-}" jobs
  jobs=$(drive_member_jobs)
  drive_member_code=0
  local failed=0 name rest f only="${MERCURY_SUITE_MEMBER:-}"
  local -a names=() files=() rests=()
  while read -r name rest; do
    name="${name%$'\r'}"
    rest="${rest%$'\r'}"
    case "$name" in (''|'#'*) continue ;; esac
    [ -n "$only" ] && [ "$name" != "$only" ] && continue
    case "${name%%/*}" in (scripts) f="$name" ;; (*) f="${template//\$name/$name}" ;; esac
    if [ ! -e "$f" ]; then
      printf '❌ %s: member %s has no file at %s — a stale member row is a red, never a silent skip\n' "$suite" "$name" "$f"
      failed=1
      continue
    fi
    names+=("$name"); files+=("$f"); rests+=("$rest")
  done < <(drive_member_names "$template")
  local once=$'\n' twice=$'\n'
  local -a tells=()
  for f in ${files[@]+"${files[@]}"}; do
    case "$once" in (*$'\n'"$f"$'\n'*) twice="$twice$f"$'\n' ;; (*) once="$once$f"$'\n' ;; esac
  done
  for f in ${files[@]+"${files[@]}"}; do
    case "$twice" in (*$'\n'"$f"$'\n'*) tells+=("${rests[${#tells[@]}]}") ;; (*) tells+=('') ;; esac
  done
  if [ -z "$only" ] && [ "${#names[@]}" -eq 0 ] && [ "$failed" -eq 0 ]; then
    printf '── %s: no test in the %s tier\n' "$suite" "${MERCURY_SUITE_TIER:-fast}"
    return 0
  fi
  if [ -n "$only" ]; then
    if [ "${#names[@]}" -eq 0 ] && [ "$failed" -eq 0 ]; then
      printf '❌ %s: MERCURY_SUITE_MEMBER names %s, which is no prove-* file beside %s\n' "$suite" "$only" "$template"
      return 1
    fi
    printf '── %s: one member alone by MERCURY_SUITE_MEMBER (%s); the rest of the suite is not run\n' "$suite" "$only"
  fi
  if [ "$jobs" -le 1 ] || [ "${#names[@]}" -le 1 ]; then
    local i code
    for i in "${!names[@]}"; do
      drive_member_run "$suite" "${files[$i]}" "${names[$i]}" "$skip" "${rests[$i]}" "$form" "${tells[$i]}" || {
        code=$?
        [ "$drive_member_code" -eq 0 ] && drive_member_code=$code
        failed=1
      }
    done
    return "$failed"
  fi
  local out
  out=$(mktemp -d "${TMPDIR:-/tmp}/drive-members-${suite}.XXXXXX") || return 1
  printf '── %s: %s members, %s at a time (MERCURY_SUITE_JOBS)\n' "$suite" "${#names[@]}" "$jobs"
  local -a pids=() idxs=()
  local i j running=0 next=0 total=${#names[@]}
  collect() {
    local code
    cat "$out/$1.out"
    code=$(cat "$out/$1.rc" 2>/dev/null || echo 1)
    [ "$code" = 0 ] && return 0
    [ "$drive_member_code" -eq 0 ] && drive_member_code=$code
    failed=1
  }
  while [ "$next" -lt "$total" ] || [ "$running" -gt 0 ]; do
    while [ "$next" -lt "$total" ] && [ "$running" -lt "$jobs" ]; do
      i=$next
      ( drive_member_run "$suite" "${files[$i]}" "${names[$i]}" "$skip" "${rests[$i]}" "$form" "${tells[$i]}" > "$out/$i.out" 2>&1; echo "$?" > "$out/$i.rc" ) &
      pids+=("$!"); idxs+=("$i"); running=$(( running + 1 )); next=$(( next + 1 ))
    done
    sleep 1
    local -a keep_pids=() keep_idxs=()
    for j in "${!pids[@]}"; do
      if kill -0 "${pids[$j]}" 2>/dev/null; then
        keep_pids+=("${pids[$j]}"); keep_idxs+=("${idxs[$j]}")
      else
        wait "${pids[$j]}" 2>/dev/null
        collect "${idxs[$j]}"
        running=$(( running - 1 ))
      fi
    done
    pids=(${keep_pids[@]+"${keep_pids[@]}"}); idxs=(${keep_idxs[@]+"${keep_idxs[@]}"})
  done
  rm -rf "$out"
  return "$failed"
}

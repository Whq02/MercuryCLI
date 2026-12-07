#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
. scripts/lib/python3.sh
py=$(python3_door /usr/bin/python3) || { echo "ci-shard: no Python 3 runs on this host"; exit 78; }

IDX=${1:?shard index or 'darwin'}
TOTAL=${2:?shard total}
shift 2
CLASS=all
WITHOUT_CLASS=
ONLY_CLASS=
NAMED=
PLAN_ONLY=0
PLAN_TABLE=0
while [ $# -gt 0 ]; do
  case "$1" in
    (--class) CLASS=${2:?--class wants release|drives|all}; shift 2 ;;
    (--class=*) CLASS=${1#--class=}; shift ;;
    (--without-class) WITHOUT_CLASS=${2:?--without-class wants pure|cpu|pty|exclusive}; shift 2 ;;
    (--without-class=*) WITHOUT_CLASS=${1#--without-class=}; shift ;;
    (--only-class) ONLY_CLASS=${2:?--only-class wants pure|cpu|pty|exclusive}; shift 2 ;;
    (--only-class=*) ONLY_CLASS=${1#--only-class=}; shift ;;
    (--suites) NAMED=${2?--suites wants the suite names, space-separated}; shift 2 ;;
    (--suites=*) NAMED=${1#--suites=}; shift ;;
    (--plan-only) PLAN_ONLY=1; shift ;;
    (--plan-table) PLAN_ONLY=1; PLAN_TABLE=1; shift ;;
    (*) echo "ci-shard: unknown argument '$1' (usage: ci-shard.sh <idx|darwin> <total> [--class release|drives|all] [--without-class <suite class>|--only-class <suite class>] [--suites '<suite …>'] [--plan-only|--plan-table])" >&2; exit 2 ;;
  esac
done
case "$CLASS" in (release | drives | all) ;; (*) echo "ci-shard: --class wants release|drives|all (got '$CLASS')" >&2; exit 2 ;; esac
for _filter in "$WITHOUT_CLASS" "$ONLY_CLASS"; do
  case "$_filter" in ('' | pure | cpu | pty | exclusive) ;; (*) echo "ci-shard: --without-class and --only-class want pure|cpu|pty|exclusive (got '$_filter')" >&2; exit 2 ;; esac
done
if [ -n "$WITHOUT_CLASS" ] && [ -n "$ONLY_CLASS" ]; then
  echo "ci-shard: --without-class and --only-class split one plan into two halves; give one of them" >&2
  exit 2
fi
OUT="${MERCURY_CI_SHARD_OUT:-ci-gate-out}"
SUITES_DIR="${MERCURY_CI_SHARD_SUITES_DIR:-scripts}"
SEED_FILE="${MERCURY_CI_SHARD_SEED_FILE:-scripts/gate/duration-seed.tsv}"
CEILING_FILE="${MERCURY_CI_SHARD_CEILING_FILE:-scripts/gate/suite-ceilings.tsv}"
. scripts/gate/suite-grants.sh

export MERCURY_GATE_PREBUILT=1

BUDGET_K=2
BUDGET_FLOOR=${MERCURY_SUITE_TIMEOUT_FLOOR:-600}
case "$BUDGET_FLOOR" in ('' | *[!0-9]*) BUDGET_FLOOR=600 ;; esac
BUDGET_OVERRIDE=${MERCURY_SUITE_TIMEOUT:-}
case "$BUDGET_OVERRIDE" in (*[!0-9]*) BUDGET_OVERRIDE= ;; esac
seed_row() {
  sed -n "s/^$1	\([0-9][0-9]*\)$/\1/p" "$SEED_FILE" 2>/dev/null | head -1
}
CEILING_DEFAULT=${MERCURY_SUITE_CEILING:-900}
case "$CEILING_DEFAULT" in ('' | *[!0-9]*) CEILING_DEFAULT=900 ;; esac
RETRY_MAX=${MERCURY_CI_RETRY_MAX_SECS:-1200}
case "$RETRY_MAX" in ('' | *[!0-9]*) RETRY_MAX=1200 ;; esac
DRIVE_CEILING_K=2
seed_ceiling_of() {
  local s
  [ "$CLASS" = drives ] || { printf '0'; return; }
  s=$(seed_row "$1")
  printf '%s' $(( ${s:-0} * DRIVE_CEILING_K ))
}
ceiling_of() {
  local c s
  c=$(suite_grant "$1" "$CEILING_FILE")
  c=${c:-$CEILING_DEFAULT}
  s=$(seed_ceiling_of "$1")
  [ "$s" -gt "$c" ] && c=$s
  printf '%s' "$c"
}
budget_of() {
  local last b c
  c=$(ceiling_of "$1")
  if [ -n "$BUDGET_OVERRIDE" ]; then
    b=$BUDGET_OVERRIDE
  elif [ "$CLASS" = drives ]; then
    b=$c
  else
    last=$(seed_row "$1")
    b=$(( ${last:-0} * BUDGET_K ))
    [ "$b" -lt "$BUDGET_FLOOR" ] && b=$BUDGET_FLOOR
  fi
  [ "$b" -gt "$c" ] && b=$c
  printf '%s' "$b"
}
budget_note_of() {
  local c s
  c=$(ceiling_of "$1")
  [ "$(budget_of "$1")" -eq "$c" ] || return 0
  s=$(seed_ceiling_of "$1")
  if [ "$s" -eq "$c" ] && [ "$s" -gt 0 ]; then
    printf 'the %ss suite ceiling — %s × the %ss seeded wall, the hang law' "$c" "$DRIVE_CEILING_K" "$(seed_row "$1")"
  else
    printf 'the %ss suite ceiling — the hang law' "$c"
  fi
}

PLAN_OUT=$("$py" - "$IDX" "$TOTAL" "$SUITES_DIR" "$SEED_FILE" "$CLASS" "$WITHOUT_CLASS" "$ONLY_CLASS" "$NAMED" <<'PYEOF'
import glob, os, re, sys
sys.stdout.reconfigure(newline="")

idx, total = sys.argv[1], int(sys.argv[2])
suites_dir, seed_file, wanted = sys.argv[3], sys.argv[4], sys.argv[5]
without, only = sys.argv[6], sys.argv[7]
named = sys.argv[8].split()

CLASSES = {
    "release": {"pure", "cpu", "exclusive"},
    "drives": {"pty"},
    "all": {"pure", "cpu", "pty", "exclusive", "undeclared"},
}[wanted]

darwin = set()
try:
    for line in open("scripts/gate/ci-darwin-suites.txt"):
        line = line.split("#")[0].strip()
        if line:
            darwin.add(line)
except FileNotFoundError:
    pass

def class_of(runner):
    for line in open(runner, encoding="utf-8", errors="replace"):
        m = re.match(r"^# gate-class:\s*(\S+)", line)
        if m:
            return m.group(1) if m.group(1) in ("pure", "cpu", "pty", "exclusive") else "undeclared"
    return "undeclared"

runners = {os.path.basename(os.path.dirname(p)): p for p in glob.glob(f"{suites_dir}/*/run-all.sh")}
suites = sorted(runners)
classes = {d: class_of(runners[d]) for d in suites}
if wanted != "all":
    for d in suites:
        if classes[d] == "undeclared":
            print(f"ci-shard: UNCLASSED suite {d} falls outside every plan — declare '# gate-class: pure|cpu|pty|exclusive' in {runners[d]}", file=sys.stderr)
planned = [d for d in suites if classes[d] in CLASSES and classes[d] != without and (only == "" or classes[d] == only)]
if named:
    absent = sorted(set(named) - set(suites))
    outside = sorted(d for d in set(named) & set(suites) if d not in planned)
    if absent:
        print(f"ci-shard: --suites names {' '.join(absent)}, which no {suites_dir}/<suite>/run-all.sh holds", file=sys.stderr)
    if outside:
        print(f"ci-shard: --suites names {' '.join(outside)}, outside the {wanted} plan (class {', '.join(classes[d] for d in outside)})", file=sys.stderr)
    if absent or outside:
        sys.exit(2)
    planned = [d for d in planned if d in named]

if idx == "darwin":
    for dom in planned:
        if dom in darwin:
            print(dom)
    sys.exit(0)

dur = {}
try:
    for line in open(seed_file):
        parts = line.split("#")[0].split()
        if len(parts) == 2 and parts[1].isdigit():
            dur[parts[0]] = int(parts[1])
except FileNotFoundError:
    pass

pool = [d for d in planned if d not in darwin]
pool.sort(key=lambda d: (-dur.get(d, 30), d))
buckets = [[0, i, []] for i in range(int(total))]
for dom in pool:
    b = min(buckets, key=lambda x: (x[0], x[1]))
    b[0] += dur.get(dom, 30)
    b[2].append(dom)
for dom in buckets[int(idx)][2]:
    print(dom)
PYEOF
) || { echo "❌ shard plan FAILED (planner exited nonzero) — refusing to run an empty bucket as green"; exit 1; }
MINE=()
while IFS= read -r _dom; do
  [ -n "$_dom" ] && MINE+=("$_dom")
done <<<"$PLAN_OUT"

if [ "$PLAN_ONLY" -eq 1 ]; then
  for dom in ${MINE[@]+"${MINE[@]}"}; do
    if [ "$PLAN_TABLE" -eq 1 ]; then
      _seed=$(seed_row "$dom")
      printf '%s\t%s\t%s\t%s\n' "$dom" "${_seed:--}" "$(ceiling_of "$dom")" "$(budget_of "$dom")"
    else
      printf '%s\n' "$dom"
    fi
  done
  exit 0
fi

mkdir -p "$OUT"

shard_temp="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
shard_temp="${shard_temp%/}"
new_home() {
  mktemp -d "$shard_temp/mercury-proof-home.XXXXXX"
}
seed_home() {
  "${BUN:-$HOME/.bun/bin/bun}" run scripts/lib/firstRunSeed.ts "$1" "$(pwd)"
}
ambient_home="${MERCURY_CONFIG_DIR:-$(new_home)}"
export MERCURY_CONFIG_DIR="$ambient_home"
seed_home "$ambient_home"

dead_letter_dir=$(mktemp -d "$shard_temp/mercury-dead-letter.XXXXXX")
"$py" scripts/gate/dead-letter.py "$dead_letter_dir/port" &
dead_letter_pid=$!
shard_compile_cache=""
retry_home=""
end_suite_in_flight() {
  local child n
  for child in $(pgrep -P $$ 2>/dev/null); do
    [ "$child" = "$dead_letter_pid" ] && continue
    kill -TERM "$child" 2>/dev/null || continue
    n=0
    while kill -0 "$child" 2>/dev/null && [ "$n" -lt 100 ]; do sleep 0.1; n=$((n + 1)); done
  done
}
trap 'end_suite_in_flight; kill "$dead_letter_pid" 2>/dev/null; rm -rf "$dead_letter_dir" ${shard_compile_cache:+"$shard_compile_cache"} ${retry_home:+"$retry_home"}' EXIT
for _tick in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  [ -s "$dead_letter_dir/port" ] && break
  sleep 0.5
done
[ -s "$dead_letter_dir/port" ] || { echo "❌ the dead-letter box did not start (scripts/gate/dead-letter.py) — refusing to run a shard that could phone a real host"; exit 1; }
HERMETIC_DEAD_BASE="http://127.0.0.1:$(cat "$dead_letter_dir/port")"
export ANTHROPIC_BASE_URL="$HERMETIC_DEAD_BASE"
export MERCURY_ANTHROPIC_OAUTH_BASE="$HERMETIC_DEAD_BASE"
for _base in MERCURY_OPENAI_API_BASE MERCURY_OPENAI_AUTH_BASE MERCURY_OPENAI_CHATGPT_BASE \
  MERCURY_OPENROUTER_API_BASE MERCURY_OPENROUTER_AUTH_BASE \
  MERCURY_GEMINI_API_BASE MERCURY_GEMINI_OAUTH_AUTH_BASE MERCURY_GEMINI_OAUTH_TOKEN_BASE MERCURY_GEMINI_OAUTH_REVOKE_BASE \
  MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE MERCURY_GOOGLE_USERINFO_BASE MERCURY_ANTIGRAVITY_MANIFEST_BASE \
  MERCURY_MOONSHOT_API_BASE MERCURY_MOONSHOT_OAUTH_BASE MERCURY_MOONSHOT_CODING_BASE \
  MERCURY_ZAI_API_BASE MERCURY_DEEPSEEK_API_BASE MERCURY_XAI_API_BASE MERCURY_XAI_GROK_PROXY_BASE MERCURY_XAI_AUTH_BASE MERCURY_XAI_MANAGEMENT_API_BASE MERCURY_META_API_BASE MERCURY_MISTRAL_API_BASE MERCURY_JEV_BASE MERCURY_ZEN_API_BASE MERCURY_ZEN_GO_API_BASE MERCURY_MINIMAX_API_BASE MERCURY_TOGETHER_API_BASE MERCURY_COHERE_API_BASE MERCURY_GROQ_API_BASE MERCURY_MELIOUS_API_BASE MERCURY_ORCAROUTER_API_BASE MERCURY_CEREBRAS_API_BASE MERCURY_FIREWORKS_API_BASE MERCURY_QWEN_API_BASE MERCURY_DEVIN_API_BASE MERCURY_DEVIN_AUTH_BASE MERCURY_DEVIN_SERVER_BASE MERCURY_BEDROCK_API_BASE \
  MERCURY_HUGGINGFACE_API_BASE MERCURY_HUGGINGFACE_HUB_BASE MERCURY_HOST_HF_API_BASE MERCURY_NPM_REGISTRY_BASE \
  MERCURY_NOUS_API_BASE MERCURY_NOUS_PORTAL_BASE MERCURY_NOUS_CLIENT_SOURCE_BASE; do
  export "$_base=$HERMETIC_DEAD_BASE"
done
export MERCURY_UPDATE_API_BASE_URL="$HERMETIC_DEAD_BASE"

suite_class() {
  local c
  c=$(sed -n 's/^# gate-class:[[:space:]]*//p' "$SUITES_DIR/$1/run-all.sh" 2>/dev/null | head -1 | tr -d '[:space:]')
  case "$c" in (pure | cpu | pty | exclusive) printf '%s' "$c" ;; (*) printf 'undeclared' ;; esac
}
stuck_note() {
  grep -a -m1 -E 'UNFIRED-SENDS|UNDELIVERED-SENDS|first stuck:' "$1" 2>/dev/null | tr '\t' ' ' | cut -c1-240
}
second_look_plan() {
  LC_ALL=C sed -n 's/^.*── \(.*[^[:space:]]\)[[:space:]][[:space:]]*\([0-9][0-9]*\)s rc=\([0-9][0-9]*\)[[:space:]]*$/\3 \2 \1/p' "$1" 2>/dev/null | LC_ALL=C awk '
    { p = $0; sub(/^[0-9]+ [0-9]+ /, "", p); seen[p] = 1; took[p] += $2; if ($1 != 0) red[p] = 1 }
    END {
      for (p in seen) { if (p in red) { reds++; secs += took[p] } else greens++ }
      if (reds == 0 || greens == 0) exit
      print secs + 0
      for (p in seen) if (!(p in red)) print p
    }'
}

: >"$OUT/results.tsv"
: >"$OUT/notes.tsv"
FAILED=0
echo "shard $IDX/$TOTAL ($CLASS): ${#MINE[@]} suites — ${MINE[*]:-none}"
printf '  box: %s · %s cores\n' "$(uname -sm 2>/dev/null || echo unknown)" "$( (getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo '?') | head -1)"
if [ -z "${NODE_COMPILE_CACHE:-}" ]; then
  shard_compile_cache=$(mktemp -d "$shard_temp/mercury-node-compile-cache.XXXXXX")
  export NODE_COMPILE_CACHE="$shard_compile_cache"
fi
[ -f dist/mercury.mjs ] && node dist/mercury.mjs --version >/dev/null 2>&1 || true
box_line() {
  local mem='' procs
  [ -r /proc/meminfo ] && mem=$(awk '/MemAvailable/ {printf "%d MB free", $2/1024} /SwapFree/ {printf " · swap free %d MB", $2/1024}' /proc/meminfo)
  procs=$(ps -eo args= 2>/dev/null | grep -cE '(^|/)(bun|node)( |$)')
  printf '  box before %s: load %s · %s · %s bun/node processes\n' "$1" "$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg 2>/dev/null)" "${mem:-mem ?}" "$procs"
}
box_top() {
  local pid wchan state
  printf '      │ processes by memory after %s:\n' "$1"
  ps -eo pid,ppid,rss,etime,stat,args 2>/dev/null | grep -E 'bun|node|mercury' | grep -v 'grep -E' | sort -k3 -rn | head -12 | cut -c1-220 | sed 's/^/      │   /'
  for pid in $(ps -eo pid,args 2>/dev/null | grep -E 'bun|node' | grep -vE 'grep -E|dead-letter' | awk '{print $1}' | head -6); do
    [ -r "/proc/$pid/wchan" ] || continue
    wchan=$(cat "/proc/$pid/wchan" 2>/dev/null); state=$(awk '/^State:/ {print $2, $3}' "/proc/$pid/status" 2>/dev/null)
    printf '      │   pid %s waits in %s (%s) · open sockets: %s\n' "$pid" "${wchan:-?}" "${state:-?}" "$(ss -tanp 2>/dev/null | grep -c "pid=$pid,")"
    ss -tanp 2>/dev/null | grep "pid=$pid," | awk '{print $1, $4, $5}' | head -4 | sed 's/^/      │     /'
    [ -r "/proc/$pid/stack" ] && head -6 "/proc/$pid/stack" 2>/dev/null | sed 's/^/      │     stack /'
  done
}
for dom in ${MINE[@]+"${MINE[@]}"}; do
  cls=$(suite_class "$dom")
  box_line "$dom"
  bash scripts/gate/run-suite.sh "$SUITES_DIR/$dom/run-all.sh" "$(budget_of "$dom")" "$OUT" "$(budget_note_of "$dom")" fixed >/dev/null 2>&1
  rc=$(cat "$OUT/$dom.rc" 2>/dev/null || echo 1)
  secs=$(cat "$OUT/$dom.secs" 2>/dev/null || echo 0)
  case "$rc" in ('' | *[!0-9]*) rc=1 ;; esac
  case "$secs" in ('' | *[!0-9]*) secs=0 ;; esac
  retry_rc='-'; retry_secs='-'
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$dom" "$cls" "$rc" "$secs" "$retry_rc" "$retry_secs" >>"$OUT/results.tsv"
  hung=0
  [ "$rc" -ne 0 ] && [ -f "$OUT/$dom.hang" ] && hung=1
  retry_cost=$secs; leave_out=''
  if [ "$rc" -ne 0 ] && [ "$hung" -eq 0 ]; then
    plan=$(second_look_plan "$OUT/$dom.out")
    if [ -n "$plan" ]; then
      mkdir -p "$OUT/retry"
      retry_cost=${plan%%$'\n'*}
      leave_out="$OUT/retry/$dom.green"
      printf '%s\n' "${plan#*$'\n'}" >"$leave_out"
    fi
  fi
  if [ "$hung" -eq 1 ]; then
    printf '  ⛔ %-18s HANG — tree-killed at %ss; solo re-run SKIPPED (a timeout is not a flake)\n' "$dom" "$secs"
  elif [ "$rc" -ne 0 ] && [ "$retry_cost" -gt "$RETRY_MAX" ]; then
    printf '  ❌ %-18s RED (rc %s, %ss) — solo re-run SKIPPED (first attempt beyond the %ss retry budget; a long red on an uncontended runner is a verdict, not a flake)\n' "$dom" "$rc" "$secs" "$RETRY_MAX"
  elif [ "$rc" -ne 0 ]; then
    printf '  ⚠  %-18s RED (rc %s, %ss) — recorded solo re-run, once…\n' "$dom" "$rc" "$secs"
    mkdir -p "$OUT/retry"
    retry_home=$(new_home)
    seed_home "$retry_home"
    MERCURY_CONFIG_DIR="$retry_home" bash scripts/gate/run-suite.sh "$SUITES_DIR/$dom/run-all.sh" "$(budget_of "$dom")" "$OUT/retry" "$(budget_note_of "$dom")" fixed "$leave_out" >/dev/null 2>&1
    [ -n "$retry_home" ] && rm -rf "$retry_home"
    retry_home=""
    retry_rc=$(cat "$OUT/retry/$dom.rc" 2>/dev/null || echo 1)
    retry_secs=$(cat "$OUT/retry/$dom.secs" 2>/dev/null || echo 0)
    case "$retry_rc" in ('' | *[!0-9]*) retry_rc=1 ;; esac
    grep -v "^$dom	" "$OUT/results.tsv" >"$OUT/results.tsv.tmp"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$dom" "$cls" "$rc" "$secs" "$retry_rc" "$retry_secs" >>"$OUT/results.tsv.tmp"
    mv -f "$OUT/results.tsv.tmp" "$OUT/results.tsv"
  fi
  note=$(stuck_note "$OUT/$dom.out")
  if [ "$retry_rc" != '-' ]; then
    retry_note=$(stuck_note "$OUT/retry/$dom.out")
    if [ -n "$retry_note" ]; then note="retry: $retry_note"; elif [ -n "$note" ]; then note="attempt 1: $note"; fi
  fi
  [ -n "$note" ] && printf '%s\t%s\n' "$dom" "$note" >>"$OUT/notes.tsv"
  final_rc=$rc
  [ "$retry_rc" != '-' ] && final_rc=$retry_rc
  if [ "$final_rc" -eq 0 ]; then
    if [ "$rc" -ne 0 ]; then
      printf '  ✅ %-18s %3ss  (re-run GREEN — runner flake RECORDED)\n' "$dom" "$retry_secs"
      grep -nE '\[FAIL\]|FAIL:|✗|❌|FAILED|__SUITE_TIMEOUT|TIMEOUT|error:' "$OUT/$dom.out" 2>/dev/null \
        | head -60 | sed 's/^/      │ first-attempt failure row › /'
      sed 's/^/      │ /' "$OUT/$dom.out" 2>/dev/null | tail -40
    else
      printf '  ✅ %-18s %3ss\n' "$dom" "$secs"
      grep -a -m3 -E '\[SKIP' "$OUT/$dom.out" 2>/dev/null | cut -c1-200 | sed 's/^/      │ skip › /'
    fi
  else
    FAILED=1
    printf '  ❌ %-18s %3ss\n' "$dom" "$secs"
    box_top "$dom"
    [ -n "$note" ] && printf '      │ first stuck send › %s\n' "$note"
    sed 's/^/      │ /' "$OUT/$dom.out" 2>/dev/null
    if [ "$retry_rc" != '-' ]; then
      printf '  ❌ %-18s %3ss  (re-run still RED — genuine)\n' "$dom" "$retry_secs"
      sed 's/^/      │ /' "$OUT/retry/$dom.out" 2>/dev/null
    fi
  fi
done

"$py" scripts/gate/skip-census.py "$OUT" || echo "  skip census did not run (rc $?) — no skips.tsv beside results.tsv"

exit "$FAILED"

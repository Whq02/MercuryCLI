#!/usr/bin/env bash
set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
fail=0
pass() { echo "  [PASS] $1"; }
red() { echo "  [FAIL] $1${2:+ — $2}"; fail=1; }
check() { if [ "$2" = 0 ]; then pass "$1"; else red "$1" "${3:-}"; fi; }

case "$(uname -s)" in
  (MINGW* | MSYS* | CYGWIN*) native() { cygpath -m "$1"; }; posix() { cygpath -u "$1"; } ;;
  (*) native() { printf '%s' "$1"; }; posix() { printf '%s' "$1"; } ;;
esac
temp="${TMPDIR:-/tmp}"
scratch="$(mktemp -d "${temp%/}/suite-home-guard.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/home/.mercury" "$scratch/tmp" "$scratch/pinned" "$scratch/lib" "$scratch/gate"
bun="${BUN:-$HOME/.bun/bin/bun}"
guard="$root/scripts/lib/suite-env.sh"
if [ "${MERCURY_PROOF_POISON_GUARD:-}" = "1" ]; then
  grep -v '^  suite_home_guard "\$runner"$' "$guard" >"$scratch/lib/suite-env.sh"
  guard="$scratch/lib/suite-env.sh"
  for f in process-ledger.sh proofScratch.cjs proofBrowser.cjs python3.sh dead-letter-env.sh; do cp "$root/scripts/lib/$f" "$scratch/lib/$f"; done
  cp "$root/scripts/gate/dead-letter.py" "$scratch/gate/dead-letter.py"
fi
clean() { env -i PATH="$PATH" HOME="$scratch/home" TMPDIR="$scratch/tmp" TEMP="$scratch/tmp" TMP="$scratch/tmp" ${MERCURY_GATE_DEAD_LETTER:+MERCURY_GATE_DEAD_LETTER="$MERCURY_GATE_DEAD_LETTER"} "$@"; }
clean_profile() { clean USERPROFILE="$(native "$scratch/home")" "$@"; }
probe='. "$1" || exit 78; suite_env_guard "$2"; printf "%s\n" "${MERCURY_CONFIG_DIR:-}"; [ -d "${MERCURY_CONFIG_DIR:-/nonexistent}" ] && echo present; [ -f "${MERCURY_CONFIG_DIR:-/nonexistent}/.mercury.json" ] && echo seeded; grep -qF "\"$3\"" "${MERCURY_CONFIG_DIR:-/nonexistent}/.mercury.json" 2>/dev/null && echo trusts-root; printf "store=%s\n" "${MERCURY_CREDENTIAL_STORE:-}"'
probe_runner() {
  local r="$1"
  shift
  clean "$@" bash -c "$probe" _ "$guard" "$r" "$(native "$root")" >"$scratch/out" 2>"$scratch/err"
}
first() { local line; line="$(sed -n 1p "$scratch/out")"; [ -z "$line" ] || posix "$line"; }
under_temp() { case "$1" in "$scratch/tmp/"*) return 0 ;; *) return 1 ;; esac; }
under_own() { case "$1" in "$scratch/home/.mercury"|"$scratch/home/.mercury/"*) return 0 ;; *) return 1 ;; esac; }
own_empty() { [ -z "$(ls -A "$scratch/home/.mercury")" ]; }
real_tmp="$(cd "$scratch/tmp" && pwd -P)"
system_tmp="$(cd /tmp && pwd -P)"
scratch_home() {
  case "$1" in
    "$scratch/tmp"/mercury-proof-home-* | "$real_tmp"/mercury-proof-home-*) return 0 ;;
    "$scratch/tmp"/mercury-proof-run.??????/mercury-proof-home-* | "$real_tmp"/mercury-proof-run.??????/mercury-proof-home-*) return 0 ;;
    "$system_tmp"/mercury-proof-run.??????/mercury-proof-home-*) return 0 ;;
  esac
  return 1
}
run_root_gone() { case "$1" in */mercury-proof-run.??????/mercury-proof-home-*) [ ! -e "${1%/*}" ] ;; *) return 0 ;; esac; }
temp_empty() { [ -z "$(ls -A "$scratch/tmp")" ]; }
wards="$root/scripts/wards/run-all.sh"

echo "── every runner, the variable unset"
n=0; bad=""; kept=""; silent=""; store_bad=""
for r in "$root"/scripts/*/run-all.sh; do
  n=$((n + 1))
  name="${r#"$root"/scripts/}"; name="${name%/run-all.sh}"
  probe_runner "$r" BUN=/usr/bin/false; rc=$?
  home="$(first)"
  [ "$rc" = 0 ] || bad="$bad $name(rc=$rc)"
  case "$home" in "$scratch/tmp/mercury-suite-home-$name."??????) ;; *) bad="$bad $name" ;; esac
  grep -qx present "$scratch/out" || bad="$bad $name(absent)"
  grep -qx 'store=file' "$scratch/out" || store_bad="$store_bad $name"
  grep -q "^suite $name: " "$scratch/err" || silent="$silent $name"
  [ -n "$home" ] && [ -e "$home" ] && kept="$kept $name"
done
check "every runner's guard exports a fresh config home under the temp root, named for its suite ($n runners)" "$([ -z "$bad" ] && echo 0 || echo 1)" "$bad"
check "…pins the file-backed credential store beside it" "$([ -z "$store_bad" ] && echo 0 || echo 1)" "$store_bad"
check "…says so on one line naming the suite" "$([ -z "$silent" ] && echo 0 || echo 1)" "$silent"
check "…and removes it when the runner exits" "$([ -z "$kept" ] && echo 0 || echo 1)" "$kept"
check "…with nothing under \$HOME/.mercury" "$(own_empty && echo 0 || echo 1)" "$(ls -A "$scratch/home/.mercury" | tr '\n' ' ')"
check "the census read the whole estate ($n runners)" "$([ "$n" -gt 100 ] && echo 0 || echo 1)"

echo "── the scratch home is seeded through the one seeder"
probe_runner "$wards" BUN="$bun"; rc=$?
check "the wards runner's scratch home carries the first-run seed" "$([ "$rc" = 0 ] && grep -qx seeded "$scratch/out" && echo 0 || echo 1)" "rc=$rc $(cat "$scratch/out" "$scratch/err" | tr '\n' ' ')"
check "…trusting the checkout root" "$(grep -qx trusts-root "$scratch/out" && echo 0 || echo 1)"
check "…and the line says it was seeded" "$(grep -q 'seeded for ' "$scratch/err" && echo 0 || echo 1)" "$(cat "$scratch/err")"

echo "── the operator's own home is never a proof home"
for spelling in "$scratch/home/.mercury" "$scratch/home/.mercury/" "$scratch/home/.mercury/sessions"; do
  probe_runner "$wards" BUN=/usr/bin/false MERCURY_CONFIG_DIR="$spelling"; rc=$?
  home="$(first)"
  check "MERCURY_CONFIG_DIR=${spelling#"$scratch"} is replaced by a scratch home" "$([ "$rc" = 0 ] && under_temp "$home" && ! under_own "$home" && echo 0 || echo 1)" "rc=$rc home=$home"
  check "…and the line says the pin named the operator's own home" "$(grep -q "named the operator's own home" "$scratch/err" && echo 0 || echo 1)" "$(cat "$scratch/err")"
done
probe_runner "$wards" BUN=/usr/bin/false MERCURY_HOME="$scratch/home/.mercury"; rc=$?
home="$(first)"
check "MERCURY_HOME alone is no pin: the run still gets a scratch home" "$([ "$rc" = 0 ] && under_temp "$home" && echo 0 || echo 1)" "rc=$rc home=$home"
check "nothing was written under \$HOME/.mercury" "$(own_empty && echo 0 || echo 1)" "$(ls -A "$scratch/home/.mercury" | tr '\n' ' ')"

echo "── every store under the account's own home is the operator's, whatever HOME says"
account="$(env -u HOME bash -c 'printf %s ~')"
pin_probe='. "$1" || exit 78; suite_env_guard "$2"; printf "%s\n" "${MERCURY_CONFIG_DIR:-}"'
probe_pin() { clean BUN=/usr/bin/false MERCURY_CONFIG_DIR="$1" bash -c "$pin_probe" _ "$guard" "$wards" >"$scratch/out" 2>"$scratch/err"; }
shown() { case "$1" in "$account"*) printf "<the account's home>%s" "${1#"$account"}" ;; *) printf '%s' "${1#"$scratch"}" ;; esac; }
case "$(uname -s)" in
  (MINGW* | MSYS* | CYGWIN*) "$bun" -e "require('fs').symlinkSync(process.argv[1], process.argv[2], 'junction')" "$account/.mercury2" "$scratch/to-a-profile" ;;
  (*) ln -s "$account/.mercury2" "$scratch/to-a-profile" ;;
esac
for spelling in "$account/.mercury" "$account/.mercury2" "$account/.mercury2/sessions" "$account/absent/../.MERCURY2" "$scratch/to-a-profile"; do
  probe_pin "$spelling"; rc=$?
  home="$(first)"
  check "MERCURY_CONFIG_DIR=$(shown "$spelling") is replaced by a scratch home" "$([ "$rc" = 0 ] && under_temp "$home" && echo 0 || echo 1)" "rc=$rc home=$(shown "$home"); suite_home_guard in scripts/lib/suite-env.sh asks the system for the account's home and takes every name there that begins .mercury, the pin as given and then its physical path"
done
for spelling in "$scratch/home/.mercury2" "$account/mercury2"; do
  probe_pin "$spelling"; rc=$?
  check "MERCURY_CONFIG_DIR=$(shown "$spelling") is kept: a store beside a stand-in HOME's own, or a name that does not begin .mercury, is not the operator's" "$([ "$rc" = 0 ] && [ "$(first)" = "$spelling" ] && echo 0 || echo 1)" "rc=$rc home=$(shown "$(first)")"
done

echo "── a pinned scratch home is kept as it is"
probe_runner "$wards" BUN=/usr/bin/false MERCURY_CONFIG_DIR="$scratch/pinned"; rc=$?
check "the pinned home is exported unchanged" "$([ "$rc" = 0 ] && [ "$(first)" = "$scratch/pinned" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
check "…the guard prints nothing" "$([ ! -s "$scratch/err" ] && echo 0 || echo 1)" "$(cat "$scratch/err")"
check "…the credential store is left as it was" "$(grep -qx 'store=' "$scratch/out" && echo 0 || echo 1)" "$(grep '^store=' "$scratch/out")"
check "…and no scratch home was made" "$(temp_empty && echo 0 || echo 1)" "$(ls -A "$scratch/tmp" | tr '\n' ' ')"

echo "── the refusal and the escape are unchanged"
probe_runner "$wards" BUN=/usr/bin/false MERCURY_SEATS=2; rc=$?
check "a foreign value still refuses the runner with exit 78" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc"
check "…and the refused run leaves no scratch home behind" "$(temp_empty && echo 0 || echo 1)" "$(ls -A "$scratch/tmp" | tr '\n' ' ')"
probe_runner "$wards" BUN=/usr/bin/false MERCURY_SEATS=2 MERCURY_SUITE_ENV=any; rc=$?
home="$(first)"
check "MERCURY_SUITE_ENV=any runs the suite and still gets a scratch home" "$([ "$rc" = 0 ] && under_temp "$home" && echo 0 || echo 1)" "rc=$rc home=$home"

echo "── a real runner, whole"
clean BUN="$bun" bash "$wards" >"$scratch/wards.log" 2>&1; rc=$?
check "scripts/wards/run-all.sh runs green with no home pinned" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $(grep -aE '\[FAIL\]|rc=[1-9]' "$scratch/wards.log" | head -6 | cut -c1-300 | tr '\n' ' ') $(tail -3 "$scratch/wards.log" | tr '\n' ' ')"
check "…its scratch home was announced" "$(grep -q '^suite wards: ' "$scratch/wards.log" && echo 0 || echo 1)"
check "…removed at its exit" "$([ -z "$(ls -d "$scratch"/tmp/mercury-suite-home-wards.* 2>/dev/null)" ] && echo 0 || echo 1)" "$(ls -A "$scratch/tmp" | tr '\n' ' ')"
check "…and nothing under \$HOME/.mercury" "$(own_empty && echo 0 || echo 1)" "$(ls -A "$scratch/home/.mercury" | tr '\n' ' ')"

echo "── the single-proof road: the shared capture driver pins a home at import"
printf "import '%s/scripts/lib/captureDriver.ts'\nconsole.log(process.env.MERCURY_CONFIG_DIR ?? '')\nconsole.log(process.env.MERCURY_CREDENTIAL_STORE ?? '')\n" "$(native "$root")" >"$scratch/belt.ts"
belt() { (cd "$root" && clean_profile "$@" "$bun" run "$scratch/belt.ts" >"$scratch/out" 2>"$scratch/err"); }
belt; rc=$?
home="$(first)"
check "a proof with no home pinned gets a scratch home under the temp root" "$([ "$rc" = 0 ] && under_temp "$home" && echo 0 || echo 1)" "rc=$rc home=$home $(cat "$scratch/err" | tr '\n' ' ')"
check "…with the file-backed credential store" "$([ "$(sed -n 2p "$scratch/out")" = file ] && echo 0 || echo 1)"
check "…removed at exit" "$([ -n "$home" ] && [ ! -e "$home" ] && echo 0 || echo 1)"
belt MERCURY_CONFIG_DIR="$scratch/home/.mercury"; rc=$?
home="$(first)"
check "a proof pinned to the operator's own home is moved to a scratch home" "$([ "$rc" = 0 ] && under_temp "$home" && ! under_own "$home" && echo 0 || echo 1)" "rc=$rc home=$home"
belt MERCURY_CONFIG_DIR="$scratch/pinned"; rc=$?
check "a proof pinned to a scratch home keeps it" "$([ "$rc" = 0 ] && [ "$(first)" = "$scratch/pinned" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
check "nothing under \$HOME/.mercury after the single-proof road" "$(own_empty && echo 0 || echo 1)" "$(ls -A "$scratch/home/.mercury" | tr '\n' ' ')"

echo "── a runner with its own EXIT trap chains the guard's cleanup"
trap_chained() { ! grep -q 'trap .* EXIT' "$1" || grep -q suite_home_cleanup "$1"; }
unchained=""
for r in "$root"/scripts/*/run-all.sh; do
  name="${r#"$root"/scripts/}"; name="${name%/run-all.sh}"
  trap_chained "$r" || unchained="$unchained $name"
done
check "every runner that sets its own EXIT trap chains suite_home_cleanup" "$([ -z "$unchained" ] && echo 0 || echo 1)" "$unchained"
printf '#!/usr/bin/env bash\nset -u\n. "%s" || exit 78; suite_env_guard "$0"\nown="$(mktemp -d "$TMPDIR/own.XXXXXX")"\ntrap %s EXIT\nprintf "%%s\\n" "$MERCURY_CONFIG_DIR"\n' "$guard" "'rm -rf \"\$own\"; suite_home_cleanup'" >"$scratch/chained.sh"
printf '#!/usr/bin/env bash\nset -u\n. "%s" || exit 78; suite_env_guard "$0"\nown="$(mktemp -d "$TMPDIR/own.XXXXXX")"\ntrap %s EXIT\nprintf "%%s\\n%%s\\n" "$MERCURY_CONFIG_DIR" "$MERCURY_SUITE_TMPDIR"\n' "$guard" "'rm -rf \"\$own\"'" >"$scratch/unchained.sh"
home="$(clean BUN=/usr/bin/false bash "$scratch/chained.sh" 2>/dev/null)"
check "a runner's own trap chained with suite_home_cleanup still removes the scratch home" "$([ -n "$home" ] && [ ! -e "$home" ] && echo 0 || echo 1)" "home=$home"
left="$(clean BUN=/usr/bin/false bash "$scratch/unchained.sh" 2>/dev/null)"
home="$(printf '%s\n' "$left" | sed -n 1p)"
run_root="$(printf '%s\n' "$left" | sed -n 2p)"
check "an unchained trap would leave it, and the census reads that runner as unchained" "$([ -n "$home" ] && [ -e "$home" ] && ! trap_chained "$scratch/unchained.sh" && echo 0 || echo 1)" "home=$home"
rm -rf "$home"
case "$run_root" in (*/mercury-proof-run.??????) rm -rf "$run_root" ;; esac

echo "── the single-proof road: the bunfig preload"
check "bunfig.toml names the proof guard first, then the proof-home preload" "$(grep -qx 'preload = \["./scripts/lib/proofGuard.cjs", "./scripts/lib/proofHomePreload.ts"\]' "$root/bunfig.toml" && echo 0 || echo 1)"
from_root() { (cd "$root" && clean_profile "$@" >"$scratch/out" 2>"$scratch/err"); }
from_root "$bun" scripts/lib/proofHomePreload.ts; rc=$?
home="$(first)"
check "a scripts/ entry with no home pinned sees a scratch home under the temp root (or in a run root under the system temp root, where the caller's root is too long for the daemon socket)" "$([ "$rc" = 0 ] && scratch_home "$home" && echo 0 || echo 1)" "rc=$rc home=$home $(tr '\n' ' ' <"$scratch/err")"
check "…removed at exit" "$([ -n "$home" ] && [ ! -e "$home" ] && echo 0 || echo 1)"
check "…and the run root it stood in goes with it" "$(run_root_gone "$home" && echo 0 || echo 1)" "home=$home"
from_root MERCURY_CONFIG_DIR="$scratch/home/.mercury" "$bun" scripts/lib/proofHomePreload.ts; rc=$?
home="$(first)"
check "a scripts/ entry pinned to the operator's own home is moved to a scratch home" "$([ "$rc" = 0 ] && scratch_home "$home" && ! under_own "$home" && echo 0 || echo 1)" "rc=$rc home=$home"
from_root MERCURY_CONFIG_DIR="$scratch/pinned" "$bun" scripts/lib/proofHomePreload.ts; rc=$?
check "a scripts/ entry pinned to a scratch home keeps it" "$([ "$rc" = 0 ] && [ "$(first)" = "$scratch/pinned" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
printf "console.log(process.env.MERCURY_CONFIG_DIR ?? '')\n" >"$scratch/outside.ts"
from_root "$bun" "$scratch/outside.ts"; rc=$?
check "an entry outside scripts/ sees no home pinned" "$([ "$rc" = 0 ] && [ -z "$(first)" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
from_root "$bun" -e "import('./src/platform/environment/envUtils.ts').then(m => console.log(m.getMercuryHome()))"; rc=$?
check "the product's own resolver, loaded outside scripts/, still answers the default home" "$([ "$rc" = 0 ] && [ "$(first)" = "$scratch/home/.mercury" ] && echo 0 || echo 1)" "rc=$rc home=$(first) $(head -c 200 "$scratch/err")"
estate="$scratch/estate"
mkdir -p "$estate/scripts/lib" "$estate/scripts/vendor" "$estate/scripts/gate" "$estate/src"
for f in proofHomePreload.ts loginDriverGuard.ts proofHome.ts removeScratch.ts firstRunSeed.ts proofGuard.cjs proofScratch.cjs proofBrowser.cjs; do cp "$root/scripts/lib/$f" "$estate/scripts/lib/$f"; done
cp "$root/bunfig.toml" "$estate/bunfig.toml"
for e in scripts/gate/prove-x.ts scripts/vendor/fetch-x.ts build.ts src/y.ts; do printf "console.log(process.env.MERCURY_CONFIG_DIR ?? '')\n" >"$estate/$e"; done
in_estate() { (cd "$estate" && clean_profile "$bun" "$1" >"$scratch/out" 2>"$scratch/err"); }
in_estate scripts/gate/prove-x.ts; rc=$?
check "in an estate: a proof under scripts/ takes a scratch home" "$([ "$rc" = 0 ] && under_temp "$(first)" && echo 0 || echo 1)" "rc=$rc home=$(first) $(tr '\n' ' ' <"$scratch/err")"
in_estate scripts/vendor/fetch-x.ts; rc=$?
check "…a setup script under scripts/vendor/ is untouched" "$([ "$rc" = 0 ] && [ -z "$(first)" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
in_estate build.ts; rc=$?
check "…build.ts is untouched" "$([ "$rc" = 0 ] && [ -z "$(first)" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
in_estate src/y.ts; rc=$?
check "…a src/ entry is untouched" "$([ "$rc" = 0 ] && [ -z "$(first)" ] && echo 0 || echo 1)" "rc=$rc home=$(first)"
check "nothing under \$HOME/.mercury after the preload road" "$(own_empty && echo 0 || echo 1)" "$(ls -A "$scratch/home/.mercury" | tr '\n' ' ')"

echo "── a child environment built by stripping MERCURY_* names its own scratch config home"
strips_home() {
  grep -qE 'Object\.(entries|keys)\(process\.env\)' "$1" || return 1
  grep -qE "(![[:space:]]*[A-Za-z_]+\.startsWith\(['\"]MERCURY_['\"]\))|(/\^MERCURY_/[a-z]*\.test\([^)]*\)\)?[^;]*(continue|delete|return false))|(startsWith\(['\"]MERCURY_['\"]\)[^;]*(continue|delete|return false))" "$1" || return 1
  ! grep -qE "MERCURY_CONFIG_DIR[[:space:]]*[:=]|'MERCURY_CONFIG_DIR'|\"MERCURY_CONFIG_DIR\"" "$1"
}
mkdir -p "$scratch/census"
printf '%s\n' "for (const [key, value] of Object.entries(process.env)) {" "  if (/^MERCURY_/i.test(key)) continue" "  env[key] = value" "}" "spawn('node', [dist], { env })" >"$scratch/census/strips-without-home.ts"
printf '%s\n' "for (const [key, value] of Object.entries(process.env)) {" "  if (/^MERCURY_/i.test(key)) continue" "  env[key] = value" "}" "env.MERCURY_CONFIG_DIR = home" >"$scratch/census/strips-with-home.ts"
printf '%s\n' "const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('MERCURY_')))" "spawn('node', [dist], { env: { ...clean, MERCURY_CONFIG_DIR: home } })" >"$scratch/census/filters-with-home.ts"
printf '%s\n' "for (const [k, v] of Object.entries(process.env)) {" "  if (k === 'PATH' || k.startsWith('MERCURY_')) env[k] = v" "}" >"$scratch/census/keeps.ts"
check "the census reads a child env that strips MERCURY_* and names no config home as homeless" "$(strips_home "$scratch/census/strips-without-home.ts" && echo 0 || echo 1)"
check "…one that sets MERCURY_CONFIG_DIR on the child env as kept" "$(strips_home "$scratch/census/strips-with-home.ts" && echo 1 || echo 0)"
check "…a filtered spread that sets it as kept" "$(strips_home "$scratch/census/filters-with-home.ts" && echo 1 || echo 0)"
check "…and a keep-list that carries MERCURY_* through as not a strip" "$(strips_home "$scratch/census/keeps.ts" && echo 1 || echo 0)"
homeless=""
while IFS= read -r f; do
  strips_home "$f" && homeless="$homeless ${f#"$root"/}"
done < <(find "$root/scripts" -type f \( -name '*.ts' -o -name '*.mjs' -o -name '*.js' \) -not -path '*/corpus/*' -not -path '*/node_modules/*' | sort)
check "every script under scripts/ that strips MERCURY_* from a child environment it builds names MERCURY_CONFIG_DIR on that environment (a stripped child boots on the operator's own home)" "$([ -z "$homeless" ] && echo 0 || echo 1)" "$homeless"

if [ "$fail" = 0 ]; then echo "  ALL PASS"; else echo "  FAILED"; fi
exit "$fail"

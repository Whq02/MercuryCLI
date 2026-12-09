#!/usr/bin/env bash
set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
fail=0
pass() { echo "  [PASS] $1"; }
red() { echo "  [FAIL] $1${2:+ — $2}"; fail=1; }
check() { if [ "$2" = 0 ]; then pass "$1"; else red "$1" "${3:-}"; fi; }

scratch="$(mktemp -d "${TMPDIR:-/tmp}/suite-env-guard.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/scripts/lib" "$scratch/scripts/gate" "$scratch/scripts/synth" "$scratch/home"
for f in suite-env.sh process-ledger.sh proofScratch.cjs proofBrowser.cjs python3.sh dead-letter-env.sh; do cp "$root/scripts/lib/$f" "$scratch/scripts/lib/$f"; done
cp "$root/scripts/gate/dead-letter.py" "$scratch/scripts/gate/dead-letter.py"
if [ "${MERCURY_PROOF_POISON_GUARD:-}" = "1" ]; then
  sed -i.bak 's/^  \[ "${MERCURY_SUITE_ENV:-}" = "any" \] && return 0$/  return 0/' "$scratch/scripts/lib/suite-env.sh" && rm -f "$scratch/scripts/lib/suite-env.sh.bak"
fi
cat >"$scratch/scripts/synth/run-all.sh" <<'EOF'
#!/usr/bin/env bash
# gate-class: pure
# gate-env: MERCURY_SYNTH_KNOB
set -u
. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"
echo "SYNTH RAN"
EOF
printf '# MERCURY_SYNTH_KNOB MERCURY_SEATS MERCURY_GODOT_TOOLS\n' >"$scratch/scripts/synth/prove-knob.sh"
runner="$scratch/scripts/synth/run-all.sh"
clean() { env -i PATH="$PATH" HOME="$scratch/home" "$@"; }

echo "── the synthetic runner"
out="$(clean MERCURY_SEATS=2 MERCURY_GODOT_TOOLS=1 MERCURY_OAUTH_TOKEN=fixture-do-not-disclose bash "$runner" 2>&1)"; rc=$?
check "a foreign value refuses the runner with exit 78" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc"
check "…naming every foreign variable without its value" "$(case "$out" in *"MERCURY_GODOT_TOOLS"*"MERCURY_OAUTH_TOKEN"*"MERCURY_SEATS"*) echo 0;; *) echo 1;; esac)" "$out"
check "…never disclosing credential values" "$(case "$out" in *fixture-do-not-disclose*) echo 1;; *) echo 0;; esac)"
check "…before any proof ran" "$(case "$out" in *"SYNTH RAN"*) echo 1;; *) echo 0;; esac)"
check "…and the line says how to run deliberately" "$(case "$out" in *"MERCURY_SUITE_ENV=any"*) echo 0;; *) echo 1;; esac)"

out="$(clean MERCURY_CONFIG_DIR="$scratch/home" MERCURY_HOME="$scratch/home" MERCURY_CREDENTIAL_STORE=file MERCURY_GATE_PREBUILT=1 MERCURY_GATE_CORES=2 MERCURY_SUITE_TIMEOUT=3000 MERCURY_CI_SHARD_OUT="$scratch/out" MERCURY_VSHOT_BUDGET_SCALE=3 MERCURY_OPENAI_API_BASE=http://127.0.0.1:1 MERCURY_ANTHROPIC_OAUTH_BASE=http://127.0.0.1:1 MERCURY_UPDATE_API_BASE_URL=http://127.0.0.1:1 MERCURY_DAEMON_DIR="$scratch/home" bash "$runner" 2>&1)"; rc=$?
check "the pool's own environment line runs the suite" "$([ "$rc" = 0 ] && case "$out" in *"SYNTH RAN"*) echo 0;; *) echo 1;; esac || echo 1)" "rc=$rc $out"

out="$(clean MERCURY_AGY_PATH=none bash "$runner" 2>&1)"; rc=$?
check "a nested suite accepts the proof preload's no-agy value" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $out"
for pin in MERCURY_AGY_PATH=/fixture/agy MERCURY_AGY_LAUNCH_ROOTS=/fixture/roots; do
  out="$(clean "$pin" bash "$runner" 2>&1)"; rc=$?
  check "an undeclared ${pin%%=*} cannot supply executable search paths to a suite" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"
done

mkdir -p "$scratch/unit"
clean MERCURY_CONFIG_DIR="$scratch/home" MERCURY_HOME="$scratch/home" MERCURY_CREDENTIAL_STORE=file bash "$root/scripts/gate/run-suite.sh" "$runner" 60 "$scratch/unit" >/dev/null 2>&1; rc=$?
out="$(cat "$scratch/unit/synth.out" 2>/dev/null)"
check "a suite run through the suite unit (run-suite.sh, the pool's and the drives' road) starts and runs its first proof — the unit's own process-ledger stamp is admitted as the runner's own" "$([ "$rc" = 0 ] && case "$out" in *"SYNTH RAN"*) echo 0;; *) echo 1;; esac || echo 1)" "rc=$rc $out"
check "…and the ledger stamp alone never widens the guard: a foreign value beside it still refuses" "$(clean MERCURY_PROCESS_LEDGER_DIR="$scratch/unit" MERCURY_SEATS=2 bash "$runner" >/dev/null 2>&1; [ "$?" = 78 ] && echo 0 || echo 1)"

out="$(clean MERCURY_SYNTH_KNOB=1 bash "$runner" 2>&1)"; rc=$?
check "an explicitly declared input runs the suite" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $out"

out="$(clean MERCURY_SEATS=2 MERCURY_GODOT_TOOLS=1 bash "$runner" 2>&1)"; rc=$?
check "a proof merely naming stamps does not exempt them" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"
check "both mentioned stamps are named in the refusal" "$(case "$out" in *MERCURY_GODOT_TOOLS*MERCURY_SEATS*) echo 0;; *) echo 1;; esac)" "$out"
out="$(clean MERCURY_SYNTH_KNOB_EXTRA=1 bash "$runner" 2>&1)"; rc=$?
check "a declaration matches a complete name, not a prefix" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"

for suite in bash gate substrate headless staleness core-runtime; do
  out="$(clean MERCURY_SEATS=2 MERCURY_GODOT_TOOLS=1 bash -c '. "$1"; suite_env_guard "$2"' _ "$root/scripts/lib/suite-env.sh" "$root/scripts/$suite/run-all.sh" 2>&1)"; rc=$?
  check "$suite refuses stamps mentioned in its proofs" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"
done

printf '# gate-env: MERCURY_BODY_ONLY\n' >>"$runner"
out="$(clean MERCURY_BODY_ONLY=1 bash "$runner" 2>&1)"; rc=$?
check "a declaration after executable code cannot authorize an input" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"
printf '#!/usr/bin/env bash\n# gate-env: MERCURY_*\n' >"$scratch/scripts/synth/invalid.sh"
out="$(clean bash -c '. "$1"; suite_env_guard "$2"' _ "$root/scripts/lib/suite-env.sh" "$scratch/scripts/synth/invalid.sh" 2>&1)"; rc=$?
check "wildcard declarations refuse rather than widening inheritance" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"
out="$(clean MERCURY_SHELL_ENGINE=system bash -c '. "$1"; suite_env_guard "$2"' _ "$root/scripts/lib/suite-env.sh" "$root/scripts/bash/run-all.sh" 2>&1)"; rc=$?
check "the Bash runner explicitly admits its engine selection" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $out"

out="$(clean MERCURY_SEATS=2 MERCURY_SUITE_ENV=any bash "$runner" 2>&1)"; rc=$?
check "MERCURY_SUITE_ENV=any runs the suite deliberately under a foreign value" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $out"

out="$(clean bash "$runner" 2>&1)"; rc=$?
check "an environment with no MERCURY_* at all runs" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $out"

echo "── a real runner"
out="$(clean MERCURY_SEATS=2 bash "$root/scripts/substrate/run-all.sh" 2>&1)"; rc=$?
check "scripts/substrate/run-all.sh refuses MERCURY_SEATS=2 at once (exit 78)" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc"
check "…naming it" "$(case "$out" in *"MERCURY_SEATS"*) echo 0;; *) echo 1;; esac)" "$out"

echo "── routed proof inputs"
routed="$root/scripts/switchboard-4-drives"
check "the routed runner owns the reactivation proof" "$(grep -qxF 'prove-reactivate-drive.ts' "$routed/members.txt" && echo 0 || echo 1)"
for input in MERCURY_REACTIVATE_CAPTURE_DIR MERCURY_REACTIVATE_DRIVE_MODEL MERCURY_REACTIVATE_KEEP; do
  out="$(clean "$input=$scratch" bash -c '. "$1"; suite_env_guard "$2"' _ "$root/scripts/lib/suite-env.sh" "$routed/run-all.sh" 2>&1)"; rc=$?
  check "the executing runner admits $input" "$([ "$rc" = 0 ] && echo 0 || echo 1)" "rc=$rc $out"
done
out="$(clean MERCURY_REACTIVATE_KEEP=1 MERCURY_SEATS=2 MERCURY_GODOT_TOOLS=1 bash -c '. "$1"; suite_env_guard "$2"' _ "$root/scripts/lib/suite-env.sh" "$routed/run-all.sh" 2>&1)"; rc=$?
check "routed declarations do not admit session stamps" "$([ "$rc" = 78 ] && echo 0 || echo 1)" "rc=$rc $out"

echo "── the no-browser pin"
out="$(clean MERCURY_SYNTH_KNOB=1 bash -c '. "$1"; suite_env_guard "$2" >/dev/null; printf %s "$BROWSER"' _ "$scratch/scripts/lib/suite-env.sh" "$runner" 2>/dev/null)"; rc=$?
check "a runner with no BROWSER of its own opens nothing: the guard exports BROWSER=/usr/bin/true" "$([ "$rc" = 0 ] && [ "$out" = /usr/bin/true ] && echo 0 || echo 1)" "rc=$rc BROWSER=$out"
out="$(clean MERCURY_SYNTH_KNOB=1 BROWSER=/opt/own-browser bash -c '. "$1"; suite_env_guard "$2" >/dev/null; printf %s "$BROWSER"' _ "$scratch/scripts/lib/suite-env.sh" "$runner" 2>/dev/null)"; rc=$?
check "…and never overrides an explicit BROWSER" "$([ "$rc" = 0 ] && [ "$out" = /opt/own-browser ] && echo 0 || echo 1)" "rc=$rc BROWSER=$out"

echo "── the Node pin"
mkdir -p "$scratch/pin-check/scripts/lib" "$scratch/pin-check/scripts/synth" "$scratch/pin-check/wrong-bin"
for f in suite-env.sh process-ledger.sh proofScratch.cjs proofBrowser.cjs python3.sh dead-letter-env.sh; do cp "$root/scripts/lib/$f" "$scratch/pin-check/scripts/lib/$f"; done
cp "$runner" "$scratch/pin-check/scripts/synth/run-all.sh"
printf '{}\n' >"$scratch/pin-check/package.json"
out="$(clean bash "$scratch/pin-check/scripts/synth/run-all.sh" 2>&1)"; rc=$?
check "a checkout with package.json and no .node-version refuses with exit 78" "$([ "$rc" = 78 ] && case "$out" in *".node-version"*) echo 0;; *) echo 1;; esac || echo 1)" "rc=$rc $out"
cp "$root/.node-version" "$scratch/pin-check/.node-version"
printf '#!/bin/sh\necho v24.22.1\n' >"$scratch/pin-check/wrong-bin/node"
chmod +x "$scratch/pin-check/wrong-bin/node"
out="$(env -i PATH="$scratch/pin-check/wrong-bin:$PATH" HOME="$scratch/home" MERCURY_SUITE_ENV=any bash "$scratch/pin-check/scripts/synth/run-all.sh" 2>&1)"; rc=$?
check "a pinned checkout refuses the wrong Node even under MERCURY_SUITE_ENV=any" "$([ "$rc" = 78 ] && case "$out" in *"v24.22.1"*) echo 0;; *) echo 1;; esac || echo 1)" "rc=$rc $out"

echo "── the census"
missing=""
for r in "$root"/scripts/*/run-all.sh; do
  if ! awk 'found && /^\. "\$\(dirname "\$0"\)\/\.\.\/lib\/suite-env\.sh" \|\| exit 78; suite_env_guard "\$0"$/ {ok=1; exit} /^set -/ {found=1; next} found {exit} END {exit !ok}' "$r"; then
    missing="$missing ${r#"$root"/}"
  fi
done
check "every scripts/*/run-all.sh sources the guard right after its set line" "$([ -z "$missing" ] && echo 0 || echo 1)" "$missing"
n=$(ls "$root"/scripts/*/run-all.sh | wc -l | tr -d ' ')
check "the census read the whole estate ($n runners)" "$([ "$n" -gt 100 ] && echo 0 || echo 1)"

if [ "$fail" = 0 ]; then echo "  ALL PASS"; else echo "  FAILED"; fi
exit "$fail"

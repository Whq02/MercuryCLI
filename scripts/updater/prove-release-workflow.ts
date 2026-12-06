#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

const ROOT = join(import.meta.dir, '..', '..')
let failures = 0
const WORKFLOW_FAIL_HINT = 'this proof reads the workflow text: change the named file in .github/workflows/ (private-release.yml, windows-launcher.yml, windows-functional.yml or windows-ui.yml) or the script path it references, so the line this check looks for is present again'
const check = (name: string, cond: boolean, detail = ''): void => {
  const shown = cond ? '' : detail ? `${detail} | hint: ${WORKFLOW_FAIL_HINT}` : WORKFLOW_FAIL_HINT
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${shown ? ` — ${shown}` : ''}`)
  if (!cond) failures++
}

const WORKFLOWS = ['private-release.yml', 'windows-launcher.yml', 'windows-functional.yml', 'windows-ui.yml']

const REFERENCE = /(?<![\w./-])(scripts\/[A-Za-z0-9_./-]+|\.node-version|bun\.lock|build\.ts|package\.json)/g

const bunPins = new Map<string, string[]>()
for (const name of WORKFLOWS) {
  const path = join(ROOT, '.github', 'workflows', name)
  check(`${name} exists`, existsSync(path))
  if (!existsSync(path)) continue
  const text = readFileSync(path, 'utf8')
  const refs = new Set<string>()
  for (const m of text.matchAll(REFERENCE)) {
    const ref = m[1]!
    if (ref.includes('$')) continue
    refs.add(ref.replace(/[.,;:]+$/, ''))
  }
  const missing = [...refs].filter(r => !existsSync(join(ROOT, r)))
  check(`${name}: every path it references exists (${refs.size} refs)`, missing.length === 0, `missing: ${missing.join(', ')}`)
  const setupNode = [...text.matchAll(/uses: actions\/setup-node@[^\n]*\n((?:[ \t]+[^\n]*\n)*)/g)]
  const literalNode = setupNode.some(m => /\n[ \t]+node-version:/.test('\n' + (m[1] ?? '')))
  check(`${name}: setup-node selects the product Node through .node-version only`, setupNode.length > 0 && !literalNode && text.includes('node-version-file: .node-version'))
  bunPins.set(name, [...text.matchAll(/bun-version:\s*([\d.]+)/g)].map(m => m[1]!))
}

const allPins = [...bunPins.values()].flat()
const distinct = [...new Set(allPins)]
check('the four workflows pin exactly one bun version between them', allPins.length > 0 && distinct.length === 1, `pins: ${[...bunPins.entries()].map(([n, p]) => `${n}=${p.join('/') || '(none)'}`).join(' · ')}`)

const release = readFileSync(join(ROOT, '.github', 'workflows', 'private-release.yml'), 'utf8')
const suiteSteps = [...release.matchAll(/bash (scripts\/[A-Za-z0-9_-]+\/run-all\.sh)/g)].map(m => m[1]!)
check('private-release names at least the build + substrate suites', suiteSteps.includes('scripts/build/run-all.sh') && suiteSteps.includes('scripts/substrate/run-all.sh'), suiteSteps.join(', '))
check('every suite step in private-release resolves to a run-all.sh on disk', suiteSteps.every(s => existsSync(join(ROOT, s))), suiteSteps.filter(s => !existsSync(join(ROOT, s))).join(', '))
type Step = { name?: string; uses?: string; with?: Record<string, unknown>; run?: string; env?: Record<string, string> }
type Job = { needs?: string | string[]; if?: string; 'continue-on-error'?: boolean; outputs?: Record<string, string>; strategy?: { matrix?: { include?: Array<Record<string, string>> } }; steps?: Step[] }
const graph = parse(release) as { jobs: Record<string, Job> }
const needsOf = (job: string): string[] => [graph.jobs[job]?.needs ?? []].flat()
const upstream = (job: string, seen = new Set<string>()): Set<string> => {
  for (const need of needsOf(job)) if (!seen.has(need)) upstream(need, seen.add(need))
  return seen
}
const CORE_SUITES = ['build', 'build-identity', 'identity', 'prompt', 'substrate']
const runsSuite = (job: string, suite: string): boolean => (graph.jobs[job]?.steps ?? []).some(step => step.run?.includes(`bash scripts/${suite}/run-all.sh`) === true)
const coreJobs = Object.keys(graph.jobs).filter(job => CORE_SUITES.some(suite => runsSuite(job, suite)))
const coreJob = coreJobs[0] ?? ''
check(
  'the five core suites run in one job beside packaging: it needs verify, package does not wait for it, and the publish job needs it directly with no condition of its own',
  coreJobs.length === 1 && CORE_SUITES.every(suite => runsSuite(coreJob, suite)) && coreJob !== 'verify' && upstream(coreJob).has('verify') && !upstream('package').has(coreJob) && needsOf('release').includes(coreJob) && graph.jobs.release?.if === undefined,
  `jobs that run them: ${coreJobs.join(', ') || '(none)'}; package waits for ${[...upstream('package')].join(', ') || 'nothing'}; release needs ${needsOf('release').join(', ')}`,
)
const stepsRunning = (job: string, needle: string): Step[] => (graph.jobs[job]?.steps ?? []).filter(step => step.run?.includes(needle) === true)
const runnersOf = (job: string): string => JSON.stringify((graph.jobs[job]?.strategy?.matrix?.include ?? []).map(row => `${row.target} on ${row.os}`).sort())
const journeyJobs = Object.keys(graph.jobs).filter(job => job !== 'bridge-gate' && stepsRunning(job, 'scripts/updater/prove-update-journey.ts').length > 0)
const journeyJob = journeyJobs[0] ?? ''
const stampOf = (job: string): string | undefined => stepsRunning(job, 'bun run build.ts --target')[0]?.env?.MERCURY_BUILD_TIME
check(
  "the update journey runs in one job beside packaging, on each target's runner, on a bundle built with its package leg's build time; bridge-gate needs it and still runs the journey on the archive's bundle",
  journeyJobs.length === 1 && upstream(journeyJob).has('verify') && !upstream(journeyJob).has('package') && runnersOf(journeyJob) === runnersOf('bridge-gate') && runnersOf(journeyJob) !== '[]' && graph.jobs.verify?.outputs?.build_time !== undefined && stampOf('package') === '${{ needs.verify.outputs.build_time }}' && stampOf(journeyJob) === stampOf('package') && needsOf('bridge-gate').includes(journeyJob) && stepsRunning('bridge-gate', 'scripts/updater/prove-update-journey.ts').some(step => step.run?.includes('MERCURY_JOURNEY_DIST=') === true),
  `jobs that run it beside bridge-gate: ${journeyJobs.join(', ') || '(none)'}; package stamps ${stampOf('package') ?? 'nothing'}; bridge-gate needs ${needsOf('bridge-gate').join(', ')}`,
)
const probeJobs = Object.keys(graph.jobs).filter(job => (graph.jobs[job]?.steps ?? []).some(step => step.name === 'Read the legacy extractor on this runner'))
const probeJob = probeJobs[0] ?? ''
check(
  'the legacy-extractor probe runs in one job of its own after package, unable to fail the run, and no job waits for it',
  probeJobs.length === 1 && probeJob !== 'package' && upstream(probeJob).has('package') && graph.jobs[probeJob]?.['continue-on-error'] === true && Object.keys(graph.jobs).every(job => !upstream(job).has(probeJob)),
  `jobs that hold it: ${probeJobs.join(', ') || '(none)'}; jobs that wait for it: ${Object.keys(graph.jobs).filter(job => upstream(job).has(probeJob)).join(', ') || 'none'}`,
)
const archiveUploads = Object.values(graph.jobs).flatMap(job => job.steps ?? []).filter(step => step.uses?.startsWith('actions/upload-artifact@') === true && String(step.with?.name ?? '').startsWith('mercury-'))
check(
  'every upload of a signed archive keeps its artifact three days, so an archive of a tree whose later job goes red does not stand for the repository default',
  archiveUploads.length > 0 && archiveUploads.every(step => step.with?.['retention-days'] === 3),
  archiveUploads.map(step => `${String(step.with?.name)}: ${String(step.with?.['retention-days'] ?? 'the repository default')}`).join('; ') || 'no mercury-* upload',
)
check('private-release runs the packager for each target it publishes', release.includes('node scripts/release/package.mjs --target ${{ matrix.target }}'))
check('private-release runs the bridge gate (previous shipped reader consumes the candidate)', release.includes('scripts/updater/prove-release-bridge.ts'))
check('private-release checks hosted-verdict eligibility through the gate ledger', release.includes('scripts/gate/ledger.ts check'))
for (const f of ['scripts/vscode/build-vsix.sh', 'THIRD_PARTY_NOTICES.md', 'scripts/release/compat-floor.json', 'assets/splash/mercury-splash.mjs', 'assets/splash/splash-core.mjs', 'LICENSE.md', 'NOTICE', 'TRADEMARKS.md']) {
  check(`packager input exists: ${f}`, existsSync(join(ROOT, f)))
}

const packageJob = release.slice(release.indexOf('  package:\n'), release.indexOf('  bridge-gate:\n'))
const signingStep = packageJob.slice(packageJob.indexOf('- name: signing key'), packageJob.indexOf('- name: package + friend-path smoke'))
check('the dispatch input `unsigned` exists, boolean, default false', /unsigned:\n\s+description: [^\n]+\n\s+type: boolean\n\s+required: false\n\s+default: false/.test(release))
check('the package job reads the secret MERCURY_SIGNING_KEY into the signing step env only', signingStep.includes('MERCURY_SIGNING_KEY: ${{ secrets.MERCURY_SIGNING_KEY }}') && release.split('secrets.MERCURY_SIGNING_KEY').length === 2)
check('every line of the key is masked before anything else', signingStep.includes('echo "::add-mask::$line"'))
check('the key file is written under a 077 umask and chmod 600 in the runner temp', signingStep.includes('umask 077') && signingStep.includes('chmod 600 "$KEY_FILE"') && signingStep.includes('KEY_FILE="${RUNNER_TEMP//\\\\//}/mercury-signing.pem"'))
const keyUses = release.split('$MERCURY_SIGNING_KEY').length - 1
const tracesOn = release.split('\n').some(l => !l.trim().startsWith('#') && /\bset -x\b/.test(l))
check('nothing prints the key: no set -x, and the value is used only to test, mask and write the file', !tracesOn && keyUses === 3 && signingStep.includes('[ -n "$MERCURY_SIGNING_KEY" ]') && signingStep.includes('done <<< "$MERCURY_SIGNING_KEY"') && signingStep.includes(`printf '%s\\n' "$MERCURY_SIGNING_KEY" > "$KEY_FILE"`) && !release.includes('${MERCURY_SIGNING_KEY'), `uses: ${keyUses}`)
const keyFileConsumers = packageJob.split(/\n\s{6}- /).filter(step => step.includes('MERCURY_SIGNING_KEY_FILE:'))
check('the key file is named to the packaging step alone (a step output into its env, never GITHUB_ENV)', keyFileConsumers.length === 1 && keyFileConsumers[0]!.startsWith('name: package + friend-path smoke') && keyFileConsumers[0]!.includes('MERCURY_SIGNING_KEY_FILE: ${{ steps.signing.outputs.key_file }}') && !signingStep.includes('GITHUB_ENV') && !keyFileConsumers[0]!.includes('GITHUB_ENV'))
check('with the secret absent the job fails — unless the dispatch input unsigned was given', signingStep.includes('elif [ "$UNSIGNED_DECISION" = "true" ]; then') && signingStep.includes('UNSIGNED_DECISION: ${{ github.event.inputs.unsigned }}') && /else\n\s+echo "::error::[^\n]*MERCURY_SIGNING_KEY[^\n]*"\n\s+exit 1/.test(signingStep))
check('an unsigned decision runs the packager with --unsigned and expects the verdict unsigned', signingStep.includes('echo "packager_flags=--unsigned" >> "$GITHUB_OUTPUT"') && signingStep.includes('echo "expect=unsigned" >> "$GITHUB_OUTPUT"') && packageJob.includes('${{ steps.signing.outputs.packager_flags }}'))
check('the key present expects the verdict signed', signingStep.includes('echo "expect=signed" >> "$GITHUB_OUTPUT"'))
check('the archive is read back and verified at full depth before publish, named from the release-target owner, requiring the decided verdict', packageJob.includes('node scripts/release/verifyArchive.mjs --target ${{ matrix.target }} --expect ${{ steps.signing.outputs.expect }}'))
check('the key file is removed in an always() step', /- name: remove the signing key file\n\s+if: always\(\)\n\s+shell: bash\n\s+run: \|\n\s+rm -f "\$\{RUNNER_TEMP\/\/\\\\\/\/\}\/mercury-signing\.pem"/.test(packageJob))
const verifyJob = release.slice(release.indexOf('  verify:\n'), release.indexOf('  package:\n'))
check('the verify job checks the licence documents before packaging', verifyJob.includes('node scripts/release/releaseDocuments.mjs check'))
const releaseJob = release.slice(release.indexOf('  release:\n'))
check('the publish job says -unsigned in the notes when the archives are unsigned', releaseJob.includes('for f in assets/*-unsigned.tar.gz assets/*-unsigned.zip; do') && releaseJob.includes('UNSIGNED BUILD') && releaseJob.includes('printf \'%s\\n\\n\' "$PROVENANCE_NOTE"'))
check('the bridge gate drives the row\'s target and its prover finds an unsigned-by-decision twin itself', release.includes('bun run scripts/updater/prove-release-bridge.ts --target ${{ matrix.target }}') && readFileSync(join(ROOT, 'scripts/updater/prove-release-bridge.ts'), 'utf8').includes('unsignedArchiveName(candidateAsset)'))
check('the archive verifier and the documents owner exist', existsSync(join(ROOT, 'scripts/release/verifyArchive.mjs')) && existsSync(join(ROOT, 'scripts/release/releaseDocuments.mjs')))
check("each leg uploads its archive's own signature with the archive, so the bridge gate and the publish job get it from the leg that held the key", /name: mercury-\$\{\{ matrix\.target \}\}\n\s+path: \|\n\s+release-out\/\*\.tar\.gz\n\s+release-out\/\*\.zip\n\s+release-out\/\*\.sig\n/.test(packageJob))
check('the publish job reads no key and signs nothing: the secret stands in the package job alone', !releaseJob.includes('MERCURY_SIGNING_KEY') && !release.slice(release.indexOf('  bridge-gate:\n'), release.indexOf('  release:\n')).includes('MERCURY_SIGNING_KEY'))
check('the publish job stops when a signed archive has no signature beside it, and when no archive stands at all', /for f in assets\/mercury-\*\.tar\.gz assets\/mercury-\*\.zip; do\n\s+\[ -e "\$f" \] \|\| continue\n\s+ARCHIVES=\$\(\(ARCHIVES \+ 1\)\)\n\s+case "\$f" in \*-unsigned\.\*\) continue;; esac\n\s+if \[ ! -e "\$f\.sig" \]; then\n\s+echo "::error::[^\n]+"\n\s+exit 1/.test(releaseJob) && /if \[ "\$ARCHIVES" = 0 \]; then\n\s+echo "::error::[^\n]+"\n\s+exit 1/.test(releaseJob))
check('both release-create calls publish the signatures, gathered one by one into a list and handed over quoted', /SIGNATURES=\(\)\n\s+for f in assets\/mercury-\*\.sig; do\n\s+\[ -e "\$f" \] && SIGNATURES\+=\("\$f"\)\n\s+done/.test(releaseJob) && releaseJob.split('assets/mercury-*.tar.gz assets/mercury-*.zip assets/SHA256SUMS.txt "${SIGNATURES[@]}"\n').length === 3 && !releaseJob.includes('$SIGNATURES'))

console.log('')
if (failures === 0) {
  console.log('PASS prove-release-workflow')
  process.exit(0)
}
console.log(`FAIL prove-release-workflow (${failures})`)
process.exit(1)

#!/usr/bin/env bun
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { PYTHON3 } from '../lib/python3.ts'

const root = resolve(import.meta.dir, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'proof-exits-'))
const RUNNER_BOUND_MS = 60000
const stub = join(scratch, 'bun')
writeFileSync(stub, '#!/bin/sh\nprintf "FAIL  diagnostic wording is not the result\\n"\nexit "$PROOF_FIXTURE_RC"\n')
chmodSync(stub, 0o755)
const env = (code: number) => ({ PATH: `${scratch}:${process.env.PATH}`, HOME: scratch, BUN: stub, MERCURY_CONFIG_DIR: scratch, MERCURY_LOCAL_PROBE_TARGETS: 'none', PROOF_FIXTURE_RC: String(code) })
let checks = 0
const EXIT_MARK_FIX = 'fix the runner the check names: every timed command in scripts/<suite>/run-all.sh must print its mark through run_proof (scripts/lib/proof-runner.sh) or prover_mark with the captured exit code, keep the suite result, and not end on a red proof; the mark line format is read by scripts/gate/timeline.py'
const check = (label: string, ok: unknown): void => { assert(ok, `${label} | ${EXIT_MARK_FIX}`); checks++; console.log(`PASS ${label}`) }
const marks = (text: string) => [...text.matchAll(/^── (.+?)\s+(\d+)s rc=(\d+)$/gm)].map(match => ({ path: match[1]!, code: Number(match[3]) }))
const globToRegExp = (glob: string): RegExp => {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`)
}
const loopWords = (list: string, present: readonly string[]): number =>
  list.split(/\s+/).filter(word => word !== '').map(word => {
    const name = word.replace(/"/g, '').split('/').pop() ?? ''
    return name.includes('*') || name.includes('?') ? present.filter(file => globToRegExp(name).test(file)).length : 1
  }).reduce((sum, n) => sum + n, 0)
const promisedMarks = (runner: string, present: readonly string[]): number => {
  let promised = 0
  const loops: number[] = []
  for (const line of runner.split('\n')) {
    const loop = /^\s*for\s+\w+\s+in\s+(.+?)\s*(?:;\s*do)?\s*$/.exec(line)
    if (loop) {
      loops.push(loopWords(loop[1]!, present))
      continue
    }
    if (/^\s*done\b/.test(line)) {
      loops.pop()
      continue
    }
    const calls = (line.includes('__t=$SECONDS') ? 1 : 0) + (/^\s*run_proof\s/.test(line) ? 1 : 0)
    promised += calls * loops.reduce((product, n) => product * n, 1)
  }
  return promised
}
try {
  const suites = readdirSync(join(root, 'scripts'), { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => {
    const path = join(root, 'scripts', entry.name, 'run-all.sh')
    try { return [{ path, text: readFileSync(path, 'utf8') }] } catch { return [] }
  })
  for (const suite of suites) {
    const syntax = spawnSync('bash', ['-n', suite.path], { encoding: 'utf8' })
    assert.equal(syntax.status, 0, `${suite.path}: ${syntax.stderr}`)
    if (suite.text.includes('prover_mark()')) {
      assert(suite.text.includes('rc=%s'), `${suite.path}: missing exit field`)
      for (const line of suite.text.split('\n')) {
        if (!line.includes('prover_mark ') || line.includes('prover_mark()')) continue
        assert(/"\$[^"\s]+"\s+"\$__rc"/.test(line), `${suite.path}: mark does not receive the captured code`)
      }
    } else if (/^\s*(?:exec\s+)?(?:"\$[bB][uU][nN]"|"\$\{BUN|bun\s).*\b(?:run\s+)?[^\n]*prove-/m.test(suite.text)) {
      assert(suite.text.includes('run_proof '), `${suite.path}: named proofs have no result marks`)
    }
  }
  check('every suite parses and every existing timed mark receives an explicit exit code', suites.length > 100)
  const namedProof = /prove-[\w.*-]+\.(?:ts|tsx|sh|py|mjs)\b/g
  const endsOnARed = suites.flatMap(suite => {
    const body = suite.text.split('\n').filter(line => !/^\s*#/.test(line))
    const names = new Set(body.flatMap(line => line.match(namedProof) ?? []))
    if (names.size < 2 && ![...names].some(name => name.includes('*'))) return []
    const errexit = body.some(line => /^\s*set\s+(?:-[A-Za-z]*e[A-Za-z]*(?:\s|$)|-o\s+errexit\b)/.test(line))
    const unguarded = (line: string): boolean => /^\s*(?:exec\s+)?(?:"\$[^"]*"|bun|node|bash|python3?|\/\S+)\s/.test(line) && !/\|\||&&/.test(line)
    const exitsFromItsOr = (line: string): boolean => line.match(namedProof) !== null && !/^\s*(?:\[\[?|test)\s/.test(line) && /\|\|\s*(?:\{[^}]*\bexit\b|exit\b)/.test(line)
    return body.filter(line => exitsFromItsOr(line) || (errexit && unguarded(line))).map(line => `${relative(root, suite.path)}: ${line.trim().slice(0, 72)}`)
  })
  check(`no runner that names more than one proof ends on a proof's red, where every proof after it would go unread: under errexit no command stands unguarded, and no line that runs a named proof exits from its own || (${suites.length} runners read)${endsOnARed.length > 0 ? ` — ${endsOnARed.length} line(s), the first: ${endsOnARed[0]}` : ''}`, endsOnARed.length === 0)
  for (const name of ['daemon', 'engine-connector', 'model-registry', 'navigation', 'wallet', 'distribution', 'winreg', 'default-provider', 'usage-warning', 'idiom', 'host']) {
    const marked: number[] = []
    for (const code of [0, 7]) {
      const result = spawnSync('bash', [join(root, 'scripts', name, 'run-all.sh')], { cwd: root, env: env(code), encoding: 'utf8', timeout: RUNNER_BOUND_MS })
      const rows = marks(result.stdout)
      marked.push(rows.length)
      check(`${name}: code ${code} is preserved in every mark`, rows.length > 0 && rows.every(row => row.code === code))
      check(`${name}: aggregate result is unchanged for code ${code}`, result.status === (code === 0 ? 0 : 1))
    }
    check(`${name}: a red proof hides no later one — ${marked[1]} marks with every proof red, ${marked[0]} with every proof green`, marked[0] === marked[1])
  }
  for (const code of [0, 7]) {
    const result = spawnSync('bash', [join(root, 'scripts/outcome-pack/run-all.sh')], { cwd: root, env: env(code), encoding: 'utf8', timeout: RUNNER_BOUND_MS })
    const rows = marks(result.stdout)
    check(`outcome-pack: a runner whose one command is its proof marks it with code ${code} and exits with it`, rows.length === 1 && rows[0]!.code === code && result.status === code)
  }
  const estate = join(scratch, 'estate')
  mkdirSync(join(estate, 'scripts/lib'), { recursive: true })
  mkdirSync(join(estate, 'scripts/gate'))
  writeFileSync(join(estate, 'scripts/gate/dead-letter.py'), readFileSync(join(root, 'scripts/gate/dead-letter.py')))
  mkdirSync(join(estate, 'dist'))
  writeFileSync(join(estate, 'dist/mercury.mjs'), '')
  for (const file of ['suite-env.sh', 'drive-members.sh', 'proof-runner.sh', 'proofScratch.cjs', 'proofBrowser.cjs', 'process-ledger.sh', 'python3.sh', 'dead-letter-env.sh']) writeFileSync(join(estate, 'scripts/lib', file), readFileSync(join(root, 'scripts/lib', file)))
  const fixture = '#!/bin/sh\nfor arg in "$@"; do\n  case "$arg" in */journey-j[1-5].ts) n="${arg##*/journey-j}"; n="${n%.ts}"; printf "{}\\n" > "$TMPDIR/momentum-report-J$n.json";; esac\ndone\nprintf "FAIL  diagnostic wording is not the result\\n"\nexit "$PROOF_FIXTURE_RC"\n'
  const nodeStub = join(scratch, 'node')
  writeFileSync(nodeStub, fixture)
  chmodSync(nodeStub, 0o755)
  writeFileSync(stub, fixture)
  const copiedRunners = new Map<string, string>()
  const listOf = (name: string): string[] => {
    try {
      return readFileSync(join(root, 'scripts', name, 'members.txt'), 'utf8').split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
    } catch {
      return []
    }
  }
  const fileOf = (row: string): string => row.split(/\s+/)[0]!
  console.log('each counted suite\'s expected mark count is read from its runner and its list: one mark per row of members.txt and one per timed command (__t=$SECONDS) or run_proof line that stays in the runner, a for loop multiplied by its words with a glob matched against the census\'s own fixture files; every guard in a runner passes in this estate by construction (a dist file, the fixture files)')
  for (const [name, files] of [
    ['smoke', []],
    ['api', []],
    ['attention', ['prove-fixture.ts', 'journey-fixture.ts']],
    ['session-graph', ['prove-fixture.ts', 'repro-fixture.ts']],
    ['golden-journeys', []],
    ['node-runtime', ['qualify-artifact.sh']],
    ['splash', []],
    ['vulcan', ['prove-fixture.ts', 'prove-addon-compiles.sh']],
    ['blender-bridge', ['prove-fixture.ts', 'regen-bridge.mjs']],
    ['unity-bridge', ['prove-fixture.ts', 'regen-bridge.mjs']],
    ['project-services', ['prove-fixture.ts']],
  ] as const) {
    const dir = join(estate, 'scripts', name)
    mkdirSync(dir)
    const runner = join(dir, 'run-all.sh')
    copiedRunners.set(name, runner)
    const text = readFileSync(join(root, 'scripts', name, 'run-all.sh'), 'utf8')
    writeFileSync(runner, text)
    const list = [...listOf(name), ...files.filter(file => file.startsWith('journey-'))]
    if (list.length > 0) writeFileSync(join(dir, 'members.txt'), `${list.join('\n')}\n`)
    for (const file of [...files, ...list.map(fileOf)]) writeFileSync(join(dir, file), fixture)
    const count = promisedMarks(text, ['run-all.sh', ...files]) + list.length
    check(`${name}: the runner promises at least one mark (${count} read from its list and its own lines)`, count > 0)
    for (const code of [0, 29]) {
      const result = spawnSync('bash', [runner], { cwd: estate, env: { ...env(code), TMPDIR: scratch }, encoding: 'utf8', timeout: RUNNER_BOUND_MS })
      const rows = marks(result.stdout)
      check(`${name}: every individual command records code ${code} (${rows.length} of ${count} marks the runner promises)`, rows.length === count && rows.every(row => row.code === code))
      check(`${name}: individual checks retain the suite result for code ${code}`, result.status === (code === 0 ? 0 : 1))
    }
  }
  const variant = (name: string, from: string, moreRows: string[], replaceLast: (line: string) => string[]): { promised: number; rows: ReturnType<typeof marks> } => {
    const dir = join(estate, 'scripts', name)
    mkdirSync(dir)
    const lines = readFileSync(join(root, 'scripts', from, 'run-all.sh'), 'utf8').replaceAll(`scripts/${from}`, `scripts/${name}`).split('\n')
    const last = lines.findLastIndex(line => line.includes('__t=$SECONDS'))
    const text = last < 0 ? lines.join('\n') : [...lines.slice(0, last), ...replaceLast(lines[last] ?? ''), ...lines.slice(last + 1)].join('\n')
    const list = [...listOf(from), ...moreRows]
    writeFileSync(join(dir, 'members.txt'), `${list.join('\n')}\n`)
    for (const row of list) writeFileSync(join(dir, fileOf(row)), fixture)
    writeFileSync(join(dir, 'run-all.sh'), text)
    const result = spawnSync('bash', [join(dir, 'run-all.sh')], { cwd: estate, env: env(0), encoding: 'utf8', timeout: RUNNER_BOUND_MS })
    return { promised: promisedMarks(text, ['run-all.sh']) + list.length, rows: marks(result.stdout) }
  }
  const apiCount = promisedMarks(readFileSync(join(root, 'scripts/api/run-all.sh'), 'utf8'), ['run-all.sh']) + listOf('api').length
  const enrolled = variant('api-enrolled', 'api', ['prove-enrolled-later.ts'], line => [line])
  check(`enrolling a proof in a runner's list moves the runner's own count (${apiCount} → ${apiCount + 1}); the census stays green with no table to edit`, apiCount > 0 && enrolled.promised === apiCount + 1 && enrolled.rows.length === enrolled.promised && enrolled.rows.every(row => row.code === 0))
  const crlfDir = join(estate, 'scripts/api-crlf')
  mkdirSync(crlfDir)
  const crlfList = listOf('api')
  writeFileSync(join(crlfDir, 'members.txt'), `# comment\r\n\r\n${crlfList.join('\r\n')}\r\nprove-crlf-args.ts --flag\r\n`)
  for (const row of crlfList) writeFileSync(join(crlfDir, fileOf(row)), fixture)
  writeFileSync(join(crlfDir, 'prove-crlf-args.ts'), fixture)
  writeFileSync(join(crlfDir, 'run-all.sh'), readFileSync(join(root, 'scripts/api/run-all.sh'), 'utf8').replaceAll('scripts/api', 'scripts/api-crlf'))
  const crlfResult = spawnSync('bash', [join(crlfDir, 'run-all.sh')], { cwd: estate, env: env(0), encoding: 'utf8', timeout: RUNNER_BOUND_MS })
  const crlfRows = marks(crlfResult.stdout)
  check(`a CRLF member list starts the same tests (${crlfRows.length} of ${apiCount + 1})`, crlfResult.status === 0 && crlfRows.length === apiCount + 1 && crlfRows.every(row => row.code === 0) && !crlfResult.stdout.includes('\r'))
  const splashRunner = readFileSync(join(root, 'scripts/splash/run-all.sh'), 'utf8')
  const markCall = /prover_mark\s.*$/.exec(splashRunner.split('\n').findLast(line => line.includes('__t=$SECONDS')) ?? '')?.[0] ?? ''
  const splashCount = promisedMarks(splashRunner, ['run-all.sh']) + listOf('splash').length
  const unmarked = variant('splash-unmarked', 'splash', [], line => [line.replace(/;\s*prover_mark\s.*$/, '')])
  check('a timed command that prints no mark is a disagreement the census sees: the marks fall short of the count the runner promises', markCall !== '' && unmarked.promised === splashCount && unmarked.rows.length === splashCount - 1)
  const doubled = variant('splash-doubled', 'splash', [], line => [`${line}; ${markCall}`])
  check('a mark that prints twice is a disagreement the census sees: the marks exceed the count the runner promises', markCall !== '' && doubled.promised === splashCount && doubled.rows.length === splashCount + 1)
  const refusedApi = spawnSync('bash', [copiedRunners.get('api')!], { cwd: estate, env: { ...env(0), MERCURY_MODEL: 'foreign-fixture' }, encoding: 'utf8', timeout: RUNNER_BOUND_MS })
  check('the API runner refuses foreign environment before any command executes', refusedApi.status === 78 && marks(refusedApi.stdout).length === 0 && !refusedApi.stdout.includes('diagnostic wording'))
  const attentionRed = spawnSync('bash', [copiedRunners.get('attention')!], { cwd: estate, env: { ...env(3), TMPDIR: scratch }, encoding: 'utf8', timeout: RUNNER_BOUND_MS })
  const journey = 'journey-fixture.ts'
  check('a machine-gated journey that exits non-zero is red with its actual code in the mark and no skip wording', attentionRed.status === 1 && marks(attentionRed.stdout).some(row => row.path.endsWith(`/${journey}`) && row.code === 3) && !/SKIP/.test(attentionRed.stdout))
  writeFileSync(stub, '#!/bin/sh\ncase "$*" in *journey-*) printf "  [SKIP] journey-fixture: this machine lacks the install the journey drives\\n"; exit 0;; esac\nprintf "FAIL  diagnostic wording is not the result\\n"\nexit "$PROOF_FIXTURE_RC"\n')
  const attentionSkip = spawnSync('bash', [copiedRunners.get('attention')!], { cwd: estate, env: { ...env(0), TMPDIR: scratch }, encoding: 'utf8', timeout: RUNNER_BOUND_MS })
  check('a machine-gated journey skips by a [SKIP] line on a green mark: rc=0 recorded, the suite green, the line in the suite output', attentionSkip.status === 0 && marks(attentionSkip.stdout).some(row => row.path.endsWith(`/${journey}`) && row.code === 0) && /\[SKIP\] journey-fixture/.test(attentionSkip.stdout))
  writeFileSync(stub, fixture)
  const nestedDir = join(estate, 'scripts/nested/sub')
  mkdirSync(nestedDir, { recursive: true })
  const nestedRunner = join(nestedDir, 'run-all.sh')
  writeFileSync(nestedRunner, [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '. "$(dirname "$0")/../../lib/proof-runner.sh"',
    'cd "$(dirname "$0")/../../.."',
    'BUN="${BUN:-$HOME/.bun/bin/bun}"',
    'fail=0',
    'run_proof scripts/nested/sub/prove-one.ts "$BUN" run scripts/nested/sub/prove-one.ts || fail=1',
    'run_proof scripts/nested/sub/prove-two.ts "$BUN" run scripts/nested/sub/prove-two.ts || fail=1',
    'run_proof scripts/nested/sub/prove-three.ts "$BUN" run scripts/nested/sub/prove-three.ts || fail=1',
    'if [[ "${UI_RENDER:-}" == "1" ]]; then',
    '  run_proof scripts/nested/sub/render-one.tsx "$BUN" run scripts/nested/sub/render-one.tsx || fail=1',
    'fi',
    'exit "$fail"',
    '',
  ].join('\n'))
  const nested = spawnSync('bash', [nestedRunner], { cwd: estate, env: { ...env(7), UI_RENDER: '1' }, encoding: 'utf8', timeout: RUNNER_BOUND_MS })
  check('a nested runner names its render leg and records its result', nested.status === 1 && marks(nested.stdout).length === 4 && marks(nested.stdout).some(row => row.path === 'scripts/nested/sub/render-one.tsx' && row.code === 7))
  const helper = join(root, 'scripts/lib/proof-runner.sh')
  for (const code of [0, 3, 19, 143]) {
    const result = spawnSync('bash', ['-c', '. "$1"; run_proof "scripts/example/prove-silent.ts" bash -c "exit $2"', 'test', helper, String(code)], { encoding: 'utf8' })
    check(`the shared runner returns and records ${code}`, result.status === code && marks(result.stdout)[0]?.code === code)
  }
  const timeline = spawnSync(PYTHON3, ['-c', 'import runpy,sys; m=runpy.run_path(sys.argv[1])["PROVER_LINE"]; assert m.fullmatch("── scripts/example/prove-one.ts  2s rc=7").group(3)=="7"; assert m.fullmatch("── scripts/example/prove-one.ts  2s").group(3) is None', join(root, 'scripts/gate/timeline.py')], { encoding: 'utf8' })
  check('timeline reads current and historical marks without fabricating a legacy exit', timeline.status === 0)
  console.log(`Proof exit marks: ${checks} checks passed`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../..')
const work = mkdtempSync(join(tmpdir(), 'local-drives-'))
let failures = 0
function check(label: string, ok: boolean, detail = '', hint = ''): void {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? `: ${detail}` : ''}${!ok && hint ? `${detail ? '; ' : ': '}${hint}` : ''}`)
  if (!ok) failures++
}
try {
  const scripts = join(work, 'project/scripts')
  mkdirSync(scripts, { recursive: true })
  for (const dir of ['gate', 'lib']) symlinkSync(join(root, 'scripts', dir), join(scripts, dir), 'junction')
  const ref = process.argv.indexOf('--ref')
  const runner = ref < 0 ? readFileSync(join(root, 'scripts/run-all-suites.sh'), 'utf8') : spawnSync('git', ['show', `${process.argv[ref + 1]}:scripts/run-all-suites.sh`], { cwd: root, encoding: 'utf8' }).stdout
  writeFileSync(join(scripts, 'run-all-suites.sh'), runner)
  const suites = join(work, 'suites')
  const count = join(work, 'count')
  for (const [name, cls, body] of [['quiet', 'pure', 'exit 0'], ['capture', 'pty', 'exit 0'], ['x-drives', 'pty', `printf 'run\\n' >> '${count}'; exit 7`]]) {
    mkdirSync(join(suites, name!), { recursive: true })
    writeFileSync(join(suites, name!, 'run-all.sh'), `#!/usr/bin/env bash\n# gate-class: ${cls}\n${body}\n`)
  }
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('MERCURY_GATE_')) delete env[key]
  Object.assign(env, { MERCURY_GATE_SUITES_DIR: suites, MERCURY_GATE_NO_PREBUILD: '1', MERCURY_GATE_JOBS: '2' })
  const release = join(work, 'verdict.json')
  const run = (args: string[], verdict: string) => spawnSync('bash', [join(scripts, 'run-all-suites.sh'), ...args], { cwd: root, env: { ...env, MERCURY_GATE_VERDICT_FILE: verdict }, encoding: 'utf8' })
  const first = run([], release)
  const original = existsSync(release) ? readFileSync(release, 'utf8') : '{}'
  const v = JSON.parse(original)
  check('the local release excludes both planted pty suites, whatever their names', first.status === 0 && v.pass?.join(',') === 'quiet' && !existsSync(count), `rc ${first.status}, pass ${v.pass}`, 'fix the suite loop of scripts/run-all-suites.sh (the CLASS release branch) so the release pool defers every suite whose # gate-class line says pty')
  const drives = run(['--class', 'drives'], join(work, 'drives-verdict.json'))
  const dv = existsSync(join(work, 'drives-verdict.json')) ? JSON.parse(readFileSync(join(work, 'drives-verdict.json'), 'utf8')) : {}
  check('the drives guide runs both pty suites, the red one exactly once, with a separate advisory verdict', drives.status === 1 && dv.scope === 'drives' && dv.pass?.join(',') === 'capture' && dv.fail?.join(',') === 'x-drives' && readFileSync(count, 'utf8') === 'run\n', `rc ${drives.status}, scope ${dv.scope}, pass ${dv.pass}`, 'fix the CLASS drives branch of scripts/run-all-suites.sh so it runs each pty suite once and writes drives-verdict.json with scope drives')
  check('the guide preserves the release verdict and writes its own ledger', readFileSync(release, 'utf8') === original && existsSync(join(work, 'drives-ledger.jsonl')), '', 'fix the CLASS drives branch of scripts/run-all-suites.sh so it leaves the release verdict file untouched and appends to drives-ledger.jsonl next to drives-verdict.json')
  rmSync(count, { force: true })
  const subset = run(['x-drives'], join(work, 'subset.json'))
  check('an explicit drives suite is still runnable without writing a full verdict', subset.status === 1 && existsSync(count) && !existsSync(join(work, 'subset.json')), '', 'fix the explicit-suite path of scripts/run-all-suites.sh so a named pty suite runs and no verdict file is written for a subset')
  const hosted = (scope: string) => spawnSync('bash', ['scripts/gate/ci-shard.sh', '0', '1', '--class', scope, '--plan-only'], { cwd: root, env: { ...env, MERCURY_CI_SHARD_SUITES_DIR: suites }, encoding: 'utf8' }).stdout.trim().split('\n').sort()
  const local = (scope: string) => run(['--class', scope, '--plan-only'], release).stdout.trim().split('\n').sort()
  check('the hosted and the local plans hold the same suites: release without pty, drives the two pty suites', hosted('release').join(',') === 'quiet' && hosted('drives').join(',') === 'capture,x-drives' && local('release').join(',') === 'quiet' && local('drives').join(',') === 'capture,x-drives', `local release ${local('release')}, local drives ${local('drives')}`, 'fix the plan classes for release and drives in scripts/gate/ci-shard.sh and the suite loop of scripts/run-all-suites.sh so both go by the # gate-class line')
} finally {
  rmSync(work, { recursive: true, force: true })
}
process.exit(failures ? 1 : 0)

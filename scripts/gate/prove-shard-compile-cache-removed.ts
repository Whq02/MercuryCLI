#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nativeSpelling } from '../lib/platformPath.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const PREFIX = 'mercury-node-compile-cache.'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log(`\n${'─'.repeat(76)}\n${t}`)
}

const work = mkdtempSync(join(tmpdir(), 'shard-cache-'))
const cachesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter(name => name.startsWith(PREFIX)) : [])

type Shard = { status: number | null; log: string; seen: string; cache: string; stood: boolean; home: string; homeStood: boolean; temp: string; world: string }
function runShard(tag: string, suiteExit: number, extra: Record<string, string>, tempAsHanded: (temp: string) => string = temp => temp, runnerHome = false): Shard {
  const world = join(work, tag)
  const temp = join(world, 'tmp')
  const suites = join(world, 'suites')
  const seenFile = join(world, 'seen.txt')
  mkdirSync(temp, { recursive: true })
  mkdirSync(join(suites, 'cache-reader'), { recursive: true })
  writeFileSync(
    join(suites, 'cache-reader', 'run-all.sh'),
    `#!/usr/bin/env bash\n# gate-class: pure\nprintf '%s\\n%s\\n' "\${NODE_COMPILE_CACHE:-}" "\${MERCURY_CONFIG_DIR:-}" >'${seenFile}'\n[ -d "\${NODE_COMPILE_CACHE:-}" ] && printf 'stood\\n' >>'${seenFile}'\n[ -d "\${MERCURY_CONFIG_DIR:-}" ] && printf 'home stood\\n' >>'${seenFile}'\nexit ${suiteExit}\n`,
  )
  chmodSync(join(suites, 'cache-reader', 'run-all.sh'), 0o755)
  writeFileSync(join(world, 'seed.tsv'), 'cache-reader\t5\n')
  writeFileSync(join(world, 'ceilings.tsv'), '')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TMPDIR: tempAsHanded(temp),
    MERCURY_CONFIG_DIR: join(world, 'home'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_CI_SHARD_SUITES_DIR: suites,
    MERCURY_CI_SHARD_SEED_FILE: join(world, 'seed.tsv'),
    MERCURY_CI_SHARD_CEILING_FILE: join(world, 'ceilings.tsv'),
    MERCURY_CI_SHARD_OUT: join(world, 'out'),
  }
  for (const name of ['RUNNER_TEMP', 'NODE_COMPILE_CACHE', 'NODE_OPTIONS', 'MERCURY_SUITE_TIMEOUT', 'MERCURY_SUITE_TIMEOUT_FLOOR', 'MERCURY_SUITE_CEILING']) delete env[name]
  if (runnerHome) for (const name of ['MERCURY_CONFIG_DIR', 'MERCURY_HOME']) delete env[name]
  Object.assign(env, extra)
  const shard = spawnSync('bash', ['scripts/gate/ci-shard.sh', '0', '1'], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' })
  const lines = existsSync(seenFile) ? readFileSync(seenFile, 'utf8').split('\n') : []
  return { status: shard.status, log: `${shard.stdout}${shard.stderr}`.slice(-400), seen: nativeSpelling(lines[0] ?? ''), cache: lines[0] ?? '', stood: lines.includes('stood'), home: lines[1] ?? '', homeStood: lines.includes('home stood'), temp, world }
}

console.log('============================================================')
console.log(' the shard runner removes the compile cache it made')
console.log('============================================================')

section('§1 a green shard: one cache while its suite runs, none after the runner exits')
{
  const shard = runShard('green', 0, {})
  check('the shard ran to a green verdict', shard.status === 0, `rc ${shard.status} ${shard.log}`)
  check("the suite read the runner's own cache under the runner's temp, and it stood while the suite ran", shard.seen.startsWith(join(shard.temp, PREFIX)) && shard.stood, `seen ${JSON.stringify(shard.seen)} stood ${shard.stood}`)
  check('no compile cache is left in the temp root after the runner exits', cachesIn(shard.temp).length === 0, `${cachesIn(shard.temp).join(' ')} · scripts/gate/ci-shard.sh makes mercury-node-compile-cache.* under its temp folder when NODE_COMPILE_CACHE is unset; it must remove that folder when the runner exits`)
  check('the cache the suite read is gone', shard.seen !== '' && !existsSync(shard.seen), `${shard.seen} · scripts/gate/ci-shard.sh must remove the cache it made when the runner exits`)
}

section('§2 a red shard: the cache goes with a failing suite too')
{
  const shard = runShard('red', 1, {})
  check('the shard ended red', shard.status !== 0 && shard.status !== null, `rc ${shard.status} ${shard.log}`)
  check("the suite read the runner's own cache", shard.seen.startsWith(join(shard.temp, PREFIX)) && shard.stood, `seen ${JSON.stringify(shard.seen)}`)
  check('no compile cache is left in the temp root after the red runner exits', cachesIn(shard.temp).length === 0, `${cachesIn(shard.temp).join(' ')} · scripts/gate/ci-shard.sh must remove the compile cache it made when a suite fails too`)
}

section("§3 the hosted runner's temp: made under RUNNER_TEMP, removed from it")
{
  const hosted = join(work, 'hosted-temp')
  mkdirSync(hosted, { recursive: true })
  const shard = runShard('hosted', 0, { RUNNER_TEMP: hosted })
  check('the shard ran to a green verdict', shard.status === 0, `rc ${shard.status} ${shard.log}`)
  check('the cache was made under RUNNER_TEMP, not under TMPDIR', shard.seen.startsWith(join(hosted, PREFIX)) && shard.stood, `seen ${JSON.stringify(shard.seen)}`)
  check('neither temp root keeps a compile cache', cachesIn(hosted).length === 0 && cachesIn(shard.temp).length === 0, `${[...cachesIn(hosted), ...cachesIn(shard.temp)].join(' ')} · scripts/gate/ci-shard.sh must make its compile cache under RUNNER_TEMP when set and remove it on exit`)
}

section("§4 a cache the caller named is the caller's: read by the suite, never removed, none made beside it")
{
  const named = join(work, 'named-cache')
  mkdirSync(named, { recursive: true })
  writeFileSync(join(named, 'kept.txt'), 'the caller wrote this\n')
  const shard = runShard('named', 0, { NODE_COMPILE_CACHE: named })
  check('the shard ran to a green verdict', shard.status === 0, `rc ${shard.status} ${shard.log}`)
  check("the suite read the caller's cache", shard.seen === named && shard.stood, `seen ${JSON.stringify(shard.seen)}`)
  check("the caller's cache and its file stand after the runner exits", existsSync(join(named, 'kept.txt')) && readFileSync(join(named, 'kept.txt'), 'utf8') === 'the caller wrote this\n', 'scripts/gate/ci-shard.sh must never remove a NODE_COMPILE_CACHE the caller named; only the one it made itself')
  check('the runner made no cache of its own', cachesIn(shard.temp).length === 0, cachesIn(shard.temp).join(' '))
}

section('§5 a temp root spelled with and without a trailing slash: the runner-made config home and cache hold no doubled slash')
for (const [tag, words, tempAsHanded] of [
  ['plain', 'a temp root with no trailing slash', (temp: string) => temp],
  ['slash', 'a temp root that ends in a slash, as macOS hands TMPDIR', (temp: string) => `${temp}/`],
] as const) {
  const shard = runShard(`spelling-${tag}`, 0, {}, tempAsHanded, true)
  const mend = 'scripts/gate/ci-shard.sh takes its temp root from RUNNER_TEMP or TMPDIR: strip a trailing slash before a folder name is joined to it'
  check(`${words}: the shard ran green and its suite stood in a config home the runner made`, shard.status === 0 && shard.homeStood, `scripts/gate/ci-shard.sh must exit 0 and export a MERCURY_CONFIG_DIR that exists; rc ${shard.status} ${shard.log}`)
  check(`${words}: the config home holds no doubled slash and equals its own resolved spelling`, shard.home !== '' && !shard.home.includes('//') && nativeSpelling(shard.home) === resolve(nativeSpelling(shard.home)), `${JSON.stringify(shard.home)} · ${mend}`)
  check(`${words}: the compile cache holds no doubled slash and equals its own resolved spelling`, shard.cache !== '' && !shard.cache.includes('//') && nativeSpelling(shard.cache) === resolve(nativeSpelling(shard.cache)), `${JSON.stringify(shard.cache)} · ${mend}`)
}

rmSync(work, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failure(s)`)
process.exit(failures === 0 ? 0 : 1)

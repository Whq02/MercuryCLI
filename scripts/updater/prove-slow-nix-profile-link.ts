#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { hostLauncher } from '../lib/hostLauncher.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
  if (!ok) failures++
}

if (process.platform === 'win32') {
  console.log('  [SKIP] a Nix profile is a POSIX thing: Nix installs Mercury on Linux and macOS')
  process.exit(0)
}
if (!existsSync(join(DIST, 'mercury.mjs')) || distBuildInputs(ROOT).stale) {
  console.log(`  [FAIL] ${join(DIST, 'mercury.mjs')} is absent or older than its sources: run bun run build.ts, then this proof again`)
  process.exit(1)
}
const launcher = hostLauncher()
if (launcher.state !== 'built') {
  console.log(`  [SKIP] ${launcher.skip}`)
  process.exit(0)
}

const { version } = JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8')) as { version: string }
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nix-profile-')))
const home = join(scratch, 'home')
const project = join(home, 'project')
const store = join(scratch, 'store')
const payload = join(store, `aaaa-mercury-payload-${version}`)
const output = join(store, `bbbb-mercury-${version}`)
const profile = join(home, '.nix-profile')
const command = join(profile, 'bin', 'mercury')
const calledBundle = join(profile, 'libexec', 'mercury', 'mercury.mjs')
const storeBundle = join(payload, 'libexec', 'mercury', 'mercury.mjs')

mkdirSync(join(payload, 'libexec', 'mercury'), { recursive: true })
mkdirSync(join(payload, 'nix-support'))
writeFileSync(join(payload, 'nix-support', 'mercury'), 'libexec/mercury\n')
for (const name of readdirSync(DIST)) {
  if (statSync(join(DIST, name)).isDirectory()) symlinkSync(join(DIST, name), join(payload, 'libexec', 'mercury', name))
  else copyFileSync(join(DIST, name), join(payload, 'libexec', 'mercury', name), constants.COPYFILE_FICLONE)
}
copyFileSync(launcher.path, join(payload, 'libexec', 'mercury', 'mercury'))
mkdirSync(join(output, 'bin'), { recursive: true })
mkdirSync(join(output, 'libexec'))
symlinkSync(join(payload, 'libexec', 'mercury'), join(output, 'libexec', 'mercury'))
writeFileSync(join(output, 'bin', 'mercury'), '#!/bin/sh\ncase "$0" in\n  /*) invoked="$0" ;;\n  */*) invoked="$PWD/$0" ;;\n  *) invoked="$(command -v -- "$0")" ;;\nesac\nexec "${invoked%/bin/mercury}/libexec/mercury/mercury" "$@"\n')
chmodSync(join(output, 'bin', 'mercury'), 0o755)
mkdirSync(project, { recursive: true })
symlinkSync(output, profile)

const env: NodeJS.ProcessEnv = {
  HOME: home,
  USERPROFILE: home,
  PATH: `${join(profile, 'bin')}:/usr/bin:/bin`,
  TMPDIR: scratch,
  TERM: 'dumb',
  MERCURY_CONFIG_DIR: join(home, '.mercury'),
  MERCURY_DAEMON_DIR: join(home, 'daemon'),
  MERCURY_DAEMON_NO_SELF_WARM: '1',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_UPDATE_API_BASE_URL: 'http://127.0.0.1:1',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
}
const run = (args: string[]): { status: number | null; out: string } => {
  const ran = spawnSync(command, args, { cwd: project, env, encoding: 'utf8', timeout: 120_000 })
  return { status: ran.status, out: `${ran.stdout ?? ''}${ran.stderr ?? ''}` }
}
const texts = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(texts) : value !== null && typeof value === 'object' ? Object.values(value).flatMap(texts) : []

console.log(`Mercury ${version} as a Nix profile gives it: ${command} starts ${calledBundle}, a link to ${storeBundle}`)
let daemon: ReturnType<typeof spawn> | null = null
try {
  const said = run(['--version'])
  check(`the profile's command answers Mercury ${version}`, said.status === 0 && said.out.trim() === `Mercury ${version}`, JSON.stringify(said))

  const owner = run(['update', '--status'])
  check('Mercury knows Nix installed it', owner.out.includes('installed by Nix'), owner.out.slice(0, 400))

  const health = run(['health', '--json'])
  const rows = texts(JSON.parse(health.out.slice(health.out.indexOf('{'))))
  const hint = rows.find(row => row.includes('opt-in: run `')) ?? ''
  const named = /opt-in: run `(.+) daemon`/.exec(hint)?.[1] ?? ''
  check('the command health suggests for the daemon is the profile\'s own, a file that is there', named === command && existsSync(named), `health suggests: ${hint || 'no such row'}`)
  check('no row of health names a command under the store path', !rows.some(row => row.includes(`${payload}/bin/mercury`)), rows.find(row => row.includes(`${payload}/bin/mercury`)) ?? '')

  daemon = spawn(command, ['daemon', 'run', project], { cwd: project, env, stdio: 'ignore' })
  const recordPath = join(home, 'daemon', 'daemon.json')
  let record: { pid?: number; script?: string } | null = null
  for (const deadline = Date.now() + 60_000; Date.now() < deadline && daemon.exitCode === null; await Bun.sleep(100)) {
    try {
      const read = JSON.parse(readFileSync(recordPath, 'utf8')) as { pid: number; script: string }
      process.kill(read.pid, 0)
      record = read
      break
    } catch {
      record = null
    }
  }
  check('the daemon registers the path it was called by, under the profile', record?.script === calledBundle, `daemon.json says: ${JSON.stringify(record)}`)
  check('that path is a link to the payload the store holds', record?.script !== undefined && realpathSync(record.script) === storeBundle, String(record?.script))
  const status = run(['daemon', 'status'])
  check('mercury daemon status names the build at the profile path', status.out.includes(` at ${calledBundle}`) && !status.out.includes(storeBundle), status.out.slice(0, 600))
} finally {
  if (daemon !== null) {
    run(['daemon', 'stop'])
    for (const deadline = Date.now() + 15_000; Date.now() < deadline && daemon.exitCode === null && daemon.signalCode === null; await Bun.sleep(100));
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGKILL')
  }
  removeScratch(scratch)
}

console.log('\n============================================================')
if (failures === 0) console.log(' ✅ THROUGH A NIX PROFILE, MERCURY NAMES THE PROFILE\'S PATH')
else console.log(` ❌ ${failures} NIX PROFILE CHECK(S) FAILED`)
console.log('============================================================')
process.exit(failures === 0 ? 0 : 1)

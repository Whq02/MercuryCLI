#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { hostLauncher } from '../lib/hostLauncher.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { skipProof } from '../lib/captureDriver.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
  if (!ok) failures++
}

if (process.platform === 'win32') {
  skipProof('nix-profile-link', 'a Nix profile is a POSIX thing: Nix installs Mercury on Linux and macOS')
}
if (!existsSync(join(DIST, 'mercury.mjs')) || distBuildInputs(ROOT).stale) {
  console.log(`  [FAIL] ${join(DIST, 'mercury.mjs')} is absent or older than its sources: run bun run build.ts, then this proof again`)
  process.exit(1)
}
const launcher = hostLauncher()
if (launcher.state !== 'built') {
  skipProof('nix-profile-link', launcher.skip)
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
  for (const deadline = Date.now() + 60_000; Date.now() < deadline && !childEnded(daemon); await Bun.sleep(100)) {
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
}

console.log('\nafter an upgrade made by Nix, with the daemon of the version before it still alive')
const OLD = { version: '0.0.1', proto: 1, buildTree: 'feedfacecafe' }
const OLD_WORDS = `came back unchanged 14s ago (still v${OLD.version}, protocol ${OLD.proto}): a restart runs this same build — deploy a new build first`
const old = join(scratch, 'old')
mkdirSync(old)
const plane = join(old, 'control.sock')
const stand = spawn(nodeBinPath(), ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore' })
const heard: string[] = []
const server = net.createServer(conn => conn.setEncoding('utf8').once('data', text => {
  const { op } = JSON.parse(String(text).trim()) as { op: string }
  heard.push(op)
  const answer = op === 'ping'
    ? { ok: true, op, version: OLD.version, proto: OLD.proto }
    : op === 'hello'
      ? { ok: true, op, proto: OLD.proto, minProto: 1, ready: true, version: OLD.version, buildTree: OLD.buildTree, pid: stand.pid, startedAt: Date.now() - 60_000, ownerPid: null, foreground: false, live: 0, liveSessions: 0, warm: 0, restartArmed: false, predecessorPids: [] }
      : op === 'restart-when-idle'
        ? { ok: true, op, state: 'refused', live: 0, detail: OLD_WORDS }
        : { ok: false, code: 'EUNKNOWN', error: `unknown op ${op}` }
  conn.end(`${JSON.stringify(answer)}\n`)
}))
try {
  await new Promise<void>(listening => server.listen(plane, listening))
  writeFileSync(join(old, 'daemon.json'), JSON.stringify({ pid: stand.pid, version: OLD.version, startedAt: Date.now() - 60_000, dir: project, controlSock: plane, proto: OLD.proto, buildTree: OLD.buildTree }))
  writeFileSync(join(old, 'control.key'), 'k'.repeat(64), { mode: 0o600 })
  const besideIt = (program: string[], args: string[]): Promise<string> => new Promise(done => {
    const child = spawn(program[0]!, [...program.slice(1), ...args], { cwd: project, env: { ...env, MERCURY_DAEMON_DIR: old }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', text => (out += String(text)))
    child.stderr.on('data', text => (out += String(text)))
    child.on('close', () => done(out))
  })
  const wayOut = '`mercury daemon stop` ends it, and the next Mercury window starts its own daemon'
  const status = await besideIt([command], ['daemon', 'status'])
  check('mercury daemon status, asked through the profile, says how a person moves on: mercury daemon stop', status.includes(`daemon v${OLD.version}`) && status.includes(wayOut) && !status.includes('restart pending'), status.slice(0, 700))
  const health = await besideIt([command], ['health', '--json'])
  const rows = texts(JSON.parse(health.slice(health.indexOf('{'))))
  const ofIt = rows.filter(row => row.includes(`v${OLD.version}`))
  check('health says the same of that daemon, and promises no restart', ofIt.some(row => row.startsWith(`daemon v${OLD.version} — `) && row.endsWith(wayOut)) && !ofIt.some(row => row.includes('/daemon restart')), ofIt.join(' | ').slice(0, 900))
  const restart = await besideIt([command], ['daemon', 'restart'])
  check('mercury daemon restart, which that daemon answers with its own words, ends on the same way out', restart.includes(`daemon v${OLD.version} — `) && restart.includes(wayOut), restart.slice(0, 700))
  console.log(`    daemon status reads: ${status.split('\n').find(line => line.includes(wayOut))?.trim() ?? 'no such line'}`)
  console.log(`    health reads: ${ofIt.join(' | ')}`)
  console.log(`    daemon restart reads: ${restart.trim()}`)
  check('none of the three names a build to deploy', ![status, restart, ...rows].some(text => text.includes('deploy a new build')))
  const direct = [nodeBinPath(), join(DIST, 'mercury.mjs')]
  const directStatus = await besideIt(direct, ['daemon', 'status'])
  check('the same daemon asked by a Mercury that Nix did not install still reads restart pending', directStatus.includes(`daemon v${OLD.version}`) && directStatus.includes('restart pending') && !directStatus.includes(wayOut), directStatus.slice(0, 700))
  const directRestart = await besideIt(direct, ['daemon', 'restart'])
  check('and its mercury daemon restart still ends on the daemon\'s own words', directRestart.includes(OLD_WORDS) && !directRestart.includes(wayOut), directRestart.slice(0, 700))
  check('the stand-in daemon was never asked to stop', heard.includes('hello') && heard.filter(op => op === 'restart-when-idle').length === 2 && !heard.includes('shutdown'), heard.join(' '))
} finally {
  server.close()
  stand.kill()
  removeScratch(scratch)
}

console.log('\n============================================================')
if (failures === 0) console.log(' ✅ THROUGH A NIX PROFILE, MERCURY NAMES THE PROFILE\'S PATH AND SAYS HOW TO LEAVE AN OLDER DAEMON')
else console.log(` ❌ ${failures} NIX PROFILE CHECK(S) FAILED`)
console.log('============================================================')
process.exit(failures === 0 ? 0 : 1)

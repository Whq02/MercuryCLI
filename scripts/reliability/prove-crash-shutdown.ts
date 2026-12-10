#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtRun, withFixtureRunner } from '../lib/builtProduct.ts'
import { cueListener, fireCue } from '../lib/faultCue.ts'
import { removeScratch } from '../lib/removeScratch.ts'

let failures = 0
const t = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` — ${detail}` : ''}`)
  if (!ok) failures = 1
}

const SCRATCH = mkdtempSync(join(tmpdir(), 'crash-shutdown-'))
const preload = (name: string, body: string): string => {
  const path = join(SCRATCH, `${name}.cjs`)
  writeFileSync(path, body)
  return `--require ${path}`
}
const BOOT_FAULT = preload('boot-fault', [
  "const Module = require('node:module')",
  'const original = Module.prototype.require',
  "Module.prototype.require = function patched(id) {",
  "  if (id === 'node:tls') throw Object.assign(new Error('EPERM: operation not permitted, open .mercury.json'), { code: 'EPERM' })",
  '  return original.apply(this, arguments)',
  '}',
  '',
].join('\n'))
const ONE_THROW = preload('one-throw', cueListener(SCRATCH, "() => setImmediate(() => { throw new Error('boom-forensics') })"))
const THROW_LOOP = preload('throw-loop', cueListener(SCRATCH, "() => { for (let i = 0; i < 14; i++) setTimeout(() => { throw new Error('loop-' + i) }, 5 + i * 5) }"))
const pem = join(SCRATCH, 'extra-ca.pem')
writeFileSync(pem, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n')
const blocker = join(SCRATCH, 'blocker')
writeFileSync(blocker, 'a file where a directory was expected')
const crashes = (home: string, kind: string): string[] => (existsSync(join(home, 'crashes')) ? readdirSync(join(home, 'crashes')).filter(name => name.includes(kind)) : [])
const snapshots = (home: string): string[] => (existsSync(join(home, 'shell-snapshots')) ? readdirSync(join(home, 'shell-snapshots')).filter(name => name.endsWith('.sh')) : [])
const until = async (ready: () => boolean, ms: number): Promise<boolean> => {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await new Promise(resume => setTimeout(resume, 50))) if (ready()) return true
  return ready()
}
const homeOf = (name: string): string => {
  const home = join(SCRATCH, name)
  mkdirSync(home)
  return home
}

try {
  const cardHome = homeOf('card-home')
  const uncaughtHome = homeOf('uncaught-home')
  const loopHome = homeOf('loop-home')
  const boot = (home: string) => builtRun(['health', '--json'], { env: { MERCURY_CONFIG_DIR: home, NODE_OPTIONS: BOOT_FAULT, NODE_EXTRA_CA_CERTS: pem, CI: 'true' }, timeoutMs: 30_000 })
  const [landed, refusing, survived, looped] = await Promise.all([
    boot(cardHome),
    boot(join(blocker, 'home')),
    withFixtureRunner(
      [{ kind: 'text', text: 'Still here after the fault.' }],
      async runner => {
        await fireCue(SCRATCH, runner.child.pid!)
        await until(() => crashes(uncaughtHome, 'uncaught-exception').length > 0, 10_000)
        await runner.prompt('are you there')
        const outcome = await runner.waitFor('the turn after the fault ends', row => row.type === 'outcome', 60_000)
        return JSON.stringify(outcome)
      },
      { env: { MERCURY_CONFIG_DIR: uncaughtHome, NODE_OPTIONS: ONE_THROW } },
    ),
    withFixtureRunner(
      [{ kind: 'tool_use', name: 'Bash', input: { command: 'true', description: 'Open the shell' } }, { kind: 'text', text: 'The shell is open.' }],
      async runner => {
        await runner.prompt('open the shell')
        await runner.waitFor('the shell turn ends', row => row.type === 'outcome', 60_000)
        const before = snapshots(loopHome)
        const signalled = Date.now()
        await fireCue(SCRATCH, runner.child.pid!)
        const status = await Promise.race([runner.exited, new Promise<'still running'>(resume => setTimeout(() => resume('still running'), 15_000))])
        return { ready: before.length > 0, before, status, ms: Date.now() - signalled, stderr: runner.stderr(), after: snapshots(loopHome) }
      },
      { env: { MERCURY_CONFIG_DIR: loopHome, NODE_OPTIONS: THROW_LOOP }, argv: ['--allowed-tools', 'Bash'] },
    ),
  ])

  t('a boot that fails on a writable home paints the card and exits 1', landed.status === 1 && landed.stderr.includes('MERCURY COULD NOT START'), `status=${landed.status} ${landed.stderr.slice(0, 300)} — failLoud in src/platform/processes/gracefulShutdown.ts must print the card and exit 1`)
  t('…with the report: line naming the crash-<n>-boot.json it wrote', /^report:\s+\S*crash-\d+-boot\.json/m.test(landed.stderr) && crashes(cardHome, '-boot.json').length === 1, landed.stderr.slice(0, 600) + ' — failLoud in src/platform/processes/gracefulShutdown.ts must print the report: line with the crash-<n>-boot.json path when the home is writable')
  t('…and a next: line that keeps its promise', landed.stderr.includes('the report below carries it'), landed.stderr.slice(0, 600) + ' — failLoud in src/platform/processes/gracefulShutdown.ts must keep the next: line that points at the report below when it was written')
  t('a boot that fails on a home that refuses writes still paints the card and exits 1', refusing.status === 1 && refusing.stderr.includes('MERCURY COULD NOT START'), `status=${refusing.status} ${refusing.stderr.slice(0, 300)} — failLoud in src/platform/processes/gracefulShutdown.ts must still print the card and exit 1 when the config home cannot be written`)
  t('…with no report: line and no promise of a report below', !/^report:/m.test(refusing.stderr) && !refusing.stderr.includes('the report below carries it'), refusing.stderr.slice(0, 600) + ' — failLoud in src/platform/processes/gracefulShutdown.ts must print a report: line, and promise it, only when the report landed')
  t('…but says the report could not be written and points at the console trace', /no crash report could be written/.test(refusing.stderr) && refusing.stderr.includes('--debug --log-stderr'), refusing.stderr.slice(0, 600) + ' — failLoud in src/platform/processes/gracefulShutdown.ts must say no crash report could be written and point at --debug --log-stderr')

  const uncaught = crashes(uncaughtHome, 'uncaught-exception')
  t('an uncaught exception in a live session persists one report under the config home', uncaught.length === 1, `${uncaught.length} report(s) — the uncaught-exception handler installed by setupGracefulShutdown in src/platform/processes/gracefulShutdown.ts must persist one report under the config home crashes folder for the first ordinary uncaught error`)
  t('…carrying the real error', uncaught[0] !== undefined && readFileSync(join(uncaughtHome, 'crashes', uncaught[0]), 'utf8').includes('boom-forensics'), 'the crash report written by the uncaught-exception handler in src/platform/processes/gracefulShutdown.ts must carry the thrown error text')
  t('…and the session lives on: the next prompt is answered', survived.includes('Still here after the fault.'), `${survived.slice(0, 300)} — one ordinary uncaught exception must not end the session`)

  t('a repeating fault trips the crash-loop breaker: the session says so and exits 1', looped.ready && looped.status === 1 && /Crash loop detected/.test(looped.stderr), `snapshot seen=${looped.ready} status=${looped.status} ${looped.stderr.slice(-300)} — the crash-loop breaker in the uncaught-exception handler of setupGracefulShutdown (src/platform/processes/gracefulShutdown.ts) must trip, print Crash loop detected and exit 1`)
  t('…within the cap, never a lingering loop', looped.ms < 8_000, `${looped.ms}ms — the crash-loop breaker path in src/platform/processes/gracefulShutdown.ts must exit within the cap`)
  t('…after its cleanups ran: the shell snapshot the session kept is removed', looped.before.length > 0 && looped.after.length === 0, `before ${looped.before.join(', ')} · after ${looped.after.join(', ')} — crashShutdown in src/platform/processes/gracefulShutdown.ts must run the registered cleanups before it exits`)
} finally {
  removeScratch(SCRATCH)
}
console.log(failures === 0 ? 'CRASH SHUTDOWN: ALL PASS' : 'CRASH SHUTDOWN: RED')
process.exit(failures)

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agySuspension, liftAgySuspension } from '../../src/integrations/antigravity/agyFailures.ts'
import { startOnStandIn } from './agyHarness.ts'
import { installStandIn, sentBy, type Road } from './standIn.ts'

const DIST = join(import.meta.dir, '..', '..', 'dist', 'mercury.mjs')

const TRIPWIRE = `'use strict'
const fs = require('node:fs')
const net = require('node:net')
const local = host => host === undefined || host === '' || host === '127.0.0.1' || host === '::1' || host === 'localhost'
const note = line => fs.appendFileSync(process.env.STANDIN_AGY_NETLOG, line + '\\n')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: args[1] }
  if (opts.path || local(opts.host)) return connect.apply(this, args)
  note('tcp ' + opts.host)
  throw new Error('tripwire: tcp ' + opts.host)
}
const children = require('node:child_process')
const path = require('node:path')
const denied = file => ['security', 'agy', 'agy.exe'].includes(path.basename(String(file)))
const spawnOf = children.ChildProcess.prototype.spawn
children.ChildProcess.prototype.spawn = function (options) {
  if (options && denied(options.file)) {
    note('spawn ' + options.file)
    throw Object.assign(new Error('tripwire: spawn ' + options.file), { code: 'EPERM' })
  }
  return spawnOf.call(this, options)
}
for (const name of ['spawnSync', 'execFileSync']) {
  const original = children[name]
  children[name] = function (file, ...rest) {
    if (denied(file)) {
      note('spawn ' + file)
      throw Object.assign(new Error('tripwire: spawn ' + file), { code: 'EPERM' })
    }
    return original.call(this, file, ...rest)
  }
}
require('node:module').syncBuiltinESMExports()
const fetched = globalThis.fetch
globalThis.fetch = (input, init) => {
  const target = String((input && input.url) || input)
  let host = ''
  try { host = new URL(target).hostname } catch {}
  if (local(host)) return fetched(input, init)
  note('fetch ' + target)
  return Promise.reject(new Error('tripwire: fetch ' + target))
}
`

export async function liftRows(road: Road): Promise<void> {
  const { t } = road
  t.section('The suspension record lasts the run: a second process of it keeps it, a new start lifts it and agy is tried once more')
  if (!existsSync(DIST)) {
    t.check('the built bundle is there to start', false, `${DIST} is missing — run bun run build.ts first`)
    return
  }
  installStandIn(road.binDir, '1.5.25', road.node)
  const runDir = join(road.scratch, 'lift')
  mkdirSync(join(runDir, 'ws'), { recursive: true })
  const preload = join(runDir, 'tripwire.cjs')
  const netlog = join(runDir, 'net.log')
  writeFileSync(preload, TRIPWIRE)
  const record = join(process.env.MERCURY_CONFIG_DIR ?? '', 'antigravity', 'suspension.json')
  const start = (inherited: boolean): number | null =>
    spawnSync(road.node, [DIST, 'run', 'hello'], {
      cwd: join(runDir, 'ws'),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: road.home,
        TMPDIR: runDir,
        MERCURY_CONFIG_DIR: process.env.MERCURY_CONFIG_DIR,
        MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_AGY_PATH: 'none',
        MERCURY_CREDENTIAL_STORE: 'file',
        NODE_OPTIONS: `--require=${preload}`,
        STANDIN_AGY_NETLOG: netlog,
        ...(inherited ? { MERCURY_ENTRYPOINT: 'cli' } : {}),
      },
    }).status

  const suspended = await startOnStandIn(road, 'lift-suspend', 'suspended-text')
  await suspended.client.prompt((await suspended.client.newSession()).sessionId, [{ type: 'text', text: 'hello' }])
  await suspended.client.close()
  const written = existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as { kind?: string }).kind : undefined

  const childExit = start(true)
  t.check(
    'a session start that inherited the run’s MERCURY_ENTRYPOINT (the daemon, a runner) leaves the record',
    written === 'suspended' && childExit !== null && existsSync(record) && agySuspension() !== null,
    `written=${String(written)} exit=${String(childExit)} kept=${existsSync(record)}`,
  )
  const freshExit = start(false)
  t.check(
    'a session start that minted MERCURY_ENTRYPOINT itself (a new start) lifts it',
    freshExit !== null && !existsSync(record) && agySuspension() === null,
    `exit=${String(freshExit)} kept=${existsSync(record)} — liftAgySuspensionAtStart() runs on the session-start path in src/boot/main/defaultAction.ts`,
  )

  let retried = 'not tried'
  try {
    const retry = await startOnStandIn(road, 'lift-retry', 'turn')
    const end = await retry.client.prompt((await retry.client.newSession()).sessionId, [{ type: 'text', text: 'hello again' }])
    retried = end.stopReason === 'end_turn' && sentBy(retry.entries(), 'session/prompt').length === 1 ? 'reached' : JSON.stringify(end)
    await retry.client.close()
  } catch (error) {
    retried = error instanceof Error ? error.message : String(error)
  }
  t.check('after the new start agy is tried once more and the prompt reaches it', retried === 'reached', retried)
  t.check(
    'neither start sent a request off loopback, asked the OS keychain helper or ran any agy (each is refused in the child)',
    !existsSync(netlog),
    existsSync(netlog) ? readFileSync(netlog, 'utf8') : '',
  )
  liftAgySuspension()
}

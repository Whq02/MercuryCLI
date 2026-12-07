import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suspensionRows } from './suspension-rows.ts'
import { homeEnv, installStandIn, type Road } from './standIn.ts'

const DIST = process.env.MERCURY_PROOF_DIST ?? join(import.meta.dir, '..', '..', 'dist', 'mercury.mjs')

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
const denied = file => path.basename(String(file)) === 'security' || (['agy', 'agy.exe'].includes(path.basename(String(file))) && file !== process.env.MERCURY_AGY_PATH)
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
  const shim = installStandIn(road.binDir, '1.5.25', road.node)
  const runDir = join(road.scratch, 'lift')
  mkdirSync(join(runDir, 'ws'), { recursive: true })
  const preload = join(runDir, 'tripwire.cjs')
  const netlog = join(runDir, 'net.log')
  writeFileSync(preload, TRIPWIRE)
  await suspensionRows(road, DIST, {
    PATH: process.env.PATH,
    ...homeEnv(road.home),
    TMPDIR: runDir,
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_AGY_PATH: shim,
    MERCURY_CREDENTIAL_STORE: 'file',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    NODE_OPTIONS: `--require=${preload}`,
    STANDIN_AGY_NETLOG: netlog,
  }, join(runDir, 'ws'))
  t.check(
    'no headless run sent a request off loopback, asked the OS keychain helper or ran any agy but its stand-in',
    !existsSync(netlog),
    existsSync(netlog) ? readFileSync(netlog, 'utf8') : '',
  )
}

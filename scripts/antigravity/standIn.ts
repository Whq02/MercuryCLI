import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import tls from 'node:tls'
import { checker } from '../engine-durability/harness.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

export const STAND_IN_SCRIPT = join(import.meta.dir, 'stand-in-agy.mjs')
const SCRATCH_ENV = 'STANDIN_AGY_PROOF_SCRATCH'
const NODE_ENV = 'STANDIN_AGY_NODE'

export function scratchHomeRun(prefix: string): { scratch: string; home: string; node: string } {
  const pinned = process.env[SCRATCH_ENV]
  if (pinned !== undefined && process.env.HOME === join(pinned, 'home')) {
    return { scratch: pinned, home: join(pinned, 'home'), node: process.env[NODE_ENV] ?? nodeBinPath() }
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)))
  mkdirSync(join(scratch, 'home'), { recursive: true })
  const node = nodeBinPath()
  const child = spawnSync(process.execPath, [Bun.main, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, PATH: [join(scratch, 'bin'), process.env.PATH].join(delimiter), HOME: join(scratch, 'home'), [SCRATCH_ENV]: scratch, [NODE_ENV]: node },
  })
  removeScratch(scratch)
  process.exit(child.status ?? 1)
}

export interface Road {
  t: ReturnType<typeof checker>
  scratch: string
  home: string
  node: string
  binDir: string
  workspace: string
  version: string
  nextLog: (label: string) => string
  trips: string[]
  geminiTouched: string[]
}

export function openRoad(prefix: string): Road {
  const { scratch, home, node } = scratchHomeRun(prefix)
  const version = (JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')) as { version: string }).version
  ;(globalThis as { MACRO?: { VERSION: string } }).MACRO = { VERSION: version }
  const binDir = join(scratch, 'bin')
  const workspace = join(scratch, 'workspace')
  const logs = join(scratch, 'logs')
  for (const dir of [binDir, workspace, logs, join(scratch, 'config')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(workspace, 'hello.txt'), 'hello\n')
  process.env.MERCURY_CONFIG_DIR = join(scratch, 'config')
  process.env.PATH = [binDir, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter)
  for (const key of Object.keys(process.env)) {
    if (/^(AGY_|GEMINI_|GOOGLE_)/.test(key) || key === 'SSH_TTY') delete process.env[key]
  }
  process.env.MERCURY_AGY_PATH = join(binDir, 'agy')
  let logSeq = 0
  return {
    t: checker(),
    scratch,
    home,
    node,
    binDir,
    workspace,
    version,
    nextLog: label => join(logs, `${++logSeq}-${label}.jsonl`),
    trips: installTripwire().trips,
    geminiTouched: installFolderSpy(join(home, '.gemini')).touched,
  }
}

export function installStandIn(binDir: string, version: string, runtime: string): string {
  mkdirSync(binDir, { recursive: true })
  const shim = join(binDir, 'agy')
  writeFileSync(shim, `#!/bin/sh\nexec "${runtime}" "${STAND_IN_SCRIPT}" "$0" "${version}" "$@"\n`)
  chmodSync(shim, 0o755)
  return shim
}

export function shimVersion(shim: string): string | null {
  return /"([0-9]+\.[0-9]+\.[0-9]+)" "\$@"/.exec(readFileSync(shim, 'utf8'))?.[1] ?? null
}

export interface StandInEntry {
  dir: 'in' | 'out' | 'meta'
  pid: number
  version: string
  at: number
  event?: string
  argv?: string[]
  cwd?: string
  env?: string[]
  msg?: {
    id?: string | number
    method?: string
    params?: Record<string, unknown>
    result?: Record<string, unknown>
    error?: { code?: number; message?: string; data?: unknown }
  }
  [key: string]: unknown
}

export function readStandInLog(path: string): StandInEntry[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as StandInEntry)
}

export const sentBy = (entries: StandInEntry[], method?: string): StandInEntry[] =>
  entries.filter(e => e.dir === 'in' && typeof e.msg?.method === 'string' && (method === undefined || e.msg.method === method))

export const metaOf = (entries: StandInEntry[], event: string): StandInEntry[] =>
  entries.filter(e => e.dir === 'meta' && e.event === event)

const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost'])

export function installTripwire(): { trips: string[] } {
  const trips: string[] = []
  const originalConnect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0]
    const opts = (typeof first === 'object' && first !== null ? first : { port: first, host: args[1] }) as { path?: string; host?: string; port?: unknown }
    if (opts.path || LOOPBACK.has(opts.host ?? 'localhost')) return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args)
    trips.push(`tcp ${opts.host}:${String(opts.port)}`)
    throw new Error(`tripwire: tcp ${opts.host}`)
  } as typeof net.Socket.prototype.connect
  const originalTls = tls.connect
  ;(tls as { connect: unknown }).connect = (...args: unknown[]) => {
    const first = args[0]
    const opts = (typeof first === 'object' && first !== null ? first : { port: first, host: args[1] }) as { host?: string; servername?: string }
    const host = opts.host ?? opts.servername ?? 'localhost'
    if (LOOPBACK.has(host)) return (originalTls as (...a: unknown[]) => unknown)(...args)
    trips.push(`tls ${host}`)
    throw new Error(`tripwire: tls ${host}`)
  }
  syncBuiltinESMExports()
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let host = ''
    try {
      host = new URL(target).hostname
    } catch {
      host = target
    }
    if (LOOPBACK.has(host)) return originalFetch(input, init)
    trips.push(`fetch ${target}`)
    return Promise.reject(new Error(`tripwire: fetch ${target}`))
  }) as typeof fetch
  return { trips }
}

export function installFolderSpy(folder: string): { touched: string[] } {
  const touched: string[] = []
  const root = resolve(folder)
  const watch = (value: unknown): void => {
    const path = typeof value === 'string' ? value : value instanceof URL ? value.pathname : Buffer.isBuffer(value) ? value.toString() : null
    if (path === null) return
    const full = resolve(path)
    if (full === root || full.startsWith(root + sep)) touched.push(full)
  }
  const target = fs as unknown as Record<string, (...a: unknown[]) => unknown>
  for (const name of ['openSync', 'readFileSync', 'existsSync', 'statSync', 'lstatSync', 'readdirSync', 'accessSync', 'open', 'readFile', 'stat', 'readdir', 'access']) {
    const original = target[name]
    if (typeof original !== 'function') continue
    target[name] = (...args: unknown[]) => {
      watch(args[0])
      return original.apply(fs, args)
    }
  }
  const promises = fs.promises as unknown as Record<string, (...a: unknown[]) => unknown>
  for (const name of ['open', 'readFile', 'stat', 'readdir', 'access']) {
    const original = promises[name]
    if (typeof original !== 'function') continue
    promises[name] = (...args: unknown[]) => {
      watch(args[0])
      return original.apply(fs.promises, args)
    }
  }
  syncBuiltinESMExports()
  return { touched }
}

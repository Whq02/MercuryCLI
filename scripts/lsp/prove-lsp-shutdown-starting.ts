#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

const SCRATCH = mkdtempSync(path.join(tmpdir(), 'lsp-shutdown-starting-'))
process.env.MERCURY_CONFIG_DIR = path.join(SCRATCH, 'home')
mkdirSync(process.env.MERCURY_CONFIG_DIR, { recursive: true })
process.env.NODE_ENV = 'test'
delete process.env.MERCURY_LSP
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const SRC = process.env.PROVE_SRC ?? path.join(import.meta.dir, '../../src')
const FAKE = path.join(import.meta.dir, 'fixtures', 'fake-lsp-server.mjs')
const PROJECT = path.join(SCRATCH, 'proj')
mkdirSync(PROJECT, { recursive: true })
const PID_FILE = path.join(SCRATCH, 'pids')

let failures = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const pids = (): number[] => (existsSync(PID_FILE) ? readFileSync(PID_FILE, 'utf8').split('\n').filter(Boolean).map(Number) : [])
const newestPid = (): number | undefined => pids()[pids().length - 1]
async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (cond()) return true
    await sleep(25)
  }
  return cond()
}

process.env.MERCURY_LSP_SERVERS = JSON.stringify({
  fakeslow: {
    command: process.execPath,
    args: [FAKE],
    extensionToLanguage: { '.fake': 'fake' },
    transport: 'stdio',
    env: { FAKE_LSP_MODE: 'slow-init', FAKE_LSP_INIT_DELAY_MS: '1500', FAKE_LSP_PID_FILE: PID_FILE },
    workspaceFolder: PROJECT,
    startupTimeout: 8000,
    shutdownTimeout: 1500,
  },
})

const { enableConfigs } = await import(path.join(SRC, 'platform/settings/config.ts'))
enableConfigs()
const { createLSPServerManager } = await import(path.join(SRC, 'integrations/lsp/LSPServerManager.ts'))

type Manager = {
  initialize(): Promise<void>
  shutdown(): Promise<void>
  openFile(p: string, content: string): Promise<void>
  getAllServers(): Map<string, { state: string; stop(): Promise<void> }>
}
async function fresh(): Promise<Manager> {
  const manager = createLSPServerManager() as Manager
  await manager.initialize()
  return manager
}
const keyOf = (manager: Manager, name: string): string =>
  [...manager.getAllServers().keys()].find(k => k === name || k.endsWith(`:${name}`)) ?? name
const file = (name: string): string => {
  const p = path.join(PROJECT, name)
  writeFileSync(p, 'fake content\n')
  return p
}
const settle = async (p: Promise<unknown>, ms: number): Promise<'settled' | 'hung'> =>
  Promise.race([p.then(() => 'settled' as const, () => 'settled' as const), sleep(ms).then(() => 'hung' as const)])

section('§1 a shutdown during the handshake ends the child')
{
  const manager = await fresh()
  const server = manager.getAllServers().get(keyOf(manager, 'fakeslow'))
  check('the fake server is registered', server !== undefined, [...manager.getAllServers().keys()].join(','))
  const opening = manager.openFile(file('a.fake'), 'x')
  opening.catch(() => {})
  check('the open leaves the server starting', await until(() => server?.state === 'starting', 3_000), `state ${server?.state}; openFile should start the server through readyFor in src/integrations/lsp/LSPServerManager.ts and leave it starting for the 1500ms init delay of scripts/lsp/fixtures/fake-lsp-server.mjs`)
  check('the child was spawned (its pid is on record)', await until(() => newestPid() !== undefined, 3_000), 'no pid reached the pid file; the fake server writes it from FAKE_LSP_PID_FILE (scripts/lsp/fixtures/fake-lsp-server.mjs) once LSPServerInstance.start in src/integrations/lsp/LSPServerInstance.ts spawns it')
  const pid = newestPid() as number
  check('precondition: the child is alive mid-handshake', alive(pid), `pid ${pid} already exited before shutdown; check the fake server startup in scripts/lsp/fixtures/fake-lsp-server.mjs`)
  const t0 = Date.now()
  await manager.shutdown()
  check('shutdown settles promptly', Date.now() - t0 < 6_000, `${Date.now() - t0}ms; shutdown in src/integrations/lsp/LSPServerManager.ts should stop a starting server (stop in src/integrations/lsp/LSPServerInstance.ts) instead of waiting out the handshake`)
  check('the starting child is gone after shutdown', await until(() => !alive(pid), 5_000), `pid ${pid} still alive; shutdown in src/integrations/lsp/LSPServerManager.ts must end a child that is still starting`)
  check('the in-flight open settles (rejects or resolves) — never a hang', (await settle(opening, 6_000)) === 'settled', 'the open stayed pending after shutdown; the start in src/integrations/lsp/LSPServerInstance.ts must reject or resolve when its child is stopped')
  check('the registry is clear', manager.getAllServers().size === 0, `${manager.getAllServers().size} server(s) left; shutdown in src/integrations/lsp/LSPServerManager.ts must clear its servers map`)
}

section('§2 a shutdown during a stop in flight waits it out')
{
  const manager = await fresh()
  const server = manager.getAllServers().get(keyOf(manager, 'fakeslow')) as { state: string; stop(): Promise<void> }
  await manager.openFile(file('b.fake'), 'y')
  check('the server is running', server.state === 'running', `state ${server.state}; openFile should leave the fake server running once its handshake ends (src/integrations/lsp/LSPServerInstance.ts, start)`)
  const pid = newestPid() as number
  const stopping = server.stop()
  check('the server is stopping', server.state === 'stopping', `state ${server.state}; stop in src/integrations/lsp/LSPServerInstance.ts should set the state to stopping before it first awaits`)
  await manager.shutdown()
  check('shutdown returned only once the child was gone', !alive(pid), `pid ${pid} still alive; shutdown in src/integrations/lsp/LSPServerManager.ts must await a stop already in flight, as stop in src/integrations/lsp/LSPServerInstance.ts returns inFlightStop`)
  check('the stop in flight settled', (await settle(stopping, 3_000)) === 'settled', 'the stop stayed pending; runStop in src/integrations/lsp/LSPServerInstance.ts must always reach stopped or error')
  check('the server reads stopped', server.state === 'stopped', `state ${server.state}; runStop in src/integrations/lsp/LSPServerInstance.ts should set stopped once the client has stopped`)
}

section('§3 control: a running server is stopped as before')
{
  const manager = await fresh()
  await manager.openFile(file('c.fake'), 'z')
  const pid = newestPid() as number
  check('precondition: alive while running', alive(pid), `pid ${pid} is not alive after openFile; check the fake server in scripts/lsp/fixtures/fake-lsp-server.mjs`)
  await manager.shutdown()
  check('the running child is gone after shutdown', await until(() => !alive(pid), 5_000), `pid ${pid} still alive; shutdown in src/integrations/lsp/LSPServerManager.ts must stop every server that is not stopped`)
}

section('§4 a stop while a start is under way wins: no child outlives it, and the start it cut short is not counted as a failed start')
{
  const { createLSPServerInstance } = await import(path.join(SRC, 'integrations/lsp/LSPServerInstance.ts'))
  type Instance = { state: string; lastError: Error | undefined; start(): Promise<void>; stop(): Promise<unknown>; restart(): Promise<unknown> }
  const instance = (name: string): Instance =>
    createLSPServerInstance(name, {
      command: process.execPath,
      args: [FAKE],
      extensionToLanguage: { '.fake': 'fake' },
      transport: 'stdio',
      env: { FAKE_LSP_MODE: 'slow-init', FAKE_LSP_INIT_DELAY_MS: '1500', FAKE_LSP_PID_FILE: PID_FILE },
      workspaceFolder: PROJECT,
      startupTimeout: 8000,
      shutdownTimeout: 1500,
      scope: 'dynamic',
      source: 'shutdown-starting-proof',
    })
  const stopHint = 'start in src/integrations/lsp/LSPServerInstance.ts must notice a stop that ran while it awaited (a stop count on the server record, read after every await), end the child it spawned and leave state, initFailures and lastError to stop; stop must wait for that start to unwind'
  const spawnedSince = (count: number): number[] => pids().slice(count)
  const shown = (server: Instance, children: number[]): string => `state ${server.state}, lastError ${server.lastError?.message ?? 'none'}, children ${children.map(pid => `${pid}:${alive(pid) ? 'alive' : 'gone'}`).join(',') || 'none'}`

  const early = instance('early-stop')
  const earlyCount = pids().length
  const earlyStart = early.start()
  earlyStart.catch(() => {})
  await early.stop()
  const earlySettled = await settle(earlyStart, 12_000)
  check('a stop before the child is spawned leaves no child and no running server', earlySettled === 'settled' && early.state === 'stopped' && spawnedSince(earlyCount).every(pid => !alive(pid)), `${shown(early, spawnedSince(earlyCount))}; ${stopHint}`)
  await early.stop()

  const mid = instance('handshake-stop')
  const midCount = pids().length
  const midStart = mid.start()
  midStart.catch(() => {})
  check('precondition: the child is spawned and in its handshake', await until(() => spawnedSince(midCount).length > 0, 3_000) && mid.state === 'starting', shown(mid, spawnedSince(midCount)))
  await mid.stop()
  const midSettled = await settle(midStart, 6_000)
  check('a stop during the handshake ends stopped with its child gone, not in error', midSettled === 'settled' && mid.state === 'stopped' && mid.lastError === undefined && spawnedSince(midCount).every(pid => !alive(pid)), `${shown(mid, spawnedSince(midCount))}; ${stopHint}`)
  const again = await mid.start().then(() => 'started', (error: Error) => error.message)
  check('the server starts again at once: the stop was not counted as a failed start', again === 'started' && mid.state === 'running', `${again}; ${shown(mid, spawnedSince(midCount))}; ${stopHint}`)
  await mid.stop()

  const turned = instance('restart-starting')
  const turnedCount = pids().length
  const turnedStart = turned.start()
  turnedStart.catch(() => {})
  await until(() => spawnedSince(turnedCount).length > 0, 3_000)
  const restarted = await turned.restart().then(() => 'restarted', (error: Error) => error.message)
  const children = spawnedSince(turnedCount)
  check('a restart while the server is starting brings it up running on one live child', restarted === 'restarted' && turned.state === 'running' && children.filter(alive).length === 1, `${restarted}; ${shown(turned, children)}; ${stopHint}`)
  await turned.stop()
  check('no child of this section outlives its stop', await until(() => spawnedSince(earlyCount).every(pid => !alive(pid)), 5_000), shown(turned, spawnedSince(earlyCount)))
}

rmSync(SCRATCH, { recursive: true, force: true })
console.log(failures === 0 ? '\nprove-lsp-shutdown-starting: ALL PASS' : `\nprove-lsp-shutdown-starting: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)

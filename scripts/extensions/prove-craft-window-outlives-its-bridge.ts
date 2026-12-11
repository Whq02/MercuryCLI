#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import type { StdioClientTransport } from '../../src/integrations/mcp-shapes/sdk.ts'
import { endStdioTree } from '../../src/integrations/mcp/client/transports.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { shippedExtension } from '../lib/shippedExtension.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('craft-window-outlives-its-bridge', 'the POSIX process tree; Windows ends a tree with taskkill')
}

const CAUSE = 'a Craft window is launched by its bridge; Mercury ends the bridge with its whole tree when it closes, reconnects or restarts the link, so the window must start outside that tree: launchApp in src/integrations/extensions/bundled/shared/launch.mjs'
const LATE_CAUSE = "Node does not promise a child's last message before its exit; the launch must resolve on the launcher's message and fail only once the launcher's channel has closed with no pid: launchApp in src/integrations/extensions/bundled/shared/launch.mjs"
const LATE_MS = 300
const node = nodeBinPath()
const scratch = mkdtempSync(join(tmpdir(), 'craft-window-'))
let failures = 0
const loose: number[] = []

function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function parentOf(pid: number): number | null {
  try {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim())
  } catch {
    return null
  }
}

const settle = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise<void>(done => server.close(() => done()))
  return port
}

type Lines = Array<Record<string, unknown>>

function recordOf(path: string): Lines {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
}

const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
const app = join(scratch, 'stand-in-app.mjs')
writeFileSync(app, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs'
if (process.argv.includes('--version')) {
  console.log(process.env.STAND_IN_VERSION)
  process.exit(0)
}
const record = process.env.STAND_IN_RECORD
writeFileSync(record, JSON.stringify({ pid: process.pid, ppid: process.ppid }) + '\\n')
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    appendFileSync(record, JSON.stringify({ ended: signal }) + '\\n')
    process.exit(0)
  })
}
setInterval(() => {}, 1000)
`, { mode: 0o755 })
const bridge = join(scratch, 'stand-in-bridge.mjs')
writeFileSync(bridge, `import { spawn } from 'node:child_process'
const [installer, context] = process.argv.slice(2)
const { adapter } = await import(installer)
const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
process.stdout.write(JSON.stringify({ server: server.pid }) + '\\n')
adapter.launch({ ...JSON.parse(context), signal: new AbortController().signal }).catch(error => process.stdout.write(JSON.stringify({ launch: error.message }) + '\\n'))
setInterval(() => {}, 1000)
`)
const lateMessage = join(scratch, 'late-message.cjs')
writeFileSync(lateMessage, `if (typeof process.send === 'function') {
  const { spawn } = require('node:child_process')
  process.send = (message, callback) => {
    const write = 'setTimeout(() => require("node:fs").writeSync(3, ' + JSON.stringify(JSON.stringify(message) + '\\n') + '), ${LATE_MS})'
    spawn(process.execPath, ['-e', write], { stdio: ['ignore', 'ignore', 'ignore', 3], env: {} }).unref()
    callback?.()
    return true
  }
}
`)
const standInLaunch = join(scratch, 'stand-in-launch.mjs')
writeFileSync(standInLaunch, `const [launcher, app] = process.argv.slice(2)
const { launchApp } = await import(launcher)
const say = line => process.stdout.write(JSON.stringify(line) + '\\n')
launchApp(app, []).then(started => say({ launched: started.pid }), error => say({ launch: error.message }))
setInterval(() => {}, 1000)
`)

async function leg(id: 'photocraft' | 'filmcraft' | 'lightcraft'): Promise<void> {
  const title = id[0]!.toUpperCase() + id.slice(1).replace('craft', 'Craft')
  console.log(`\n§ ${title}: craft_connect launches the window, then Mercury closes the link the way /exit, /mcp reconnect and a daemon restart do`)
  const root = join(scratch, id)
  const delivered = shippedExtension(id, join(root, 'extension'))
  const installer = pathToFileURL(join(delivered, 'server', 'install.mjs')).href
  const { adapter } = (await import(installer)) as { adapter: { version: string } }
  const dataDir = join(root, 'data')
  const folders = { read: join(root, 'pictures'), write: join(root, 'outputs'), library: join(root, 'library') }
  for (const folder of [dataDir, ...Object.values(folders)]) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const record = join(root, 'app-record.jsonl')
  const input = id === 'photocraft' ? { mode: 'launch', readRoot: folders.read, writeRoot: folders.write } : id === 'lightcraft' ? { mode: 'launch', library: folders.library } : { mode: 'launch' }
  const context = { endpoint: `127.0.0.1:${await freePort()}`, dataDir, installation: { gui: app, cli: app, root }, input }
  const child = spawn(node, [bridge, installer, JSON.stringify(context)], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, STAND_IN_RECORD: record, STAND_IN_VERSION: `${id} ${adapter.version}` },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const said: Lines = []
  createInterface({ input: child.stdout! }).on('line', line => said.push(JSON.parse(line) as Record<string, unknown>))
  const deadline = Date.now() + 15000
  while (Date.now() < deadline && (recordOf(record).length === 0 || said.length === 0)) await settle(100)
  const started = recordOf(record)[0]
  const server = said.find(line => typeof line.server === 'number')?.server as number | undefined
  check(`${title}: the launch started the window (the stand-in app recorded its pid)`, started !== undefined, `nothing recorded; the bridge said ${JSON.stringify(said)}`)
  if (started === undefined || server === undefined) return
  const pid = started.pid as number
  loose.push(pid)
  await settle(300)
  await endStdioTree(`${id}-bridge`, { pid: child.pid } as unknown as StdioClientTransport)
  await settle(800)
  check(`${title}: the bridge itself ended`, child.pid !== undefined && !running(child.pid), `pid ${child.pid} still runs`)
  check(`${title}: the bridge's own command server ended with it`, !running(server), `pid ${server} still runs`)
  const ended = recordOf(record).find(line => typeof line.ended === 'string')?.ended
  check(`${title}: the window outlived the bridge, and no signal reached it`, running(pid) && ended === undefined, `${CAUSE}. The stand-in window ${running(pid) ? 'still runs' : 'is gone'}${ended === undefined ? '' : `, ended by ${String(ended)}`}`)
  const parent = parentOf(pid)
  check(`${title}: the window's parent is no Mercury process (ppid ${parent})`, parent !== null && parent !== child.pid && parent !== process.pid, CAUSE)
}

async function lateLeg(): Promise<void> {
  console.log(`\n§ The launcher's end reaches the bridge before its message (the launcher's send is handed to a process that writes it ${LATE_MS} ms after the launcher exits)`)
  const root = join(scratch, 'late')
  mkdirSync(root, { recursive: true })
  const delivered = shippedExtension('photocraft', join(root, 'extension'))
  const record = join(root, 'app-record.jsonl')
  const child = spawn(node, [standInLaunch, pathToFileURL(join(delivered, 'shared', 'launch.mjs')).href, app], {
    env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(lateMessage)}`, STAND_IN_RECORD: record },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const said: Lines = []
  createInterface({ input: child.stdout! }).on('line', line => said.push(JSON.parse(line) as Record<string, unknown>))
  const deadline = Date.now() + 15000
  while (Date.now() < deadline && (recordOf(record).length === 0 || said.length === 0)) await settle(100)
  await settle(LATE_MS + 500)
  const started = recordOf(record)[0]
  if (started !== undefined) loose.push(started.pid as number)
  check(`the shared launcher answered with the window's pid (the bridge heard ${JSON.stringify(said)})`, started !== undefined && said.length === 1 && said[0]!.launched === started.pid, `${LATE_CAUSE}. The stand-in window ${started === undefined ? 'did not start' : `runs as pid ${String(started.pid)}`}`)
  child.kill('SIGKILL')
}

try {
  for (const id of ['photocraft', 'filmcraft', 'lightcraft'] as const) await leg(id)
  await lateLeg()
} finally {
  for (const pid of loose) if (running(pid)) process.kill(pid, 'SIGKILL')
  removeScratch(scratch)
}

console.log(`\n${failures === 0 ? '✅ craft-window-outlives-its-bridge PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)

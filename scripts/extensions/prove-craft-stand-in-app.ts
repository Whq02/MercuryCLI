#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import type { StdioClientTransport } from '../../src/integrations/mcp-shapes/sdk.ts'
import { endStdioTree } from '../../src/integrations/mcp/client/transports.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { shippedExtension } from '../lib/shippedExtension.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('craft-stand-in-app', 'the stand-in command server is a POSIX script and the window legs read the POSIX process tree; Windows ends a tree with taskkill')
}

type Schema = Record<string, unknown>
type ToolRow = { name: string; inputSchema: { properties: Record<string, Schema> } }
type Pin = { name: string; version: string; tag: string; repository: string; licenseFiles: string[]; platforms: Record<string, unknown> }
type Adapter = { id: string; title: string; version: string; pins: Pin[]; guiBasename: string; cliBasename: string }
type Reply = { result?: { content?: Array<{ text?: string }>; isError?: boolean } }

const SETTINGS_CAUSE = "an app documents these arguments as JSON objects but gives them no type, so the model sends a string the app refuses; the bridge's rewrite of the forwarded tool list types each argument the app documents as an object: withObjectArguments in src/integrations/extensions/bundled/shared/bootstrap.mjs, keyed on each adapter's objectArguments"
const LISTENING_CAUSE = "lsof ends with code 1 and prints nothing when no process listens on the port, and the attach passed that on as lsof's own failure line; the one lsof read answers with the bridge's sentence: lsofListeners in src/integrations/extensions/bundled/shared/control.mjs"
const WINDOW_CAUSE = 'a Craft window is launched by its bridge; Mercury ends the bridge with its whole tree when it closes, reconnects or restarts the link, so the window must start outside that tree: launchApp in src/integrations/extensions/bundled/shared/launch.mjs'
const LATE_CAUSE = "Node does not promise a child's last message before its exit; the launch must resolve on the launcher's message and fail only once the launcher's channel has closed with no pid: launchApp in src/integrations/extensions/bundled/shared/launch.mjs"
const LATE_MS = 300
const fixtures = join(import.meta.dir, 'fixtures', 'craft-tool-lists')
const node = nodeBinPath()
const scratch = mkdtempSync(join(tmpdir(), 'craft-stand-in-'))
let failures = 0
const loose: number[] = []

function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

async function shipped(section: string, id: 'photocraft' | 'filmcraft' | 'lightcraft'): Promise<{ root: string; delivered: string; installer: string; adapter: Adapter; dataDir: string; folders: { read: string; write: string; library: string } }> {
  const root = join(scratch, section, id)
  const delivered = shippedExtension(id, join(root, 'extension'))
  const installer = pathToFileURL(join(delivered, 'server', 'install.mjs')).href
  const { adapter } = (await import(installer)) as { adapter: Adapter }
  const dataDir = join(root, 'data')
  const folders = { read: join(root, 'pictures'), write: join(root, 'outputs'), library: join(root, 'library') }
  for (const folder of [dataDir, ...Object.values(folders)]) mkdirSync(folder, { recursive: true, mode: 0o700 })
  return { root, delivered, installer, adapter, dataDir, folders }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

function standInServer(tools: string, calls: string): string {
  return `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs')
const tools = JSON.parse(readFileSync(${JSON.stringify(tools)}, 'utf8'))
const answer = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
let buffer = ''
process.stdin.on('data', chunk => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, at)
    buffer = buffer.slice(at + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') answer(message.id, { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } })
    else if (message.method === 'tools/list') answer(message.id, { tools })
    else if (message.method === 'tools/call') {
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify(message.params) + '\\n')
      answer(message.id, { content: [{ type: 'text', text: 'ok' }] })
    }
  }
})
`
}

async function settings(id: 'photocraft' | 'filmcraft', fixture: string, objects: Array<[string, string]>, loose: Array<[string, string]>): Promise<void> {
  const { root, delivered, adapter, dataDir, folders } = await shipped('settings', id)
  const { hostPlatform, installPinned } = await import(pathToFileURL(join(delivered, 'shared', 'install.mjs')).href)
  const { runCraftBridge } = await import(pathToFileURL(join(delivered, 'shared', 'bootstrap.mjs')).href)
  console.log(`\n§ ${adapter.title} ${adapter.version}: the bridge forwards the app's own tool list (${fixture}) to the model`)
  const calls = join(root, 'calls.jsonl')
  const server = standInServer(join(fixtures, fixture), calls)
  const platform = hostPlatform() as string
  const archive = `${id}-${adapter.version}-stand-in.tar.gz`
  const release = Buffer.from(`${id} ${adapter.version} stand-in release`)
  const pin = { ...adapter.pins[0]!, platforms: { [platform]: { archive, url: `${adapter.pins[0]!.repository}/releases/download/${adapter.pins[0]!.tag}/${archive}`, sha256: sha256(release), bytes: release.length } } }
  const standIn = { ...adapter, pins: [pin] }
  const gui = platform.startsWith('darwin') ? `${adapter.guiBasename}.app/Contents/MacOS/${adapter.guiBasename}` : `bin/${adapter.guiBasename}`
  await installPinned(standIn, {
    dataDir,
    authorize: async () => true,
    fetcher: async () => new Response(release),
    extractor: async (_archive: string, unpack: string) => {
      for (const [path, body] of [[gui, server], [adapter.cliBasename, server], ...pin.licenseFiles.map(name => [name, `${name} of the stand-in release\n`])] as Array<[string, string]>) {
        await mkdir(dirname(join(unpack, path)), { recursive: true })
        await writeFile(join(unpack, path), body, { mode: 0o755 })
      }
    },
  })
  const input = new PassThrough()
  const output = new PassThrough()
  const replies = new Map<number, Record<string, unknown>>()
  createInterface({ input: output }).on('line', line => {
    const message = JSON.parse(line) as { id?: number }
    if (typeof message.id === 'number') replies.set(message.id, message)
  })
  const running = runCraftBridge(standIn, { dataDir, input, output })
  let next = 0
  const ask = async (method: string, params: unknown): Promise<Record<string, unknown>> => {
    const at = ++next
    input.write(JSON.stringify({ jsonrpc: '2.0', id: at, method, params }) + '\n')
    const deadline = Date.now() + 15000
    while (!replies.has(at) && Date.now() < deadline) await new Promise(done => setTimeout(done, 20))
    return replies.get(at) ?? { error: `no reply to ${method}` }
  }
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'craft-settings-proof', version: '1' } })
  if (process.platform === 'darwin') {
    const endpoint = `127.0.0.1:${await freePort()}`
    const attached = (await ask('tools/call', { name: 'craft_connect', arguments: { mode: 'attach', endpoint, readRoot: folders.read, writeRoot: folders.write } })) as Reply
    const said = attached.result?.content?.[0]?.text ?? JSON.stringify(attached)
    const words = id === 'filmcraft' ? `FilmCraft is not listening at ${endpoint}.` : `Nothing is listening at ${endpoint}.`
    check(`${adapter.title}: an attach where nothing listens answers "${words}"`, said.startsWith(words), `${LISTENING_CAUSE}. It said: ${said}`)
  }
  const connected = (await ask('tools/call', { name: 'craft_connect', arguments: { mode: 'headless', readRoot: folders.read, writeRoot: folders.write } })) as Reply
  check(`${adapter.title}: a headless craft_connect reaches the stand-in command server`, connected.result?.isError !== true, JSON.stringify(connected).slice(0, 300))
  const listed = (await ask('tools/list', {})) as { result?: { tools?: ToolRow[] } }
  const offered = new Map((listed.result?.tools ?? []).map(tool => [tool.name, tool]))
  for (const [tool, argument] of objects) {
    const schema = offered.get(tool)?.inputSchema.properties[argument]
    const type = schema?.type
    const object = type === 'object' || (Array.isArray(type) && type.includes('object'))
    check(`${adapter.title}: ${tool}.${argument} is offered to the model as an object (type ${JSON.stringify(type)})`, object, `${SETTINGS_CAUSE}. offered: ${JSON.stringify(schema)}`)
  }
  for (const [tool, argument] of loose) {
    const schema = offered.get(tool)?.inputSchema.properties[argument]
    check(`${adapter.title}: ${tool}.${argument}, which the app documents as an id or a name, keeps the app's own schema`, schema !== undefined && !('type' in schema), `offered: ${JSON.stringify(schema)}`)
  }
  await ask('tools/call', { name: 'command_run', arguments: { id: 'image.duplicate', params: { name: 'copy' } } })
  const reached = readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { arguments: { params?: unknown } })
  check(`${adapter.title}: command_run's settings reach the app as an object`, typeof reached.at(-1)?.arguments.params === 'object', JSON.stringify(reached.at(-1)))
  input.end()
  await running
}

async function lightcraftNothingListening(): Promise<void> {
  const { installer, adapter } = await shipped('listener', 'lightcraft')
  const { verifyListener } = (await import(installer)) as { verifyListener: (context: Record<string, unknown>) => Promise<unknown> }
  console.log(`\n§ ${adapter.title} ${adapter.version}: its own listener check`)
  const endpoint = `127.0.0.1:${await freePort()}`
  const installation = { gui: process.execPath, cli: process.execPath, manifest: { version: adapter.version, guiSha256: 'a'.repeat(64), cliSha256: 'b'.repeat(64) } }
  const said = await verifyListener({ endpoint, installation }).then(() => '(it answered)', (error: Error) => error.message)
  check(`${adapter.title}: an attach where nothing listens answers "Nothing is listening at ${endpoint}."`, said === `Nothing is listening at ${endpoint}.`, `${LISTENING_CAUSE}. It said: ${said}`)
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

async function outlives(id: 'photocraft' | 'filmcraft' | 'lightcraft'): Promise<void> {
  const title = id[0]!.toUpperCase() + id.slice(1).replace('craft', 'Craft')
  console.log(`\n§ ${title}: craft_connect launches the window, then Mercury closes the link the way /exit, /mcp reconnect and a daemon restart do`)
  const { root, installer, adapter, dataDir, folders } = await shipped('window', id)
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
  check(`${title}: the window outlived the bridge, and no signal reached it`, running(pid) && ended === undefined, `${WINDOW_CAUSE}. The stand-in window ${running(pid) ? 'still runs' : 'is gone'}${ended === undefined ? '' : `, ended by ${String(ended)}`}`)
  const parent = parentOf(pid)
  check(`${title}: the window's parent is no Mercury process (ppid ${parent})`, parent !== null && parent !== child.pid && parent !== process.pid, WINDOW_CAUSE)
}

async function lateLeg(): Promise<void> {
  console.log(`\n§ The launcher's end reaches the bridge before its message (the launcher's send is handed to a process that writes it ${LATE_MS} ms after the launcher exits)`)
  const { root, delivered } = await shipped('late', 'photocraft')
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
  await settings('photocraft', 'photocraft-0.24.6.json', [['command_run', 'params']], [['doc_replace_smart_object', 'layer']])
  await settings('filmcraft', 'filmcraft-0.21.1.json', [['command_run', 'params'], ['ui_control', 'params'], ['ui_click', 'modifiers'], ['ui_drag', 'from'], ['ui_drag', 'to'], ['ui_drag', 'modifiers']], [])
  if (process.platform === 'darwin') await lightcraftNothingListening()
  for (const id of ['photocraft', 'filmcraft', 'lightcraft'] as const) await outlives(id)
  await lateLeg()
} finally {
  for (const pid of loose) if (running(pid)) process.kill(pid, 'SIGKILL')
  removeScratch(scratch)
}

console.log(`\n${failures === 0 ? '✅ craft-stand-in-app PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)

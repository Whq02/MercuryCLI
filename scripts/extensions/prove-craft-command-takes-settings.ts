#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'
import { shippedExtension } from '../lib/shippedExtension.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('craft-command-takes-settings', 'the stand-in command server is a POSIX script')
}

type Schema = Record<string, unknown>
type ToolRow = { name: string; inputSchema: { properties: Record<string, Schema> } }
type Pin = { name: string; version: string; tag: string; repository: string; licenseFiles: string[]; platforms: Record<string, unknown> }
type Adapter = { id: string; title: string; version: string; pins: Pin[]; guiBasename: string; cliBasename: string }
type Reply = { result?: { content?: Array<{ text?: string }>; isError?: boolean } }

const CAUSE = "an app documents these arguments as JSON objects but gives them no type, so the model sends a string the app refuses; the bridge's rewrite of the forwarded tool list types each argument the app documents as an object: withObjectArguments in src/integrations/extensions/bundled/shared/bootstrap.mjs, keyed on each adapter's objectArguments"
const LISTENING_CAUSE = "lsof ends with code 1 and prints nothing when no process listens on the port, and the attach passed that on as lsof's own failure line; the one lsof read answers with the bridge's sentence: lsofListeners in src/integrations/extensions/bundled/shared/control.mjs"
const fixtures = join(import.meta.dir, 'fixtures', 'craft-tool-lists')
const scratch = mkdtempSync(join(tmpdir(), 'craft-settings-'))
let failures = 0

function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

async function freeEndpoint(): Promise<string> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise<void>(done => server.close(() => done()))
  return `127.0.0.1:${port}`
}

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

async function leg(id: 'photocraft' | 'filmcraft', fixture: string, objects: Array<[string, string]>, loose: Array<[string, string]>): Promise<void> {
  const root = join(scratch, id)
  const delivered = shippedExtension(id, join(root, 'extension'))
  const { adapter } = (await import(pathToFileURL(join(delivered, 'server', 'install.mjs')).href)) as { adapter: Adapter }
  const { hostPlatform, installPinned } = await import(pathToFileURL(join(delivered, 'shared', 'install.mjs')).href)
  const { runCraftBridge } = await import(pathToFileURL(join(delivered, 'shared', 'bootstrap.mjs')).href)
  console.log(`\n§ ${adapter.title} ${adapter.version}: the bridge forwards the app's own tool list (${fixture}) to the model`)
  const dataDir = join(root, 'data')
  const folders = { read: join(root, 'pictures'), write: join(root, 'outputs') }
  for (const folder of [dataDir, ...Object.values(folders)]) mkdirSync(folder, { recursive: true, mode: 0o700 })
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
    const endpoint = await freeEndpoint()
    const attached = (await ask('tools/call', { name: 'craft_connect', arguments: { mode: 'attach', endpoint, readRoot: folders.read, writeRoot: folders.write } })) as Reply
    const said = attached.result?.content?.[0]?.text ?? JSON.stringify(attached)
    const words = id === 'filmcraft' ? `FilmCraft is not listening at ${endpoint}.` : `Nothing is listening at ${endpoint}.`
    check(`${adapter.title}: an attach where nothing listens answers "${words}"`, said.startsWith(words), `${LISTENING_CAUSE}. It said: ${said}`)
  }
  const connected = (await ask('tools/call', { name: 'craft_connect', arguments: { mode: 'headless', readRoot: folders.read, writeRoot: folders.write } })) as { result?: { content?: Array<{ text?: string }>; isError?: boolean } }
  check(`${adapter.title}: a headless craft_connect reaches the stand-in command server`, connected.result?.isError !== true, JSON.stringify(connected).slice(0, 300))
  const listed = (await ask('tools/list', {})) as { result?: { tools?: ToolRow[] } }
  const offered = new Map((listed.result?.tools ?? []).map(tool => [tool.name, tool]))
  for (const [tool, argument] of objects) {
    const schema = offered.get(tool)?.inputSchema.properties[argument]
    const type = schema?.type
    const object = type === 'object' || (Array.isArray(type) && type.includes('object'))
    check(`${adapter.title}: ${tool}.${argument} is offered to the model as an object (type ${JSON.stringify(type)})`, object, `${CAUSE}. offered: ${JSON.stringify(schema)}`)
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
  const delivered = shippedExtension('lightcraft', join(scratch, 'lightcraft', 'extension'))
  const { adapter, verifyListener } = (await import(pathToFileURL(join(delivered, 'server', 'install.mjs')).href)) as { adapter: Adapter; verifyListener: (context: Record<string, unknown>) => Promise<unknown> }
  console.log(`\n§ ${adapter.title} ${adapter.version}: its own listener check`)
  const endpoint = await freeEndpoint()
  const installation = { gui: process.execPath, cli: process.execPath, manifest: { version: adapter.version, guiSha256: 'a'.repeat(64), cliSha256: 'b'.repeat(64) } }
  const said = await verifyListener({ endpoint, installation }).then(() => '(it answered)', (error: Error) => error.message)
  check(`${adapter.title}: an attach where nothing listens answers "Nothing is listening at ${endpoint}."`, said === `Nothing is listening at ${endpoint}.`, `${LISTENING_CAUSE}. It said: ${said}`)
}

try {
  await leg('photocraft', 'photocraft-0.24.6.json', [['command_run', 'params']], [['doc_replace_smart_object', 'layer']])
  await leg('filmcraft', 'filmcraft-0.21.1.json', [['command_run', 'params'], ['ui_control', 'params'], ['ui_click', 'modifiers'], ['ui_drag', 'from'], ['ui_drag', 'to'], ['ui_drag', 'modifiers']], [])
  if (process.platform === 'darwin') await lightcraftNothingListening()
} finally {
  removeScratch(scratch)
}

console.log(`\n${failures === 0 ? '✅ craft-command-takes-settings PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)

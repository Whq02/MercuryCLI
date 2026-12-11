#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'
import { shippedExtension } from '../lib/shippedExtension.ts'

if (process.platform === 'win32') {
  console.log('prove-craft-status-reads-the-window: [SKIP] the stand-in command server is a POSIX script')
  process.exit(0)
}

type Pin = { name: string; version: string; tag: string; repository: string; licenseFiles: string[]; platforms: Record<string, unknown> }
type WindowRecord = { identity: string; version: string; project: string; document?: string | null; pid: number }
type Adapter = { id: string; title: string; version: string; pins: Pin[]; guiBasename: string; cliBasename: string; verify?: unknown }
type Reply = { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: { message?: string } }
type Status = { attached?: WindowRecord & { headless?: boolean }; windowUnreadable?: string }
type RunBridge = (adapter: unknown, options: { dataDir: string; input: PassThrough; output: PassThrough }) => Promise<void>

const CAUSE = 'craft_status reported the record craft_connect made, so a document opened or a project changed after connecting never reached it; it must read the attached window the way a forwarded command does: readAttachedWindow in src/integrations/extensions/bundled/shared/bootstrap.mjs'
const CHANGED = 'The attached app or document changed. Inspect and reconnect before editing.'
const scratch = mkdtempSync(join(tmpdir(), 'craft-status-'))
let failures = 0

function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const said = (status: Status): string => JSON.stringify({ attached: status.attached, windowUnreadable: status.windowUnreadable })
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const standInServer = `#!/usr/bin/env node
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
    else if (message.method === 'tools/list') answer(message.id, { tools: [{ name: 'stand_in_edit', description: 'An edit', inputSchema: { type: 'object', properties: {} } }] })
    else if (message.method === 'tools/call') answer(message.id, { content: [{ type: 'text', text: 'edited' }] })
  }
})
`

function bridge(runCraftBridge: RunBridge, adapter: unknown, dataDir: string) {
  const input = new PassThrough()
  const output = new PassThrough()
  const replies = new Map<number, Reply>()
  createInterface({ input: output }).on('line', (line: string) => {
    const message = JSON.parse(line) as Reply & { id?: number }
    if (typeof message.id === 'number') replies.set(message.id, message)
  })
  const running = runCraftBridge(adapter, { dataDir, input, output })
  let next = 0
  const ask = async (method: string, params: unknown): Promise<Reply> => {
    const at = ++next
    input.write(JSON.stringify({ jsonrpc: '2.0', id: at, method, params }) + '\n')
    const deadline = Date.now() + 15000
    while (!replies.has(at) && Date.now() < deadline) await new Promise(done => setTimeout(done, 20))
    return replies.get(at) ?? { error: { message: `no reply to ${method}` } }
  }
  return {
    ask,
    connect: (args: Record<string, unknown>) => ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'craft-status-proof', version: '1' } }).then(() => ask('tools/call', { name: 'craft_connect', arguments: args })),
    status: async (): Promise<Status> => JSON.parse((await ask('tools/call', { name: 'craft_status', arguments: {} })).result?.content?.[0]?.text ?? '{}') as Status,
    end: async (): Promise<void> => {
      input.end()
      await running
    },
  }
}

async function leg(id: 'photocraft' | 'filmcraft' | 'lightcraft'): Promise<void> {
  const root = join(scratch, id)
  const delivered = shippedExtension(id, join(root, 'extension'))
  const { adapter } = (await import(pathToFileURL(join(delivered, 'server', 'install.mjs')).href)) as { adapter: Adapter }
  const { hostPlatform, installPinned } = await import(pathToFileURL(join(delivered, 'shared', 'install.mjs')).href)
  const { runCraftBridge } = (await import(pathToFileURL(join(delivered, 'shared', 'bootstrap.mjs')).href)) as { runCraftBridge: RunBridge }
  console.log(`\n§ ${adapter.title}: craft_status after the window changed under an attach`)
  const dataDir = join(root, 'data')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const platform = hostPlatform() as string
  const archive = `${id}-${adapter.version}-stand-in.tar.gz`
  const release = Buffer.from(`${id} ${adapter.version} stand-in release`)
  const pin = { ...adapter.pins[0]!, platforms: { [platform]: { archive, url: `${adapter.pins[0]!.repository}/releases/download/${adapter.pins[0]!.tag}/${archive}`, sha256: sha256(release), bytes: release.length } } }
  const gui = platform.startsWith('darwin') ? `${adapter.guiBasename}.app/Contents/MacOS/${adapter.guiBasename}` : `bin/${adapter.guiBasename}`
  const attachedProject = join(root, 'pictures')
  const window = { project: attachedProject, document: null as string | null, open: true, reads: 0 }
  const read = async (): Promise<WindowRecord> => {
    window.reads++
    if (!window.open) throw new Error(`The ${adapter.title} window has closed.`)
    return { identity: adapter.id, version: adapter.version, project: window.project, ...(id === 'photocraft' ? { document: window.document } : {}), pid: 4242 }
  }
  const standIn = {
    ...adapter,
    pins: [pin],
    probe: read,
    ...(adapter.verify ? { verify: read } : {}),
    upstream: ({ installation }: { installation: { cli: string } }) => ({ command: installation.cli, args: [], env: {} }),
  }
  await installPinned(standIn, {
    dataDir,
    authorize: async () => true,
    fetcher: async () => new Response(release),
    extractor: async (_archive: string, unpack: string) => {
      for (const [path, body] of [[gui, standInServer], [adapter.cliBasename, standInServer], ...pin.licenseFiles.map(name => [name, `${name} of the stand-in release\n`])] as Array<[string, string]>) {
        await mkdir(dirname(join(unpack, path)), { recursive: true })
        await writeFile(join(unpack, path), body, { mode: 0o755 })
      }
    },
  })

  const attach = bridge(runCraftBridge, standIn, dataDir)
  const connected = await attach.connect({ mode: 'attach', readRoot: attachedProject, writeRoot: join(root, 'outputs'), library: attachedProject })
  check(`${adapter.title}: craft_connect attaches to the stand-in window`, connected.result?.isError !== true, JSON.stringify(connected).slice(0, 300))
  if (id === 'photocraft') {
    window.document = 'landscape.png'
    const opened = await attach.status()
    check('PhotoCraft: a picture opened after connecting is the document craft_status names', opened.attached?.document === 'landscape.png', `${CAUSE}. craft_status said: ${said(opened)}`)
    const edited = await attach.ask('tools/call', { name: 'stand_in_edit', arguments: {} })
    check('PhotoCraft: a command still goes through while the same window is attached', edited.result?.content?.[0]?.text === 'edited', JSON.stringify(edited))
  }
  window.project = join(root, 'another-folder')
  const moved = await attach.status()
  check(`${adapter.title}: with the project changed, craft_status gives the record from connect and says why the window was not read now`, moved.attached?.project === attachedProject && moved.windowUnreadable === CHANGED, `${CAUSE}. craft_status said: ${said(moved)}`)
  const refused = await attach.ask('tools/call', { name: 'stand_in_edit', arguments: {} })
  check(`${adapter.title}: a command is still refused once the project changed`, refused.error?.message === CHANGED, JSON.stringify(refused))
  window.project = attachedProject
  window.open = false
  const closed = await attach.status()
  check(`${adapter.title}: with the window closed, craft_status gives the record from connect and the reason`, closed.attached?.project === attachedProject && closed.windowUnreadable === `The ${adapter.title} window has closed.`, `${CAUSE}. craft_status said: ${said(closed)}`)
  await attach.end()

  if (id === 'photocraft') {
    console.log('\n§ PhotoCraft: a headless session has no window to read')
    const headless = bridge(runCraftBridge, standIn, dataDir)
    await headless.connect({ mode: 'headless', readRoot: attachedProject, writeRoot: join(root, 'outputs') })
    const before = window.reads
    const headlessStatus = await headless.status()
    check('PhotoCraft: craft_status in a headless session reports it as headless and reads no window', headlessStatus.attached?.headless === true && window.reads === before, `reads before ${before}, after ${window.reads}; craft_status said: ${said(headlessStatus)}`)
    await headless.end()
  }
}

try {
  for (const id of ['photocraft', 'filmcraft', 'lightcraft'] as const) await leg(id)
} finally {
  removeScratch(scratch)
}

console.log(`\n${failures === 0 ? '✅ craft-status-reads-the-window PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)

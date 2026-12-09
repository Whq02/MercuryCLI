import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DEFERRED = 'ContextLeft'
const HINT = 'supportsToolDeferral in src/models/roads/deferralWire.ts lets the Anthropic road take the text form; planToolPayload in src/models/roads/toolEconomy.ts lists the roster and appends an admitted tool; messagesBeforeImages in src/models/roads/anthropic/stream-core/requestPlan.ts writes the admission as text'

type Tool = { name: string; defer_loading?: boolean }
type Sent = { tools: Tool[]; messages: unknown[]; stream: boolean; bytes: number }

function builtCli(): string {
  const pinned = process.env.MERCURY_PROOF_DIST
  if (pinned !== undefined) return pinned
  const dist = join(ROOT, 'dist', 'mercury.mjs')
  const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'src', 'build.ts'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const stamped = existsSync(join(ROOT, 'dist', '.build-tree')) ? readFileSync(join(ROOT, 'dist', '.build-tree'), 'utf8').trim() : ''
  if (!existsSync(dist) || stamped !== tree || dirty !== '') {
    console.log(`❌ Claude relay deferral: ${dist} is not a build of this tree: run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
    process.exit(1)
  }
  return dist
}

const sse = (events: Array<[string, unknown]>): string => events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
function reply(blocks: Array<{ text: string } | { id: string; name: string; input: unknown }>, stop: string, ordinal: number): string {
  const usage = { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const events: Array<[string, unknown]> = [['message_start', { type: 'message_start', message: { id: `msg_${ordinal}`, type: 'message', role: 'assistant', model: 'claude-opus-4-8', content: [], stop_reason: null, stop_sequence: null, usage } }]]
  blocks.forEach((block, index) => {
    if ('text' in block) {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }])
      events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } }])
    } else {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }])
      events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }])
    }
    events.push(['content_block_stop', { type: 'content_block_stop', index }])
  })
  events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 2 } }])
  events.push(['message_stop', { type: 'message_stop' }])
  return sse(events)
}

const cli = builtCli()
const turns: Sent[] = []
const standIn = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    if (!(req.url ?? '').includes('/v1/messages') || (req.url ?? '').includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":7}')
    const body = JSON.parse(raw) as { tools?: Tool[]; messages?: unknown[]; stream?: boolean }
    if (!JSON.stringify(body.messages?.at(-1) ?? '').match(/Say OK|tool_result/)) return void res.writeHead(200, { 'content-type': 'text/event-stream' }).end(reply([{ text: 'side' }], 'end_turn', 0))
    turns.push({ tools: body.tools ?? [], messages: body.messages ?? [], stream: body.stream === true, bytes: Buffer.byteLength(JSON.stringify(body.tools ?? [])) })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (turns.length === 1) return void res.end(reply([{ id: 'toolu_search', name: 'ToolSearch', input: { query: `select:${DEFERRED}` } }], 'tool_use', 1))
    if (turns.length === 2) return void res.end(reply([{ id: 'toolu_call', name: DEFERRED, input: {} }], 'tool_use', 2))
    res.end(reply([{ text: 'OK' }], 'end_turn', 3))
  })
})
await new Promise<void>(done => standIn.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${(standIn.address() as { port: number }).port}`
const home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-relay-home-')))
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'claude-relay-cwd-')))
const child = spawn(nodeBinPath(), [cli, 'run', '--model', 'claude-opus-4-8', '-'], {
  cwd,
  env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: `${base}/relay`, ANTHROPIC_API_KEY: 'relay-key', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
let out = ''
let err = ''
child.stdout.on('data', chunk => { out += chunk })
child.stderr.on('data', chunk => { err += chunk })
child.stdin.end('Say OK.\n')
const code = await new Promise<number | null>(done => child.on('close', done))
standIn.closeAllConnections()
await new Promise<void>(done => standIn.close(() => done()))
removeScratch(home)
removeScratch(cwd)

let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)} — ${HINT}`}`)
}

const names = (sent: Sent | undefined): string[] => (sent?.tools ?? []).map(tool => tool.name)
const [first, admitted, called] = turns
const toolResult = (sent: Sent | undefined, id: string): string => {
  for (const message of sent?.messages ?? []) {
    const content = (message as { content?: unknown }).content
    if (!Array.isArray(content)) continue
    for (const block of content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) if (block.type === 'tool_result' && block.tool_use_id === id) return JSON.stringify(block.content)
  }
  return ''
}
console.log(`  first request: ${names(first).length} tools, ${first?.bytes ?? 0} bytes of tool definitions (${names(first).join(', ')})`)
check('the run through an unprobed relay ends with the answer, three streamed requests', code === 0 && out.trim() === 'OK' && turns.length === 3 && turns.every(turn => turn.stream), { code, out: out.slice(-200), err: err.slice(-400), requests: turns.length })
check('the first request lists ToolSearch and leaves a deferred tool out', names(first).includes('ToolSearch') && !names(first).includes(DEFERRED) && (first?.tools ?? []).every(tool => tool.defer_loading !== true), names(first))
check('the first request names the deferred tools in text', JSON.stringify(first?.messages ?? []).includes('Deferred tools:') && JSON.stringify(first?.messages ?? []).includes(DEFERRED), JSON.stringify(first?.messages ?? []).slice(0, 400))
check(`after ToolSearch admits ${DEFERRED} it joins the end of the tool list and the admission reads as text`, names(admitted).at(-1) === DEFERRED && names(admitted).slice(0, -1).join() === names(first).join() && toolResult(admitted, 'toolu_search').includes(`Tools admitted to this session:\\n- ${DEFERRED}`), { tools: names(admitted), result: toolResult(admitted, 'toolu_search') })
check(`the admitted ${DEFERRED} is called and answers`, names(called).includes(DEFERRED) && toolResult(called, 'toolu_call').includes('Context:'), toolResult(called, 'toolu_call').slice(0, 300))

console.log('\n' + '='.repeat(76))
if (failures > 0) {
  console.log(`❌ Claude relay deferral: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('✅ Claude relay deferral: an unprobed relay lists the everyday tools and ToolSearch, and a deferred tool is admitted and called')

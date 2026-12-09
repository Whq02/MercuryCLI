import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const HALF = 'The first half of the answer, '
const REST = 'and the second half.'
const NOTE = 'The provider stream dropped mid-response after partial content.'
const HINT = 'runStreamPass in src/models/roads/anthropic/streamCore.ts keeps a reply cut after content arrived and ends it with the continuable row (streamFaultAfterPartialText); streamFaultRecovery in src/engine/loop/turn/noToolReply.ts asks for the rest'

type Sent = { stream: boolean; messages: Array<{ role?: string; content?: unknown }>; inputTokens: number; outputTokens: number }

function builtCli(): string {
  const pinned = process.env.MERCURY_PROOF_DIST
  if (pinned !== undefined) return pinned
  const dist = join(ROOT, 'dist', 'mercury.mjs')
  const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'src', 'build.ts'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const stamped = existsSync(join(ROOT, 'dist', '.build-tree')) ? readFileSync(join(ROOT, 'dist', '.build-tree'), 'utf8').trim() : ''
  if (!existsSync(dist) || stamped !== tree || dirty !== '') {
    console.log(`❌ Claude cut reply: ${dist} is not a build of this tree: run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
    process.exit(1)
  }
  return dist
}

const tokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 4)
const event = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`

const cli = builtCli()
const sent: Sent[] = []
const standIn = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    if (!(req.url ?? '').includes('/v1/messages') || (req.url ?? '').includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":7}')
    const body = JSON.parse(raw) as { stream?: boolean; messages?: Sent['messages'] }
    if (!JSON.stringify(body.messages ?? []).includes('Answer in two halves')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'msg_side', type: 'message', role: 'assistant', model: 'claude-opus-4-8', content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }))
    const first = sent.length === 0
    const text = first ? HALF : body.stream === true ? REST : HALF + REST
    const usage = { input_tokens: tokens(raw), output_tokens: tokens(text), cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    sent.push({ stream: body.stream === true, messages: body.messages ?? [], inputTokens: usage.input_tokens, outputTokens: usage.output_tokens })
    if (body.stream !== true) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ id: `msg_${sent.length}`, type: 'message', role: 'assistant', model: 'claude-opus-4-8', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(event('message_start', { type: 'message_start', message: { id: `msg_${sent.length}`, type: 'message', role: 'assistant', model: 'claude-opus-4-8', content: [], stop_reason: null, stop_sequence: null, usage } }))
    res.write(event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    res.write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }))
    if (first) return void res.end()
    res.write(event('content_block_stop', { type: 'content_block_stop', index: 0 }))
    res.write(event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }))
    res.end(event('message_stop', { type: 'message_stop' }))
  })
})
await new Promise<void>(done => standIn.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${(standIn.address() as { port: number }).port}`
const home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-cut-home-')))
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'claude-cut-cwd-')))
const child = spawn(nodeBinPath(), [cli, 'run', '--model', 'claude-opus-4-8', '-'], {
  cwd,
  env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: 'cut-key', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
let out = ''
let err = ''
child.stdout.on('data', chunk => { out += chunk })
child.stderr.on('data', chunk => { err += chunk })
child.stdin.end('Answer in two halves.\n')
const code = await new Promise<number | null>(done => child.on('close', done))
standIn.closeAllConnections()
await new Promise<void>(done => standIn.close(() => done()))

type Output = { kind?: string; model?: string; content?: Array<{ kind?: string; text?: string }> }
const outputs = (): Output[] => {
  const projects = join(home, 'projects')
  if (!existsSync(projects)) return []
  const latest = new Map<string, Output>()
  for (const project of readdirSync(projects)) {
    for (const name of readdirSync(join(projects, project)).filter(file => file.endsWith('.jsonl'))) {
      for (const line of readFileSync(join(projects, project, name), 'utf8').split('\n').filter(Boolean)) {
        const record = JSON.parse(line) as { recordId: string; payload?: Output }
        if (record.payload?.kind === 'output') latest.set(record.recordId, record.payload)
      }
    }
  }
  return [...latest.values()]
}
const textOf = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content) ? (content as Array<{ type?: string; kind?: string; text?: string }>).filter(block => block.type === 'text' || block.kind === 'text').map(block => block.text ?? '').join('') : ''
const rows = outputs()
const replies = rows.filter(row => row.model !== '<synthetic>').map(row => textOf(row.content)).filter(text => text !== '')
removeScratch(home)
removeScratch(cwd)

let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)} — ${HINT}`}`)
}

sent.forEach((request, at) => console.log(`  request ${at + 1}: ${request.stream ? 'streamed' : 'not streamed'}, ${request.inputTokens} input tokens, ${request.outputTokens} output tokens`))
const second = sent[1]
const tail = second?.messages.slice(-2) ?? []
check('the run ends with the answer', code === 0 && out.includes(REST), { code, out: out.slice(-300), err: err.slice(-400) })
check('two provider requests, the second one streamed', sent.length === 2 && second?.stream === true, sent.map(request => request.stream))
check('the second request carries the cut text as the assistant turn, then the continuation note', tail[0]?.role === 'assistant' && textOf(tail[0]?.content) === HALF && tail[1]?.role === 'user' && textOf(tail[1]?.content).includes(NOTE), tail)
check('the transcript reads the reply whole and once: the kept half, then the rest', replies.join('') === HALF + REST, { replies, outputs: rows.map(row => `${row.model}: ${textOf(row.content).slice(0, 80)}`) })

console.log('\n' + '='.repeat(76))
if (failures > 0) {
  console.log(`❌ Claude cut reply: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('✅ Claude cut reply: what arrived is kept and the next streamed request continues from it')

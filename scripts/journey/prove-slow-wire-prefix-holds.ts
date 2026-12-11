#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { slashed } from '../lib/platformPath.ts'
import {
  comparePrefix,
  conversationRows,
  debugLogWord,
  healthLedgerWord,
  isSummariserRequest,
  keptHeaders,
  printReport,
  readCapture,
  referencedToolNames,
  transcriptNotices,
  withoutCacheControl,
  type CaptureRow,
  type PairReport,
  type WireBody,
} from '../api/wire-prefix-replay.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const DIST = path.join(REPO, 'dist', 'mercury.mjs')

const MODEL = 'claude-fable-5-1'
const OTHER_MODEL = 'claude-opus-5'
const TOOL_SEARCH = 'ToolSearch'
const FORBIDDEN_HEAD_WORDS = ['<available-deferred-tools>', '</available-deferred-tools>']
const BASH = 'Bash'
const SUMMARY_TEXT = 'Where Work Stands: Summary of the session so far: five fixture turns — two tool lookups, one shell command, one plain turn — nothing left open.'
const CARRIED = 'ContextLeft'
const PREFERRED_LOOKUPS = [CARRIED, 'WebFetch', 'NotebookEdit', 'WebSearch', 'Monitor', 'StructureTool']


type Block = Record<string, unknown>
type Row = { role?: string; content?: unknown }
type Reply =
  | { kind: 'text'; text: string; thinking: string | null }
  | { kind: 'tool_use'; name: string; input: Record<string, unknown>; thinking: string }

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
const FOLD_PADDING = Array.from({ length: 500 }, (_, n) => `Record ${n}: ${sha256(`wire-prefix-record-${n}`)}.`).join('\n')
const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

function canonicalPrefix(body: WireBody, upToMessage?: number): string {
  const messages = (body.messages ?? []) as unknown[]
  return JSON.stringify(
    withoutCacheControl({
      system: body.system ?? null,
      tools: body.tools ?? [],
      messages: upToMessage === undefined ? messages : messages.slice(0, upToMessage),
    }),
  )
}

function cachedSystemPrefix(body: WireBody): string | null {
  const system = Array.isArray(body.system) ? (body.system as Block[]) : []
  let lastCached = -1
  for (let i = 0; i < system.length; i++) {
    if (system[i]?.cache_control !== undefined) lastCached = i
  }
  if (lastCached === -1) return null
  return JSON.stringify(
    withoutCacheControl({
      system: system.slice(0, lastCached + 1),
      tools: body.tools ?? [],
    }),
  )
}

function rowText(row: Row | undefined): string {
  if (row === undefined) return ''
  if (typeof row.content === 'string') return row.content
  if (!Array.isArray(row.content)) return ''
  return (row.content as Block[])
    .filter(b => b.type === 'text' && typeof b.text === 'string')
    .map(b => String(b.text))
    .join('\n')
}

function promptText(row: Row | undefined): string {
  if (row === undefined) return ''
  if (typeof row.content === 'string') return row.content
  if (!Array.isArray(row.content)) return ''
  const texts = (row.content as Block[]).filter(b => b.type === 'text' && typeof b.text === 'string')
  return texts.length === 0 ? '' : String(texts[texts.length - 1]!.text)
}

function currentTurn(messages: Row[]): number {
  for (let k = messages.length - 1; k >= 0; k--) {
    if (messages[k]?.role !== 'user') continue
    const m = /wire-prefix turn (\d)/.exec(rowText(messages[k]))
    if (m) return Number(m[1])
  }
  return 0
}

function announcedDeferredNames(messages: Row[]): string[] {
  const names: string[] = []
  const take = (list: string): void => {
    for (const line of list.split('\n').map(s => s.trim()).filter(s => s !== '')) {
      const name = line.split(' — ')[0]!.trim()
      if (!names.includes(name)) names.push(name)
    }
  }
  for (const row of messages) {
    if (row.role !== 'user') continue
    const text = rowText(row)
    const delta = /Deferred tools: offered in this session[^\n]*\n([\s\S]*?)\n<\/system-reminder>/g
    let m: RegExpExecArray | null
    while ((m = delta.exec(text)) !== null) take(m[1]!)
  }
  return names
}

function pickLookup(deferred: string[], ordinal: number): string {
  const preferred = PREFERRED_LOOKUPS.filter(name => deferred.includes(name))
  if (preferred.length > ordinal) return preferred[ordinal]!
  const rest = deferred.filter(name => !preferred.includes(name) && !name.startsWith('mcp__'))
  const fromRest = rest[ordinal - preferred.length]
  return fromRest ?? PREFERRED_LOOKUPS[ordinal] ?? 'WebFetch'
}

function toolUseName(messages: Row[], toolUseId: string): string {
  for (let k = messages.length - 1; k >= 0; k--) {
    const row = messages[k]!
    if (row.role !== 'assistant' || !Array.isArray(row.content)) continue
    for (const block of row.content as Block[]) {
      if (block.type === 'tool_use' && block.id === toolUseId) return String(block.name ?? '?')
    }
  }
  return '?'
}

function loadedFor(body: WireBody, name: string): boolean {
  const tool = ((body.tools ?? []) as Block[]).find(candidate => candidate.name === name)
  return tool !== undefined && (tool.defer_loading !== true || referencedToolNames(body).has(name))
}

function route(body: WireBody): Reply {
  const messages = (body.messages ?? []) as Row[]
  const last = messages[messages.length - 1]
  const model = String(body.model ?? '')
  const tag = model.includes('opus') ? 'OPUS-' : ''
  if (isSummariserRequest(body)) return { kind: 'text', text: SUMMARY_TEXT, thinking: null }
  const turn = currentTurn(messages)
  const results = Array.isArray(last?.content) ? (last!.content as Block[]).filter(b => b.type === 'tool_result') : []
  if (results.length > 0) {
    const name = toolUseName(messages, String(results[0]!.tool_use_id ?? ''))
    return { kind: 'text', text: `${turn === 1 ? `${FOLD_PADDING}\n` : ''}${tag}TURN-${turn}-DONE after ${name}`, thinking: `the ${name} round of turn ${turn} is in` }
  }
  const lastText = promptText(last).trim()
  const warmup = /^wire-prefix warm-up (\d+)/.exec(lastText)
  if (warmup) return { kind: 'text', text: `WARMUP-${warmup[1]}-DONE`, thinking: `warm-up ${warmup[1]}` }
  if (/^continue\b/i.test(lastText)) return { kind: 'text', text: `${tag}CONTINUED`, thinking: 'carrying on' }
  if (rowText(messages[0]).includes(SUMMARY_TEXT)) {
    return loadedFor(body, CARRIED)
      ? { kind: 'tool_use', name: CARRIED, input: {}, thinking: `turn ${turn}: ${CARRIED} stayed loaded across the fold, call it` }
      : { kind: 'tool_use', name: TOOL_SEARCH, input: { query: `select:${CARRIED}` }, thinking: `turn ${turn}: ${CARRIED} is not loaded after the fold, search for it again` }
  }
  const deferred = announcedDeferredNames(messages)
  switch (turn) {
    case 1:
      return { kind: 'tool_use', name: TOOL_SEARCH, input: { query: `select:${pickLookup(deferred, 0)}` }, thinking: 'turn 1: look a deferred tool up' }
    case 2:
      return { kind: 'tool_use', name: BASH, input: { command: 'echo wire-prefix-echo', description: 'Echo a marker' }, thinking: 'turn 2: run the echo' }
    case 3:
      return { kind: 'tool_use', name: TOOL_SEARCH, input: { query: `select:${pickLookup(deferred, 1)}` }, thinking: 'turn 3: a second lookup' }
    case 4:
      return { kind: 'text', text: `${tag}TURN-4-DONE plain`, thinking: 'turn 4: plain' }
    case 5:
      return { kind: 'text', text: `${tag}TURN-5-DONE after`, thinking: 'turn 5' }
    default:
      return { kind: 'text', text: `${tag}TURN-${turn}-DONE`, thinking: `turn ${turn}` }
  }
}

type Drop = { type: 'thinking_dropped'; path: string; reason: 'prefix_binding_mismatch' | 'model_binding_mismatch' }

function dropsFor(body: WireBody): Drop[] {
  const messages = (body.messages ?? []) as Row[]
  const model = String(body.model ?? '')
  const out: Drop[] = []
  let broken = false
  for (let k = 0; k < messages.length; k++) {
    const row = messages[k]!
    if (row.role !== 'assistant' || !Array.isArray(row.content)) continue
    const content = row.content as Block[]
    for (let j = 0; j < content.length; j++) {
      const block = content[j]!
      if (block.type !== 'thinking') continue
      const path = `messages.${k}.content.${j}`
      if (broken) {
        out.push({ type: 'thinking_dropped', path, reason: 'prefix_binding_mismatch' })
        continue
      }
      const m = /^wt1:([^:]+):([0-9a-f]{64})$/.exec(String(block.signature ?? ''))
      let reason: Drop['reason'] | null = null
      if (m === null || j !== 0) reason = 'prefix_binding_mismatch'
      else if (m[1] !== model) reason = 'model_binding_mismatch'
      else if (sha256(canonicalPrefix(body, k)) !== m[2]) reason = 'prefix_binding_mismatch'
      if (reason !== null) {
        out.push({ type: 'thinking_dropped', path, reason })
        broken = true
      }
    }
  }
  return out
}

const isFiveFamily = (model: string): boolean => /claude-[a-z]+-5(\b|-)/.test(model) || /opus-4-(7|8|9)/.test(model)
const isFable = (model: string): boolean => /fable-5|mythos-5/.test(model)

function validate(body: WireBody, betaHeader: string): string | null {
  const model = String(body.model ?? '')
  const messages = (body.messages ?? []) as Row[]
  if ('temperature' in body && body.temperature !== undefined && isFiveFamily(model)) {
    return 'temperature: `temperature` is deprecated for this model'
  }
  const thinking = body.thinking as { type?: string; block_binding?: unknown } | undefined
  if (isFable(model) && thinking !== undefined && thinking.type !== 'adaptive') {
    return 'thinking: adaptive thinking is the only mode for this model'
  }
  const toolChoice = body.tool_choice as { type?: string } | undefined
  if (isFable(model) && toolChoice !== undefined && (toolChoice.type === 'any' || toolChoice.type === 'tool')) {
    return 'tool_choice: forced tool choice is not supported for this model'
  }
  if (thinking?.block_binding !== undefined && !betaHeader.includes('thinking-binding-controls')) {
    return 'thinking.block_binding: Extra inputs are not permitted'
  }
  const tools = Array.isArray(body.tools) ? (body.tools as Block[]) : []
  for (let i = 0; i < tools.length; i++) {
    if (tools[i]!.defer_loading !== undefined && !betaHeader.includes('advanced-tool-use')) {
      return `tools.${i}.defer_loading: Extra inputs are not permitted`
    }
  }
  if (messages.length > 0 && messages[0]!.role !== 'user') return 'messages: first message must use the "user" role'
  for (let k = 0; k < messages.length; k++) {
    const row = messages[k]!
    const content = row.content
    if (row.role === 'system' && Array.isArray(content) && content.length === 0 && (row as { output_config?: unknown }).output_config !== undefined) {
      if (!isFable(model)) return `messages.${k}.output_config: Extra inputs are not permitted`
      continue
    }
    if (Array.isArray(content) && content.length === 0 && !(k === messages.length - 1 && row.role === 'assistant')) {
      return `messages.${k}: all messages must have non-empty content except for the optional final assistant message`
    }
    if (typeof content === 'string' && content === '') {
      return `messages.${k}.content: text content blocks must be non-empty`
    }
    if (!Array.isArray(content)) continue
    const blocks = content as Block[]
    for (let j = 0; j < blocks.length; j++) {
      const block = blocks[j]!
      if (block.type === 'text' && String(block.text ?? '').trim() === '') {
        return `messages.${k}.content.${j}.text: text content blocks must be non-empty`
      }
      if (block.type === 'thinking' && thinking?.block_binding === undefined) {
        const m = /^wt1:([^:]+):[0-9a-f]{64}$/.exec(String(block.signature ?? ''))
        if (m === null || m[1] !== model) return `messages.${k}.content.${j}: Invalid \`signature\` in \`thinking\` block`
      }
      if (block.type === 'tool_result' && Array.isArray(block.content)) {
        const inner = block.content as Block[]
        for (let i = 0; i < inner.length; i++) {
          if (inner[i]!.type === 'tool_reference' && !betaHeader.includes('advanced-tool-use')) {
            return `messages.${k}.content.${j}.content.${i}: Extra inputs are not permitted`
          }
        }
      }
    }
    if (row.role === 'assistant') {
      const uses = blocks.filter(b => b.type === 'tool_use').map(b => String(b.id))
      if (uses.length > 0 && k < messages.length - 1) {
        const next = messages[k + 1]!
        const answered = new Set(
          Array.isArray(next.content) ? (next.content as Block[]).filter(b => b.type === 'tool_result').map(b => String(b.tool_use_id)) : [],
        )
        const missing = uses.filter(id => !answered.has(id))
        if (missing.length > 0) return `messages.${k}: \`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${missing.join(', ')}`
      }
    }
    if (row.role === 'user') {
      const previous = k > 0 ? messages[k - 1]! : undefined
      const known = new Set(
        previous !== undefined && Array.isArray(previous.content) ? (previous.content as Block[]).filter(b => b.type === 'tool_use').map(b => String(b.id)) : [],
      )
      for (let j = 0; j < blocks.length; j++) {
        const block = blocks[j]!
        if (block.type === 'tool_result' && !known.has(String(block.tool_use_id))) {
          return `messages.${k}.content.${j}: unexpected \`tool_use_id\` found in \`tool_result\` blocks: ${String(block.tool_use_id)}`
        }
      }
    }
  }
  return null
}

function renderReply(
  reply: Reply,
  opts: { id: string; model: string; usage: Record<string, number>; drops: Drop[]; signature: string },
): string {
  let index = 0
  let body = sse('message_start', {
    type: 'message_start',
    message: {
      id: opts.id,
      type: 'message',
      role: 'assistant',
      model: opts.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      ...(opts.drops.length > 0 ? { input_transformations: opts.drops } : {}),
      usage: { ...opts.usage, output_tokens: 1 },
    },
  })
  if (reply.thinking !== null) {
    body += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } })
    body += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: reply.thinking } })
    body += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: opts.signature } })
    body += sse('content_block_stop', { type: 'content_block_stop', index })
    index++
  }
  if (reply.kind === 'text') {
    body += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
    body += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: reply.text } })
    body += sse('content_block_stop', { type: 'content_block_stop', index })
  } else {
    body += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_${opts.id}`, name: reply.name, input: {} } })
    body += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) } })
    body += sse('content_block_stop', { type: 'content_block_stop', index })
  }
  body += sse('message_delta', { type: 'message_delta', delta: { stop_reason: reply.kind === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 12 } })
  body += sse('message_stop', { type: 'message_stop' })
  return body
}

function isSideRequest(body: WireBody): boolean {
  const tools = Array.isArray(body.tools) ? body.tools.length : 0
  const messages = Array.isArray(body.messages) ? body.messages.length : 0
  return tools === 0 && messages <= 1 && !isSummariserRequest(body)
}

function serve(captureFile: string, mainModel: string): void {
  let seq = 0
  let previous: WireBody | null = null
  const record = (row: CaptureRow): void => appendFileSync(captureFile, `${JSON.stringify(row)}\n`)
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const url = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET' && url.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [
              { type: 'model', id: mainModel, display_name: 'Claude Fable 5.1', created_at: '2026-08-01T00:00:00Z' },
              { type: 'model', id: OTHER_MODEL, display_name: 'Claude Opus 5', created_at: '2026-08-01T00:00:00Z' },
            ],
            has_more: false,
          }),
        )
        return
      }
      if (url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ input_tokens: 1000 }))
        return
      }
      if (!(req.method === 'POST' && url.includes('/messages'))) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body: WireBody
      try {
        body = JSON.parse(raw) as WireBody
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'unparseable body' } }))
        return
      }
      seq++
      const at = Date.now()
      const model = String(body.model ?? '')
      const id = `msg_wt_${seq}`
      const headers = keptHeaders(req.headers as Record<string, string | string[] | undefined>)
      const side = isSideRequest(body)
      const refusal = validate(body, headers['anthropic-beta'] ?? '')
      if (refusal !== null) {
        record({ kind: 'request', seq, at, url, model, headers, body, response: { status: 400, error: refusal, model, ms: 0 } })
        res.writeHead(400, { 'content-type': 'application/json', 'request-id': `req_wt_${seq}` })
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: refusal } }))
        return
      }
      if (side) {
        const usage = { input_tokens: 25, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
        record({ kind: 'request', seq, at, url, model, headers, body, response: { status: 200, usage, text: 'side', model } })
        res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': `req_wt_${seq}` })
        res.end(renderReply({ kind: 'text', text: 'fixture side reply', thinking: null }, { id, model, usage, drops: [], signature: '' }))
        return
      }
      const drops = dropsFor(body)
      const verdict = previous === null ? null : comparePrefix(previous, body)
      const prefixBytes = previous === null ? 0 : Buffer.byteLength(canonicalPrefix(previous))
      const bytes = Buffer.byteLength(canonicalPrefix(body))
      const prevSys = previous === null ? null : cachedSystemPrefix(previous)
      const curSys = cachedSystemPrefix(body)
      const readBytes =
        previous === null || verdict === null ? 0
        : verdict.held ? prefixBytes
        : prevSys !== null && prevSys === curSys ? Buffer.byteLength(prevSys)
        : 0
      const cacheRead = Math.ceil(readBytes / 4)
      const usage = {
        input_tokens: 25,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: Math.max(0, Math.ceil(bytes / 4) - cacheRead),
      }
      const reply = route(body)
      const signature = `wt1:${model}:${sha256(canonicalPrefix(body))}`
      previous = body
      record({
        kind: 'request',
        seq,
        at,
        url,
        model,
        headers,
        body,
        response: {
          status: 200,
          usage,
          input_transformations: drops,
          text: reply.kind === 'text' ? reply.text : `${reply.name} ${JSON.stringify(reply.input)}`,
          model,
          ...({ prefix_bytes: prefixBytes, bytes, held: verdict === null ? null : verdict.held, first_diff: verdict?.diff?.path ?? null } as Record<string, unknown>),
        },
      })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': `req_wt_${seq}` })
      res.end(renderReply(reply, { id, model, usage, drops, signature }))
    })
  })
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    console.log(`PORT ${typeof address === 'object' && address ? address.port : 0}`)
  })
}

if (process.argv[2] === '--serve') {
  const captureFile = process.argv[3]
  if (!captureFile) {
    console.error('usage: prove-slow-wire-prefix-holds.ts --serve <captureFile> [model]')
    process.exit(2)
  }
  serve(captureFile, process.argv[4] ?? MODEL)
} else {
  await drive()
}


type Send = { atTick: number; minTick?: number; afterPrevTicks?: number; awaitText?: string; awaitPattern?: string; requireAwait?: boolean; awaitSettleTicks?: number; data: string; mark?: string }
type Grid = Array<Array<{ c: string }>>
type Payload = { grid: Grid; sendReceipts?: Array<{ atTick?: number }>; marks?: Array<{ label: string; atTick: number; grid: Grid }>; endReason?: string }
type Leg = {
  name: string
  payload: Payload | null
  status: number | null
  stderr: string
  captureFile: string
  debugFile: string
  fired: number[]
  deadlines: number[]
  seconds: number
  finalGrid: string
  markGrid(label: string): string
}
function gridText(grid: Grid): string {
  return grid.map(r => r.map(c => c.c || ' ').join('')).join('\n')
}

async function drive(): Promise<void> {
  const REPORT = process.argv.includes('--report')
  let failures = 0
  let checks = 0
  const check = (label: string, ok: boolean, detail = ''): void => {
    checks++
    if (!ok) failures++
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
  }
  const section = (t: string): void => {
    console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
  }

  if (!existsSync(DIST)) {
    console.log('FAIL dist/mercury.mjs missing — run `bun run build.ts` first (the drive proves the BUILT bundle)')
    process.exit(1)
  }
  const found = resolveCaptureDriver()
  if (found.kind === 'unavailable') {
    console.log(`FAIL no capture driver: ${found.reason} — ${found.remedy}`)
    process.exit(1)
  }
  const driver = found

  const RUN_HOME = path.join(realpathSync(tmpdir()), `mercury-wire-prefix-${process.pid}`)
  const FIXTURE_CWD = path.join(RUN_HOME, 'fixture-repo')
  const PROBE_KEY = 'sk-ant-wire-prefix-probe-key'
  rmSync(RUN_HOME, { recursive: true, force: true })
  mkdirSync(FIXTURE_CWD, { recursive: true })
  writeFileSync(
    path.join(RUN_HOME, '.mercury.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      showCritter: true,
      lastOnboardingVersion: '99.0.0',
      numStartups: 10,
      theme: 'dark',
      compactTailTokens: 5_000,
      projects: { [slashed(FIXTURE_CWD)]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      customApiKeyResponses: { approved: [PROBE_KEY.slice(-20)], rejected: [] },
    }),
  )
  writeFileSync(path.join(RUN_HOME, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(echo *)'] } }))
  writeFileSync(path.join(FIXTURE_CWD, 'README.md'), '# wire prefix drive fixture\n')

  const fixtures: ChildProcess[] = []
  const reap = (): void => {
    for (const fixture of fixtures) {
      try {
        fixture.kill('SIGTERM')
      } catch {
      }
    }
    if (failures === 0 && !REPORT) {
      try {
        rmSync(RUN_HOME, { recursive: true, force: true })
      } catch {
      }
    } else {
      console.log(`[forensics] world kept: ${RUN_HOME}`)
    }
  }
  process.on('exit', reap)

  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_CONFIG_DIR: RUN_HOME,
    MERCURY_HOME: path.join(RUN_HOME, 'proof-home'),
    MERCURY_CREDENTIAL_STORE: 'file',
    ANTHROPIC_API_KEY: PROBE_KEY,
    MERCURY_THINKING_BINDING: 'drop_block',
    MERCURY_TOOL_SEARCH: 'on',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_OPERATOR: 'sam',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_HEALTH_STATE_DIR: path.join(RUN_HOME, 'health-state'),
    MERCURY_DAEMON_DIR: path.join(RUN_HOME, 'daemon'),
  }
  delete baseEnv.NODE_ENV
  delete baseEnv.ANTHROPIC_AUTH_TOKEN
  delete baseEnv.OPENAI_API_KEY
  delete baseEnv.MERCURY_TOOL_DEFER_PROBE
  delete baseEnv.MERCURY_WIRE_DUMP

  async function runLeg(name: string, mode: string, sends: Send[], total: number, readyText: string): Promise<Leg> {
    const captureFile = path.join(RUN_HOME, `wire-capture-${name}.jsonl`)
    writeFileSync(captureFile, '')
    const fixture = spawn('node', [fileURLToPath(import.meta.url), '--serve', captureFile, MODEL], { stdio: ['ignore', 'pipe', 'pipe'] })
    fixtures.push(fixture)
    let fixtureStderr = ''
    fixture.stderr?.on('data', (chunk: Buffer) => (fixtureStderr += chunk.toString('utf8')))
    const port = await new Promise<number>((resolve, reject) => {
      const killer = setTimeout(() => reject(new Error(`fixture server never printed PORT (${fixtureStderr.slice(0, 300)})`)), 20_000)
      let buffer = ''
      fixture.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        const m = /PORT (\d+)/.exec(buffer)
        if (m) {
          clearTimeout(killer)
          resolve(Number(m[1]))
        }
      })
      fixture.on('exit', code => reject(new Error(`fixture server exited early (${code}) ${fixtureStderr.slice(0, 300)}`)))
    }).catch(err => {
      console.log(`FAIL ${String(err)}`)
      process.exit(1)
    })
    const debugFile = path.join(RUN_HOME, `${name}.debug.log`)
    const out = path.join(RUN_HOME, `grid-${name}.json`)
    const cfg = {
      argv: ['node', DIST, '--model', MODEL, '--mode', mode, '--log-file', debugFile],
      cwd: FIXTURE_CWD,
      sends,
      readyText: [readyText],
      stableTicks: 4,
      total,
      cols: 120,
      rows: 40,
      out,
    }
    const cfgPath = path.join(RUN_HOME, `cfg-${name}.json`)
    writeFileSync(cfgPath, JSON.stringify(cfg))
    const startedAt = Date.now()
    const res = spawnSync(driver.python, [captureEngineEntry(driver, REPO), cfgPath], {
      encoding: 'utf-8',
      timeout: vshotBudgetMs(total * 200 + 40_000),
      cwd: FIXTURE_CWD,
      env: { ...baseEnv, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
    })
    const payload = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Payload) : null
    return {
      name,
      payload,
      status: res.status,
      stderr: res.stderr ?? '',
      captureFile,
      debugFile,
      fired: sends.map((_, i) => payload?.sendReceipts?.[i]?.atTick ?? -1),
      deadlines: sends.map(s => s.atTick),
      seconds: Math.round((Date.now() - startedAt) / 1000),
      finalGrid: payload ? gridText(payload.grid) : '',
      markGrid: (label: string): string => {
        const mark = payload?.marks?.find(m => m.label === label)
        return mark ? gridText(mark.grid) : ''
      },
    }
  }

  const sessionFiles = (): string[] => walk(path.join(RUN_HOME, 'projects')).filter(f => f.endsWith('.jsonl'))

  const driveReport = (leg: Leg, sends: Send[]): void => {
    check(`${leg.name}: vshot exited 0 with a grid`, leg.status === 0 && leg.payload !== null, `status=${leg.status} stderr=${leg.stderr.slice(-400)}; the PTY drive did not finish, so read the forensics lines at the end of this run and rebuild dist/mercury.mjs with bun run build.ts if it is stale`)
    console.log(`  ${leg.name}: sends fired at ticks ${leg.fired.join(', ')} (deadlines ${leg.deadlines.join(', ')}); ended: ${leg.payload?.endReason ?? '?'} after ${leg.seconds}s`)
    for (let i = 1; i < sends.length; i++) {
      const send = sends[i]!
      check(`${leg.name}: send ${i} delivered`, leg.fired[i]! > 0, `fired at ${leg.fired[i]}; the send was never delivered, so the screen it waited for never painted: read the final screen in the forensics lines at the end of this run`)
      if (send.awaitText === undefined) continue
      const onAwait = leg.fired[i]! > 0 && leg.fired[i]! < leg.deadlines[i]!
      console.log(`    ${leg.name}: send ${i} (${send.awaitText}) fired at ${leg.fired[i]} ${onAwait ? 'on its await' : `on its DEADLINE ${leg.deadlines[i]} (the await never painted — a slow boot or a stall)`}`)
    }
  }

  const productWord = (leg: Leg): { word: string[]; notices: string[]; ledger: string | null } => {
    const word = debugLogWord(leg.debugFile)
    for (const line of word) console.log(`  debug: ${line.slice(0, 300)}`)
    const notices = sessionFiles().flatMap(transcriptNotices)
    for (const notice of notices) console.log(`  notice: ${notice.slice(0, 300)}`)
    const ledger = healthLedgerWord(RUN_HOME)
    console.log(`  health ledger: ${ledger ?? 'none written'}`)
    return { word, notices, ledger }
  }

  console.log('============================================================')
  console.log(` wire prefix ${REPORT ? 'REPORT' : 'PROOF'} — the built bundle in a PTY, the API's laws on the fixture wire`)
  console.log('============================================================')

  const sends1: Send[] = [
    { atTick: 180, minTick: 3, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 2, data: '\r' },
    { atTick: 520, minTick: 10, awaitText: '? for shortcuts', awaitSettleTicks: 3, data: 'wire-prefix turn 1: find a deferred tool\r', mark: 'chat' },
    { atTick: 700, minTick: 10, awaitText: 'TURN-1-DONE', awaitSettleTicks: 4, data: 'wire-prefix turn 2: run the echo\r', mark: 't1' },
    { atTick: 820, minTick: 10, awaitText: 'TURN-2-DONE', awaitSettleTicks: 4, data: 'wire-prefix turn 3: find another deferred tool\r', mark: 't2' },
    { atTick: 940, minTick: 10, awaitText: 'TURN-3-DONE', awaitSettleTicks: 4, data: '/crewmates off\r', mark: 't3' },
    { atTick: 1000, minTick: 5, awaitText: 'crewmates off for this session', requireAwait: true, awaitSettleTicks: 3, data: '\x1b[Z', mark: 'toggle' },
    { atTick: 1060, minTick: 5, awaitText: 'flow on', awaitSettleTicks: 3, data: 'wire-prefix turn 4: plain\r', mark: 'flow' },
    ...Array.from({ length: 10 }, (_, n): Send => ({ atTick: 1180 + n * 10, minTick: 1, awaitText: n === 0 ? 'TURN-4-DONE' : `WARMUP-${n}-DONE`, requireAwait: true, awaitSettleTicks: 2, data: `wire-prefix warm-up ${n + 1}\r` })),
    { atTick: 1300, minTick: 1, awaitText: 'WARMUP-10-DONE', requireAwait: true, awaitSettleTicks: 2, data: '/compact\r', mark: 't4' },
    { atTick: 1320, minTick: 10, awaitText: 'Compacted', requireAwait: true, awaitSettleTicks: 4, data: 'wire-prefix turn 5: after the fold\r', mark: 'compact' },
  ]
  section('1D — leg 1 (the operator\'s actions): the drive completed')
  const leg1 = await runLeg('actions', 'apollo', sends1, 1440, 'TURN-5-DONE')
  driveReport(leg1, sends1)
  check('leg 1: the fifth reply painted on the final screen (TURN-5-DONE)', leg1.finalGrid.includes('TURN-5-DONE'), leg1.finalGrid.split('\n').slice(-16).join('\n') + '\n; the fifth reply never painted, so find the turn that stalled in the debug log named by the replay line at the end of this run')
  check('leg 1: the fold painted its boundary row', leg1.finalGrid.includes('Compacted') || leg1.markGrid('compact').includes('Compacted'))

  section('1W — leg 1: every consecutive pair of the conversation, the first byte that moved')
  const rows1 = readCapture(leg1.captureFile)
  const stream1 = conversationRows(rows1)
  const pairs1 = printReport(rows1)
  const lookups1 = stream1.filter(r => (r.response?.text ?? '').startsWith(TOOL_SEARCH))
  const admissions1 = stream1.filter(r => JSON.stringify((r.body as WireBody).messages ?? []).includes('"tool_reference"'))
  console.log(`  lookups answered: ${lookups1.map(r => r.response?.text).join(' · ') || 'none'}; requests carrying an admission record: ${admissions1.length}`)
  check('leg 1: at least nine conversation requests (five turns, three tool rounds, the summariser)', stream1.length >= 9, String(stream1.length))
  check('leg 1: two lookups, both admitting a tool (a tool_reference record rides the later requests)', lookups1.length === 2 && admissions1.length >= 1, `lookups=${lookups1.length} admissions=${admissions1.length}; each ToolSearch lookup must come back as a tool_reference record on a later request, so replay the capture named at the end of this run`)
  check('leg 1: the shell command ran (a Bash tool_result rides a later request)', stream1.some(r => JSON.stringify((r.body as WireBody).messages ?? []).includes('wire-prefix-echo')))

  section('1P — leg 1: the product\'s own word beside the wire')
  const word1 = productWord(leg1)

  const sends2: Send[] = [
    { atTick: 180, minTick: 3, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 2, data: '\r' },
    { atTick: 520, minTick: 10, awaitText: '? for shortcuts', awaitSettleTicks: 3, data: 'wire-prefix turn 1: find a deferred tool\r', mark: 'chat' },
    { atTick: 700, minTick: 10, awaitText: 'TURN-1-DONE', awaitSettleTicks: 4, data: 'wire-prefix turn 3: find another deferred tool\r', mark: 't1' },
    { atTick: 880, minTick: 10, awaitText: 'TURN-3-DONE', awaitSettleTicks: 4, data: `/model ${OTHER_MODEL}\r`, mark: 't3' },
    { atTick: 900, afterPrevTicks: 8, data: 'continue\r', mark: 'switched-opus' },
    { atTick: 1120, minTick: 5, awaitText: 'OPUS-CONTINUED', awaitSettleTicks: 4, data: '\x1b[Z', mark: 'opus-continue' },
    { atTick: 1160, afterPrevTicks: 6, data: '\x1b[Z', mark: 'to-default' },
    { atTick: 1260, minTick: 5, awaitText: 'implement mode on', awaitSettleTicks: 3, data: 'wire-prefix turn 4: on the other model\r', mark: 'implement' },
    { atTick: 1440, minTick: 10, awaitText: 'OPUS-TURN-4-DONE', awaitSettleTicks: 4, data: `/model ${MODEL}\r`, mark: 'opus-t4' },
    { atTick: 1460, afterPrevTicks: 8, data: 'wire-prefix turn 5: back on the first model\r', mark: 'switched-back' },
    { atTick: 1600, minTick: 10, awaitText: 'TURN-5-DONE', awaitSettleTicks: 4, data: 'wire-prefix turn 6: once more\r', mark: 't5' },
  ]
  section('2D — leg 2 (the model round trip): the drive completed')
  const leg2 = await runLeg('roundtrip', 'flow', sends2, 1760, 'TURN-6-DONE')
  driveReport(leg2, sends2)
  check('leg 2: the seat was born in flow (the band says so at the first prompt)', leg2.markGrid('chat').includes('flow on'), leg2.markGrid('chat').split('\n').filter(l => l.includes(' on')).join(' | ').slice(0, 200))
  check('leg 2: the sixth reply painted on the final screen (TURN-6-DONE)', leg2.finalGrid.includes('TURN-6-DONE'), leg2.finalGrid.split('\n').slice(-16).join('\n'))
  const opusContinueGrid = leg2.markGrid('opus-continue')
  const opusAnswered = leg2.fired[5]! > 0 && leg2.fired[5]! < leg2.deadlines[5]!
  const stallLines = opusContinueGrid.split('\n').filter(l => /no stream events|stuck|thinking|0 tokens|requesting/i.test(l)).map(l => l.trim()).slice(0, 4)
  console.log(`  leg 2: the Opus turn ${opusAnswered ? 'answered before the mode switch' : 'had NOT answered when the mode switch fired (the deadline)'}; screen then: ${stallLines.join(' | ') || 'nothing stall-shaped'}`)

  section('2W — leg 2: every consecutive pair of the conversation, the first byte that moved')
  const rows2 = readCapture(leg2.captureFile)
  const stream2 = conversationRows(rows2)
  const pairs2 = printReport(rows2)
  const refused2 = stream2.filter(r => r.response?.status !== undefined && r.response.status !== 200)
  const opusRows = stream2.filter(r => String((r.body as WireBody).model ?? '').includes('opus'))
  console.log(`  leg 2: ${opusRows.length} request(s) to ${OTHER_MODEL}; refused: ${refused2.length}${refused2.length ? ` (${refused2.map(r => `#${r.seq} ${r.response?.error}`).join(' | ')})` : ''}`)
  for (const r of opusRows.slice(0, 2)) {
    const body = r.body as WireBody
    console.log(`  leg 2: to ${OTHER_MODEL} #${r.seq}: thinking=${JSON.stringify(body.thinking)} tools=${Array.isArray(body.tools) ? body.tools.length : 0} messages=${Array.isArray(body.messages) ? body.messages.length : 0} betas=${r.headers?.['anthropic-beta'] ?? '?'}`)
  }
  check('leg 2: the switch reached the wire (at least one request to the other model) and the way back (a later request to the first model)', opusRows.length >= 1 && stream2.some(r => (r.seq ?? 0) > (opusRows[opusRows.length - 1]!.seq ?? 0) && String((r.body as WireBody).model ?? '') === MODEL), `opus=${opusRows.length}`)

  section('2P — leg 2: the product\'s own word beside the wire')
  const word2 = productWord(leg2)

  section(REPORT ? 'T — the tables (report mode asserts nothing here)' : 'L — the law')
  const tally = (label: string, pairs: PairReport[]): { unlawful: PairReport[]; lawful: PairReport[] } => {
    const unlawful = pairs.filter(p => !p.verdict.held && p.lawful === null && !p.retry)
    const lawful = pairs.filter(p => !p.verdict.held && p.lawful !== null)
    console.log(`  ${label}: ${pairs.length} pairs — ${pairs.filter(p => p.verdict.held).length} held · ${lawful.length} moved on a lawful change (${lawful.map(p => p.lawful).join(', ') || 'none'}) · ${unlawful.length} rewrote sent history`)
    for (const p of unlawful) console.log(`    rewrite: #${p.prevSeq}→#${p.curSeq} at ${p.verdict.diff?.path}`)
    return { unlawful, lawful }
  }
  const t1 = tally('leg 1', pairs1)
  const t2 = tally('leg 2', pairs2)
  if (!REPORT) {
    for (const [leg, stream] of [[1, stream1], [2, stream2]] as const) {
      check(`leg ${leg}: no captured request carries a retired tool head`, stream.length > 0 && stream.every(row => FORBIDDEN_HEAD_WORDS.every(word => !JSON.stringify(row.body).includes(word))))
    }
    check('leg 1: every pair outside the compaction holds (no rewrite of sent history)', t1.unlawful.length === 0, t1.unlawful.map(p => `#${p.prevSeq}→#${p.curSeq} ${p.verdict.diff?.path}`).join(' | ') + '; a request rewrote history sent earlier at the path shown, so stop whatever changed that part of the prompt between turns (replay the capture named at the end of this run to see the first byte that moved)')
    check('leg 1: the compaction head is the only prefix move (the summariser\'s own request holds like any other)', t1.lawful.length === 1 && t1.lawful[0]!.lawful === 'compaction', t1.lawful.map(p => `#${p.prevSeq}→#${p.curSeq} ${p.lawful}`).join(' | ') + '; exactly one pair, the compaction, may move the prefix: replay the capture named at the end of this run')
    const unlawfulDrops1 = stream1.filter(r => (r.response?.input_transformations?.length ?? 0) > 0 && !pairs1.some(p => p.curSeq === r.seq && p.lawful !== null))
    check('leg 1: the API dropped no thinking outside the compaction', unlawfulDrops1.length === 0, unlawfulDrops1.map(r => `#${r.seq} ${r.response?.input_transformations?.[0]?.path}`).join(' | ') + '; the fixture API dropped a thinking block it should have kept, so a thinking block was changed or moved on a held request: replay the capture named at the end of this run')
    check('leg 1: the operator never read the "Mercury defect" arm', !word1.notices.some(n => n.includes('Mercury defect')) && !(word1.ledger ?? '').includes('recurrent'), word1.notices.join(' | ').slice(0, 300))
    const cacheZero1 = pairs1.filter(p => p.lawful === null && p.cacheRead === 0)
    check('leg 1: the prompt cache read the prefix on every held pair (cache_read > 0 outside the compaction)', cacheZero1.length === 0, cacheZero1.map(p => `#${p.prevSeq}→#${p.curSeq}`).join(' | ') + '; the pairs listed held their prefix but read nothing from the cache, so check the cache_control placement on those requests in the capture named at the end of this run')
    const fold1 = pairs1.find(p => stream1.some(r => r.seq === p.prevSeq && isSummariserRequest(r.body as WireBody)))
    check('leg 1: the compaction keeps the tools and the system byte for byte, so the request after it reads them from the cache', fold1 !== undefined && fold1.verdict.term === 'messages' && (fold1.cacheRead ?? 0) > 0, `${fold1 === undefined ? 'no request followed the summariser' : `#${fold1.prevSeq}→#${fold1.curSeq} first moved at ${fold1.verdict.diff?.path}, cache_read=${fold1.cacheRead}`}; the request after the fold must send the tools and the system exactly as the summariser's request did, so find what rebuilt them at the fold in the capture named at the end of this run`)
    const landed1 = stream1.find(r => r.seq === fold1?.curSeq)?.body as WireBody | undefined
    const loaded1 = lookups1.map(r => /select:([^"]+)/.exec(r.response?.text ?? '')?.[1] ?? '?')
    const crossed1 = loaded1.map(name => ({ name, deferred: ((landed1?.tools ?? []) as Block[]).some(tool => tool.name === name && tool.defer_loading === true), referenced: landed1 !== undefined && referencedToolNames(landed1).has(name) }))
    check('leg 1: every tool the session loaded before the compaction stays loaded after it, still deferred and named by a tool_reference', crossed1.length === 2 && crossed1.every(tool => tool.deferred && tool.referenced), `${crossed1.map(tool => `${tool.name} deferred=${tool.deferred} tool_reference=${tool.referenced}`).join(' | ')}; a tool ToolSearch loaded must cross the fold as a tool_reference record beside an unchanged tool list (readmitAcrossFold in src/models/roads/toolEconomy.ts)`)
    const afterFold1 = stream1.filter(r => fold1 !== undefined && (r.seq ?? 0) >= fold1.curSeq)
    const searchedAgain1 = afterFold1.filter(r => (r.response?.text ?? '').startsWith(TOOL_SEARCH))
    const carriedCall1 = afterFold1.find(r => (r.response?.text ?? '').startsWith(CARRIED))
    const carriedResult1 = carriedCall1 === undefined ? null : toolResultIn(afterFold1, `toolu_msg_wt_${carriedCall1.seq}`)
    check(`leg 1: the turn after the compaction calls ${CARRIED}, loaded before it, with no new ToolSearch, and the call runs`, searchedAgain1.length === 0 && carriedResult1 !== null && !carriedResult1.error && carriedResult1.text.includes('Window:'), `${searchedAgain1.length} new ToolSearch call(s) after the fold; the ${CARRIED} call ${carriedCall1 === undefined ? 'was never made' : `came back ${carriedResult1 === null ? 'with no result' : `${carriedResult1.error ? 'as an error: ' : ''}${carriedResult1.text.slice(0, 200)}`}`}; the stand-in calls ${CARRIED} only when the request after the fold still loads it (deferred and named by a tool_reference, or listed in full), as the API expands it`)

    check('leg 2: every pair outside the two model switches holds', t2.unlawful.length === 0, t2.unlawful.map(p => `#${p.prevSeq}→#${p.curSeq} ${p.verdict.diff?.path}`).join(' | ') + '; a request outside the two model switches rewrote history sent earlier at the path shown (replay the capture named at the end of this run)')
    check('leg 2: the model switches are the only prefix moves', t2.lawful.every(p => p.lawful === 'model-switch') && t2.lawful.length <= 2, t2.lawful.map(p => `#${p.prevSeq}→#${p.curSeq} ${p.lawful}`).join(' | '))
    check('leg 2: the fixture refused nothing (the client never sent an illegal shape)', refused2.length === 0, refused2.map(r => `#${r.seq} ${r.response?.error}`).join(' | ') + '; the request shape named in each error is one the real API refuses, so change the client request builder to stop sending it')
    const drops2 = stream2.filter(r => (r.response?.input_transformations?.length ?? 0) > 0)
    check('leg 2: the API dropped no thinking (the other model\'s blocks stay out, the first model\'s prefixes hold)', drops2.length === 0, drops2.map(r => `#${r.seq} ${r.response?.input_transformations?.[0]?.path}`).join(' | '))
    check('leg 2: the Opus turn answered before the mode switch (no stall on a compliant wire)', opusAnswered, stallLines.join(' | ') + '; the turn on the other model had not answered when the mode switch fired, so read the final screen in the forensics lines at the end of this run')
    check('leg 2: the operator never read the "Mercury defect" arm', !word2.notices.some(n => n.includes('Mercury defect')), word2.notices.join(' | ').slice(0, 300))
  }

  if (failures > 0 || REPORT) {
    for (const leg of [leg1, leg2]) {
      console.log(`\n[forensics] ${leg.name} capture: ${leg.captureFile}`)
      console.log(`[forensics] replay:  node scripts/api/wire-prefix-replay.ts ${leg.captureFile} --log-file ${leg.debugFile} --home ${RUN_HOME}`)
    }
    if (failures > 0) {
      console.log(`[forensics] leg 2 final screen:\n${leg2.finalGrid.split('\n').slice(-20).join('\n')}`)
    }
  }
  console.log(`\n ${checks} checks, ${failures} failures`)
  process.exit(failures === 0 ? 0 : 1)
}

function toolResultIn(rows: CaptureRow[], toolUseId: string): { text: string; error: boolean } | null {
  for (const row of rows) {
    for (const message of ((row.body as WireBody).messages ?? []) as Row[]) {
      if (!Array.isArray(message.content)) continue
      for (const block of message.content as Block[]) {
        if (block.type !== 'tool_result' || block.tool_use_id !== toolUseId) continue
        const content = block.content
        const text = typeof content === 'string' ? content : Array.isArray(content) ? (content as Block[]).map(part => String(part.text ?? '')).join('\n') : ''
        return { text, error: block.is_error === true }
      }
    }
  }
  return null
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    try {
      if (statSync(full).isDirectory()) out.push(...walk(full))
      else out.push(full)
    } catch {
    }
  }
  return out
}

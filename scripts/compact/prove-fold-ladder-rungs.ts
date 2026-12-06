#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mock } from 'bun:test'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

delete process.env.NODE_ENV
for (const key of ['MERCURY_HOME', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'MERCURY_EFFORT_LEVEL', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_SM_COMPACT', 'ANTHROPIC_API_KEY', 'MERCURY_COMPACT_KEEP_TAIL', 'MERCURY_BLOCKING_LIMIT_OVERRIDE', 'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_CTX_COMPACTION', 'MERCURY_THINKING_BUDGET']) delete process.env[key]
if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
mkdirSync(process.env.MERCURY_CONFIG_DIR, { recursive: true })
const proofHome = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR, 'fold-ladder-rungs-'))
process.env.MERCURY_CONFIG_DIR = proofHome
process.on('exit', () => rmSync(proofHome, { recursive: true, force: true }))
process.env.MERCURY_CREDENTIAL_STORE = 'file'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const record = (line: string): void => console.log(`  [record] ${line}`)
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const watchdog = setTimeout(() => {
  console.log('\nTIMEOUT — the fold ladder rungs prover exceeded 300s')
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const LOCAL_MODEL = 'small-window:latest'
const LOCAL_SERVED = 32_768
const localHits: Array<{ url: string; chars: number; body: Record<string, unknown> }> = []
let localAnswer: (body: Record<string, unknown>) => string = () => 'a summary'
function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const ollama = await new Promise<{ server: Server; root: string }>(resolve => {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', chunk => {
      raw += String(chunk)
    })
    req.on('end', () => {
      const url = req.url ?? ''
      if (url === '/api/tags') return json(res, 200, { models: [{ name: LOCAL_MODEL, model: LOCAL_MODEL, size: 1, details: { family: 'llama', parameter_size: '9B', quantization_level: 'Q4_K_M' } }] })
      if (url === '/api/version') return json(res, 200, { version: '0.34.4' })
      if (url === '/api/ps') return json(res, 200, { models: [{ name: LOCAL_MODEL, model: LOCAL_MODEL, size: 1, context_length: LOCAL_SERVED, expires_at: '2026-01-01T00:00:00Z' }] })
      if (url === '/api/show') return json(res, 200, { modelfile: '', parameters: '', details: {}, model_info: { 'general.architecture': 'llama', 'llama.context_length': 131072 }, capabilities: ['completion', 'tools'] })
      if (url === '/api/generate') return json(res, 200, { model: LOCAL_MODEL, response: '', done: true, done_reason: 'load' })
      if (url === '/v1/chat/completions' || url === '/api/chat') {
        let body: Record<string, unknown> = {}
        try {
          body = JSON.parse(raw) as Record<string, unknown>
        } catch {
          body = {}
        }
        localHits.push({ url, chars: raw.length, body })
        const text = localAnswer(body)
        if (url === '/api/chat') {
          res.writeHead(200, { 'content-type': 'application/x-ndjson' })
          if (text !== '') res.write(`${JSON.stringify({ model: LOCAL_MODEL, created_at: '2026-01-01T00:00:00Z', message: { role: 'assistant', content: text }, done: false })}\n`)
          res.write(`${JSON.stringify({ model: LOCAL_MODEL, created_at: '2026-01-01T00:00:00Z', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: Math.round(raw.length / 4), eval_count: 20 })}\n`)
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: LOCAL_MODEL, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: Math.round(raw.length / 4), completion_tokens: 20, total_tokens: Math.round(raw.length / 4) + 20 } })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      json(res, 404, { error: 'not found' })
    })
  })
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    resolve({ server, root: `http://127.0.0.1:${port}` })
  })
})
process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${ollama.root}`

const { startOverflowFixture } = await import('./overflowFixture.ts')
type Captured = import('./overflowFixture.ts').Captured
type Turn = import('./overflowFixture.ts').Turn
const fixture = await startOverflowFixture()
Object.assign(process.env, fixture.env)
process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${ollama.root}`
delete process.env.MERCURY_LOCAL_BASE_URL
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
setIsInteractive(false)
const { refreshGeminiCatalogue } = await import('../../src/models/roads/gemini/geminiCatalogue.ts')
const { getContextWindowForModel } = await import('../../src/models/facts/capabilities.ts')
const { getAutoFoldThreshold, getBlockingLimit, getEffectiveContextWindowSize } = await import('../../src/engine/compaction/autoFold.ts')
const { tokenCountWithEstimation } = await import('../../src/engine/context-window/contextTokenCount.ts')
const { requestGaugeDigest } = await import('../../src/engine/run/requestGauge.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { FileStateCache, READ_FILE_STATE_CACHE_SIZE } = await import('../../src/platform/files/fileStateCache.ts')
let hookInstructions: string | null = null
const fire = await import('../../src/integrations/event-hooks/fire.ts')
const realFireHooks = fire.fireHooks
mock.module('../../src/integrations/event-hooks/fire.ts', () => ({
  ...fire,
  fireHooks: async (...args: Parameters<typeof realFireHooks>) => {
    const result = await realFireHooks(...args)
    return hookInstructions !== null && args[0] === 'compaction.before' ? { ...result, answer: { ...result.answer, instructions: hookInstructions } } : result
  },
}))
const compactModule = await import('../../src/engine/compaction/foldConversation.ts')
const { foldConversation, partialFoldConversation, buildPostFoldMessages, PROSE_SKIPPED_KEY, ERROR_MESSAGE_NO_SUMMARY, summaryAnswerFault, FOLD_WINDOW_REFUSAL_KEY } = compactModule
const faultOf = (response: Parameters<typeof summaryAnswerFault>[0]): string | null => summaryAnswerFault(response, false)
const { refreshLocalDiscovery } = await import('../../src/models/roads/local/localDiscovery.ts')
const { localRecordFor } = await import('../../src/models/roads/local/localCatalogue.ts')
const windowModule = await import('../../src/models/roads/local/localWindow.ts')
await refreshLocalDiscovery({ force: true })
windowModule.writeLocalWindowSetting?.({ id: LOCAL_MODEL }, 'server')
type Message = import('../../src/engine/message-shapes/message.ts').Message
type AssistantMessage = import('../../src/engine/message-shapes/message.ts').AssistantMessage

const GEMINI = 'gemini-3-pro'
const GEMINI_WINDOW = 1_048_576
const GEMINI_CHARS_PER_TOKEN = 2.94
const geminiCount = (body: Record<string, unknown>): number => Math.round(JSON.stringify(body).length / GEMINI_CHARS_PER_TOKEN)
const fetchImpl: typeof fetch = async () =>
  new Response(JSON.stringify({ models: [{ name: `models/${GEMINI}`, displayName: 'fixture', inputTokenLimit: GEMINI_WINDOW, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'], thinking: true }] }), { status: 200, headers: { 'content-type': 'application/json' } })
await refreshGeminiCatalogue('api-key', { force: true, fetchImpl })

let uuidSeq = 0
const nextUuid = (): string => `00000000-0000-4000-a000-${String(++uuidSeq).padStart(12, '0')}`
function filler(chars: number, label: string): string {
  let out = ''
  let n = 0
  while (out.length < chars) out += `${++n}\t${label}: a fixture line standing in for the recorded bytes\n`
  return out.slice(0, chars)
}
function assistantRow(model: string, id: string, blocks: unknown[], usage: { input: number; output: number; cacheRead?: number }, stop = 'tool_use'): AssistantMessage {
  return {
    type: 'assistant',
    uuid: nextUuid(),
    timestamp: new Date().toISOString(),
    requestId: `req_${id}`,
    message: { id, type: 'message', role: 'assistant', model, content: blocks, stop_reason: stop, stop_sequence: null, usage: { input_tokens: usage.input, output_tokens: usage.output, cache_read_input_tokens: usage.cacheRead ?? 0, cache_creation_input_tokens: 0 } },
  } as unknown as AssistantMessage
}
type Rig = { rounds: number; resultChars: number; model: string; lastUsage: { input: number; output: number; cacheRead?: number }; gauge?: { ratio: number; fixed: number } }
function conversation(rig: Rig): Message[] {
  const out: Message[] = [createUserMessage({ content: `ask 0: read the sources and write the memo ${filler(400, 'the operator ask')}` })]
  for (let i = 0; i < rig.rounds; i++) {
    const id = `call_${String(i).padStart(4, '0')}`
    const last = i === rig.rounds - 1
    out.push(assistantRow(rig.model, `msg_${i}`, [{ type: 'tool_use', id, name: 'Read', input: { file_path: `/fixture/source-${String(i).padStart(3, '0')}.ts` } }], last ? rig.lastUsage : { input: 1000 + i * 10, output: 50 }))
    out.push(createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content: filler(rig.resultChars, `result ${id}`) }] as never }))
  }
  if (rig.gauge !== undefined) {
    const anchor = [...out].reverse().find(row => row.type === 'assistant') as AssistantMessage & { contextGauge?: unknown }
    const first = out.indexOf(anchor)
    anchor.contextGauge = { version: 1, key: `gemini:${rig.model}:c1`, epoch: 0, digest: requestGaugeDigest(out.slice(0, first)), rawTokens: 0, fixed: { digest: 'fixed', tokens: rig.gauge.fixed }, density: { ratio: rig.gauge.ratio, samples: 20, residuals: [] }, sample: { eligible: true, denominator: 20_000, measured: 27_200, reason: 'matched-request-tail' } }
  }
  return out
}

const state = { toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, crewmateNameRegistry: new Map(), mcp: { clients: [], tools: [], commands: [], resources: {} }, effortValue: 'high' }
function makeContext(model: string, messages: Message[]): Record<string, unknown> {
  return {
    abortController: new AbortController(),
    getAppState: () => state,
    setAppState: () => {},
    messages,
    readFileState: new FileStateCache(READ_FILE_STATE_CACHE_SIZE, 25 * 1024 * 1024),
    options: { tools: [], commands: [], mcpClients: [], engineModel: model, maxThinkingTokens: 0, thinkingConfig: { type: 'enabled', budget_tokens: 8_000 }, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [] } },
  }
}
type Drive = { landed: boolean; error?: string; pre?: number; post?: number; kept?: number; notes?: string[]; summaryText?: string; result?: Awaited<ReturnType<typeof foldConversation>>; ms: number }
async function fold(model: string, messages: Message[], road: 'auto' | 'manual' = 'manual', typed?: string): Promise<Drive> {
  const context = makeContext(model, messages)
  const cache = { systemPrompt: ['fixture system prompt'], userContext: {}, systemContext: {}, toolUseContext: context, forkContextMessages: messages } as never
  const started = Date.now()
  try {
    const result = await foldConversation(messages, context as never, cache, road === 'auto', typed, road === 'auto', { isRefold: false, turnsSincePreviousFold: -1, autoFoldThreshold: getAutoFoldThreshold(model) }, undefined, model)
    const summary = result.summaryMessages[0]
    return { landed: true, pre: result.preFoldTokenCount, post: result.truePostFoldTokenCount, kept: result.messagesToKeep?.length ?? 0, notes: result.notes, summaryText: summary !== undefined && typeof summary.message.content === 'string' ? summary.message.content : '', result, ms: Date.now() - started }
  } catch (error) {
    return { landed: false, error: error instanceof Error ? error.message : String(error), ms: Date.now() - started }
  }
}
const SUMMARY: Turn = { text: '<summary>1. Operator Intent: read the sources and write the memo.\n8. Where Work Stands: the sources are read.\n10. Agents in flight: none.</summary>', usage: { input: 1000, output: 60 } }
const PLAIN_SUMMARY = 'The parser now supports quoted commas and escaped quotes, and fourteen checks pass on the tip. The operator asked for case-insensitive deduplication next. The command-line check comes after it, then the notes for the release.'
const NOT_A_SUMMARY_FIX = "summaryAnswerFault in src/engine/compaction/fold/summaryCheck.ts must call an answer a fault when it holds none of SUMMARY_SECTION_TITLES and has fewer words than the headings summarySkeleton gives (src/engine/compaction/summariserPrompt.ts), and pass every answer that holds a title or has as many words"
const NOT_SUMMARIES = ['f07: 260162\nNow reading f08.txt:', 'f08: 268081\nNow reading f10.txt:', 'The operator has stopped me. The operator said to stop.', 'f10.txt - last line: 0110 keel pier storm shoal net harbour anchor deck chart dawn beacon\nLet me continue reading f11.txt:']
const wordsOf = (text: string): number => Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)).filter(segment => segment.isWordLike).length
const thinkingLevelOf = (request: Captured): string => String(((request.body.generationConfig as { thinkingConfig?: { thinkingLevel?: string } } | undefined)?.thinkingConfig?.thinkingLevel) ?? 'none')
const keepsGenerationSettings = (requests: Captured[]): boolean => requests.length > 0 && thinkingLevelOf(requests[0]!) === 'HIGH' && requests.every(request => JSON.stringify(request.body.generationConfig) === JSON.stringify(requests[0]!.body.generationConfig))

section('R1 (c) already over the window with the automatic fold failed: a 1,048,576-token Gemini seat at 1,03x,xxx tokens — the operator\'s /compact lands on rung 1 in one request')
{
  const messages = conversation({ rounds: 40, resultChars: 100_000, model: GEMINI, lastUsage: { input: 24_000, output: 1_200, cacheRead: 985_000 }, gauge: { ratio: 1.36, fixed: 40_000 } })
  const gauge = tokenCountWithEstimation(messages, GEMINI)
  record(`the gauge reads ${gauge.toLocaleString('en-US')} on window ${getContextWindowForModel(GEMINI).toLocaleString('en-US')} (threshold ${getAutoFoldThreshold(GEMINI).toLocaleString('en-US')}, blocking ${getBlockingLimit(GEMINI).toLocaleString('en-US')})`)
  check('the conversation is over the blocking limit (the automatic fold has failed, the turn was stopped)', gauge > getBlockingLimit(GEMINI), `${String(gauge)} — the rig must read over getBlockingLimit; fix the conversation rig above or tokenCountWithEstimation in src/engine/context-window/contextTokenCount.ts`)
  const sent: number[] = []
  fixture.script((request: Captured) => {
    const tokens = geminiCount(request.body)
    sent.push(tokens)
    return tokens > Math.floor(GEMINI_WINDOW * 0.95) ? { text: '' } : SUMMARY
  })
  const run = await fold(GEMINI, messages, 'manual')
  record(`/compact: ${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${sent.length} request(s) of ${sent.map(n => n.toLocaleString('en-US')).join(', ')} tokens by the provider's density; ${run.ms} ms`)
  check('the manual fold landed (red on the base: Failed to generate a conversation summary.)', run.landed, `${run.error ?? ''} — the manual fold must land on rung 1; read prefitSummariserInput in src/engine/compaction/fold/summariserFit.ts and summariseForFold in src/engine/compaction/fold/foldSummary.ts`)
  check('rung 1: one request, under the window by the provider\'s count', sent.length === 1 && sent[0]! <= Math.floor(GEMINI_WINDOW * 0.95), `${sent.join(',')} — over the blocking limit the input must be pre-fitted to one request within 95% of the window; fix prefitSummariserInput in src/engine/compaction/fold/summariserFit.ts`)
  check('the prose summary is the model\'s (no skipped-prose line, no receipt note)', (run.summaryText ?? '').includes('Where Work Stands') && !(run.summaryText ?? '').includes(PROSE_SKIPPED_KEY) && (run.notes ?? []).length === 0, `${JSON.stringify(run.notes)} — a model summary must carry no skipped-prose note; check proseSkippedNote in src/engine/compaction/fold/ladder.ts`)
  check('the post-fold context is under the threshold with a verbatim tail', (run.post ?? Infinity) < getAutoFoldThreshold(GEMINI) && (run.kept ?? 0) > 0, `${run.post} / ${run.kept}`)
}

section('R2 (c, the provider answers nothing whatever it is sent): rung 2 halves the input without reducing thinking or effort, twice; rung 3 lands the fold on Mercury\'s own records and says so in one line')
{
  const messages = conversation({ rounds: 40, resultChars: 100_000, model: GEMINI, lastUsage: { input: 24_000, output: 1_200, cacheRead: 985_000 }, gauge: { ratio: 1.36, fixed: 40_000 } })
  const before = fixture.captured.length
  fixture.script(() => ({ text: '' }))
  const run = await fold(GEMINI, messages, 'manual')
  const requests = fixture.captured.slice(before)
  record(`${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${requests.length} request(s); thinking levels on the wire: ${requests.map(thinkingLevelOf).join(', ')}; ${run.ms} ms`)
  check('the fold landed without a model (red on the base: Failed to generate a conversation summary.)', run.landed, `${run.error ?? ''} — when the model answers nothing the ladder must end on rung 3 (foldAllAsText, proseSkippedLine) in src/engine/compaction/fold/ladder.ts`)
  check('rung 2: every retry preserves the first request\'s thinking, effort and output fields', requests.length >= 3 && keepsGenerationSettings(requests), `${requests.map(thinkingLevelOf).join(',')} — each retry must reuse the first request thinking and generation settings; fix summarizeWithPtlRetry in src/engine/compaction/fold/ladder.ts`)
  check('rung 2 is bounded: two no-summary retries and no more', requests.length <= 4, `${String(requests.length)} — NO_SUMMARY_RETRY_LIMIT in src/engine/compaction/fold/ladder.ts bounds the retries`)
  const line = `${PROSE_SKIPPED_KEY}: the answer had no text (stop reason end_turn; 0 thinking blocks, 0 tool calls).`
  check('the summary card opens on the one-line notice naming the cause', (run.summaryText ?? '').includes(line), `${(run.summaryText ?? '').slice(0, 400)} — the card must open on the one-line cause; see proseSkippedLine in src/engine/compaction/fold/ladder.ts`)
  check('the receipt carries the same line as its note', (run.notes ?? []).some(note => note.startsWith(line)), `${JSON.stringify(run.notes)} — the receipt note must equal the card line; see proseSkippedNote in src/engine/compaction/fold/ladder.ts`)
  const post = run.result === undefined ? [] : buildPostFoldMessages(run.result)
  const kinds = post.map(row => (row.type === 'system' ? `system:${(row as { subtype?: string }).subtype ?? ''}` : row.type === 'attachment' ? `attachment:${(row as { attachment: { type: string } }).attachment.type}` : row.type))
  check('the records carry the fold: the boundary, the summary row with the fold ledger, the kept tail', kinds[0] === 'system:compact_boundary' && kinds[1] === 'user' && (run.summaryText ?? '').includes('Folded work') && (run.kept ?? 0) > 0, `${kinds.slice(0, 6).join(' · ')} — buildPostFoldMessages in src/engine/compaction/fold/foldResult.ts must emit the boundary and the summary row with the fold ledger, then the kept tail`)
  check('the post-fold context is under the threshold', (run.post ?? Infinity) < getAutoFoldThreshold(GEMINI), String(run.post))
}

section('R3 a Gemini-shaped empty candidate on an ordinary fold is rung 2, not a throw: the halved retry answers and the fold lands with the model\'s prose')
{
  const messages = conversation({ rounds: 6, resultChars: 4_000, model: GEMINI, lastUsage: { input: 9_000, output: 300 } })
  const before = fixture.captured.length
  fixture.script([{ text: '' }, SUMMARY, SUMMARY, SUMMARY])
  const run = await fold(GEMINI, messages, 'auto')
  const requests = fixture.captured.slice(before)
  record(`${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${requests.length} request(s); thinking levels ${requests.map(thinkingLevelOf).join(', ')}`)
  check('the fold landed (red on the base: Failed to generate a conversation summary. after one request)', run.landed, `${run.error ?? ''} — an empty candidate must be retried on half the input; fix summarizeWithPtlRetry in src/engine/compaction/fold/ladder.ts`)
  check('the empty candidate was retried on half the input with thinking and effort unchanged and the fold carries the model\'s prose', requests.length === 3 && keepsGenerationSettings(requests) && (run.summaryText ?? '').includes('Where Work Stands') && !(run.summaryText ?? '').includes(PROSE_SKIPPED_KEY), `${requests.length} · ${(run.summaryText ?? '').slice(0, 200)} — expect 3 requests: the empty one, then two halves; see summarizeWithPtlRetry in src/engine/compaction/fold/ladder.ts`)
  check('the retry\'s second half opened on the first half\'s part capsule', JSON.stringify(requests[2]?.body ?? {}).includes('earlier turns folded into this summary for the compaction'), `${JSON.stringify(requests[2]?.body ?? {}).slice(0, 200)} — the second half must open on the first half capsule; see partCapsule in src/engine/compaction/fold/ladder.ts`)
}

section('R4 an answer that spent its output before any text (finish reason MAX_TOKENS) is the same rung')
{
  const messages = conversation({ rounds: 6, resultChars: 4_000, model: GEMINI, lastUsage: { input: 9_000, output: 300 } })
  const before = fixture.captured.length
  fixture.script([{ text: '', finishReason: 'max_tokens' }, SUMMARY, SUMMARY, SUMMARY])
  const run = await fold(GEMINI, messages, 'auto')
  const requests = fixture.captured.slice(before)
  record(`${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${requests.length} request(s)`)
  check('the fold landed with the model\'s prose (red on the base: Compaction was interrupted before a summary arrived)', run.landed && (run.summaryText ?? '').includes('Where Work Stands') && requests.length === 3, `${run.error ?? String(requests.length)} — a max_tokens answer with no text must take the same halving retry; see summarizeWithPtlRetry in src/engine/compaction/fold/ladder.ts`)
  check('an output-limit retry preserves the first request\'s thinking, effort and output fields', keepsGenerationSettings(requests), requests.map(thinkingLevelOf).join(','))
}

section('R5 (d) a 32,768-token local model: the fold lands with the summariser\'s input shaped to the served window, and lands on rung 3 when the model answers nothing')
{
  const model = `local/${LOCAL_MODEL}`
  check('discovery states the served window (32,768 · served)', localRecordFor(model)?.contextWindow?.tokens === LOCAL_SERVED, JSON.stringify(localRecordFor(model)?.contextWindow))
  const messages = conversation({ rounds: 30, resultChars: 8_000, model, lastUsage: { input: 60_000, output: 300 } })
  record(`the gauge reads ${tokenCountWithEstimation(messages, model).toLocaleString('en-US')} on window ${getContextWindowForModel(model).toLocaleString('en-US')} (threshold ${getAutoFoldThreshold(model).toLocaleString('en-US')}, blocking ${getBlockingLimit(model).toLocaleString('en-US')})`)
  localHits.length = 0
  localAnswer = () => '<summary>1. Operator Intent: read the sources and write the memo.\n8. Where Work Stands: the sources are read.\n10. Agents in flight: none.</summary>'
  const run = await fold(model, messages, 'auto')
  const largest = localHits.reduce((max, hit) => Math.max(max, hit.chars), 0)
  record(`${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${localHits.length} request(s); the largest request ${largest.toLocaleString('en-US')} chars (≈${Math.round(largest / 3.9).toLocaleString('en-US')} tokens by the local wire's count); ${run.ms} ms`)
  check(`the fold landed (red on the base: ${FOLD_WINDOW_REFUSAL_KEY} …)`, run.landed, `${run.error ?? ''} — the summariser input must be shaped to the served window; see summariserFitFor in src/engine/compaction/fold/summariserFit.ts`)
  check('every summariser request fitted the served window, so the silent-truncation guard never fired and nothing was sent over the window', localHits.length >= 1 && localHits.every(hit => hit.chars / 3.9 <= LOCAL_SERVED), `${localHits.length} requests, largest ${largest}`)
  check('the fold ran in parts: the oldest rounds folded into part capsules ahead of the final request', localHits.length >= 2 && localHits.some(hit => JSON.stringify(hit.body).includes('earlier turns folded into this summary for the compaction')), String(localHits.length))
  check('the kept tail was split off before the send: the newest round\'s call never reached the summariser, and the fold kept it verbatim (red on 41304f7c53: the stand-in for the summary was the whole 8,192-token reserve, larger than the landing, so no split ever fitted and the newest round rode every part)', localHits.length >= 1 && localHits.every(hit => !JSON.stringify(hit.body).includes('call_0029')) && (run.kept ?? 0) > 0, `${localHits.filter(hit => JSON.stringify(hit.body).includes('call_0029')).length} of ${localHits.length} requests carried call_0029; kept ${run.kept}`)
  check('the post-fold context is under the threshold', (run.post ?? Infinity) < getAutoFoldThreshold(model), `${run.post} vs ${getAutoFoldThreshold(model)}`)
  localHits.length = 0
  localAnswer = () => ''
  const silent = await fold(model, messages, 'auto')
  record(`a model that answers nothing: ${silent.landed ? 'LANDED' : `FAILED (${silent.error})`} after ${localHits.length} request(s)`)
  check('rung 3: the fold lands on the records when the local model answers nothing, the card naming the cause', silent.landed && (silent.summaryText ?? '').includes(`${PROSE_SKIPPED_KEY}: the answer had no text`), silent.error ?? (silent.summaryText ?? '').slice(0, 200))
  check('and the requests stayed bounded', localHits.length <= 8, String(localHits.length))
}

section('R6 the floor names its cause: the partial fold (no rung 3) and the answer classifier')
{
  const messages = conversation({ rounds: 3, resultChars: 2_000, model: GEMINI, lastUsage: { input: 3_000, output: 100 } })
  fixture.script(() => ({ text: '' }))
  const context = makeContext(GEMINI, messages)
  const cache = { systemPrompt: ['fixture system prompt'], userContext: {}, systemContext: {}, toolUseContext: context, forkContextMessages: messages } as never
  let error = ''
  try {
    await partialFoldConversation(messages, 0, context as never, cache, undefined, 'from')
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }
  record(`the partial fold's error: ${error}`)
  check('the partial road still refuses, and the sentence names the cause (red on the base: the generic "Failed to generate a conversation summary.")', error === `${ERROR_MESSAGE_NO_SUMMARY}: the answer had no text (stop reason end_turn; 0 thinking blocks, 0 tool calls)`, error)
  const row = (content: unknown[], stop: string | null): AssistantMessage => assistantRow(GEMINI, 'msg_x', content, { input: 10, output: 5 }, stop as string)
  check('a max_tokens answer names the output limit', (faultOf(row([{ type: 'text', text: 'partial' }], 'max_tokens')) ?? '').startsWith('the answer hit its output limit before a summary (stop reason max_tokens; 7 characters of text, 0 thinking blocks)'), faultOf(row([{ type: 'text', text: 'partial' }], 'max_tokens')) ?? 'null')
  check('a thinking-only answer names the thinking blocks', faultOf(row([{ type: 'thinking', thinking: 'hmm', signature: 's' }], 'end_turn')) === 'the answer had no text (stop reason end_turn; 1 thinking block, 0 tool calls)', faultOf(row([{ type: 'thinking', thinking: 'hmm', signature: 's' }], 'end_turn')) ?? 'null')
  check('the headings alone are named as such', faultOf(row([{ type: 'text', text: '1. Operator Intent:\n2. Technical Ground:' }], 'end_turn')) === "the answer carried the summary's headings and nothing under them")
  check('a refusal in prose is quoted', (faultOf(row([{ type: 'text', text: 'I cannot summarize this conversation.' }], 'end_turn')) ?? '').startsWith('the answer refused in prose: "I cannot summarize'))
  check('a summary in plain prose, with as many words as the nine headings, is no fault', faultOf(row([{ type: 'text', text: PLAIN_SUMMARY }], 'end_turn')) === null, `${faultOf(row([{ type: 'text', text: PLAIN_SUMMARY }], 'end_turn')) ?? 'null'}; ${NOT_A_SUMMARY_FIX}`)
  check('an unsettled answer (no stop reason) is the incomplete road, not a fault', faultOf(row([{ type: 'text', text: '' }], null)) === null)
}

section('R7 (a) under the budget nothing is shaped: the summariser reads the whole conversation as the session sent it, every result whole, the newest round included')
{
  const messages = conversation({ rounds: 8, resultChars: 3_000, model: GEMINI, lastUsage: { input: 12_000, output: 300 } })
  const before = fixture.captured.length
  fixture.script([SUMMARY])
  const run = await fold(GEMINI, messages, 'auto')
  const requests = fixture.captured.slice(before)
  const wire = JSON.stringify(requests[0]?.body ?? {})
  check('the fold landed in one request', run.landed && requests.length === 1, run.error ?? String(requests.length))
  check('the request carried every round whole: the first and the last tool call, every result\'s bytes, no capped body, no part capsule', wire.includes('call_0000') && wire.includes('call_0007') && !wire.includes('characters omitted for the compaction') && !wire.includes('earlier turns folded') && [...Array(8).keys()].every(i => wire.includes(`result call_${String(i).padStart(4, '0')}: a fixture line`)), wire.slice(0, 200))
}

section('R8 a provider that ends the response under its own policy is rung 2, then rung 3 — never a throw past the ladder and never a note installed as the summary')
{
  const geminiRows = conversation({ rounds: 6, resultChars: 4_000, model: GEMINI, lastUsage: { input: 9_000, output: 300 } })
  let before = fixture.captured.length
  fixture.script([{ refusal: true }, SUMMARY, SUMMARY, SUMMARY])
  const once = await fold(GEMINI, geminiRows, 'auto')
  let requests = fixture.captured.slice(before)
  record(`Gemini SAFETY once: ${once.landed ? 'LANDED' : `FAILED (${once.error})`} after ${requests.length} request(s); thinking levels ${requests.map(thinkingLevelOf).join(', ')}`)
  check('a Gemini SAFETY finish on the first request is rung 2: the halved retry preserves thinking and effort and the fold lands with the model\'s prose', once.landed && requests.length === 3 && keepsGenerationSettings(requests) && (once.summaryText ?? '').includes('Where Work Stands') && !(once.summaryText ?? '').includes(PROSE_SKIPPED_KEY), once.error ?? `${requests.length} · ${(once.summaryText ?? '').slice(0, 160)}`)
  before = fixture.captured.length
  fixture.script(() => ({ refusal: true }))
  const always = await fold(GEMINI, geminiRows, 'auto')
  requests = fixture.captured.slice(before)
  record(`Gemini SAFETY always: ${always.landed ? 'LANDED' : `FAILED (${always.error})`} after ${requests.length} request(s)`)
  const safetyLine = `${PROSE_SKIPPED_KEY}: the provider ended the response before a summary (finish reason SAFETY).`
  check('a provider that answers SAFETY to every request lands the fold on rung 3, the card and the receipt naming the finish reason', always.landed && requests.length <= 4 && (always.summaryText ?? '').includes(safetyLine) && (always.notes ?? []).some(note => note.startsWith(safetyLine)), always.error ?? `${requests.length} · ${(always.summaryText ?? '').slice(0, 200)} · ${JSON.stringify(always.notes)}`)
  const CHAT = 'glm-5.2'
  const chatRows = conversation({ rounds: 6, resultChars: 4_000, model: CHAT, lastUsage: { input: 9_000, output: 300 } })
  before = fixture.captured.length
  fixture.script([{ text: '', finishReason: 'content_filter' }, SUMMARY, SUMMARY, SUMMARY])
  const filtered = await fold(CHAT, chatRows, 'auto')
  requests = fixture.captured.slice(before)
  record(`chat dialect content_filter once: ${filtered.landed ? 'LANDED' : `FAILED (${filtered.error})`} after ${requests.length} request(s) on the ${requests.map(r => r.dialect).join(', ')} wire`)
  check('a chat-dialect content_filter finish is rung 2 too: the fold lands with the model\'s prose, the provider\'s note never installed as the summary', filtered.landed && requests.length === 3 && (filtered.summaryText ?? '').includes('Where Work Stands') && !(filtered.summaryText ?? '').includes('the provider ended this response') && !(filtered.summaryText ?? '').includes(PROSE_SKIPPED_KEY), filtered.error ?? `${requests.length} · ${(filtered.summaryText ?? '').slice(0, 200)}`)
  const note = assistantRow(CHAT, 'msg_note', [{ type: 'text', text: '[zai] the provider ended this response under its content filter — the turn is incomplete by provider policy, not finished.' }], { input: 10, output: 5 }, 'end_turn')
  check('the classifier names a provider-termination note as a fault, not a summary', (faultOf(note) ?? '').startsWith('the provider ended the response before a summary: "[zai] the provider ended this response under its content filter'), faultOf(note) ?? 'null')
  const faultRow = { ...assistantRow(GEMINI, 'msg_fault', [{ type: 'text', text: 'API Error: Gemini stream fault (finish:SAFETY) — Gemini ended the response: SAFETY' }], { input: 10, output: 5 }, 'end_turn'), isApiErrorMessage: true, errorDetails: 'finish:SAFETY' } as unknown as AssistantMessage
  check('…and a provider-termination fault row (errorDetails finish:SAFETY) as a fault naming the finish reason', faultOf(faultRow) === 'the provider ended the response before a summary (finish reason SAFETY)', faultOf(faultRow) ?? 'null')
  const otherFault = { ...assistantRow(GEMINI, 'msg_other', [{ type: 'text', text: 'API Error: 500 upstream' }], { input: 10, output: 5 }, 'end_turn'), isApiErrorMessage: true, errorDetails: 'http:500' } as unknown as AssistantMessage
  check('every other error row keeps its typed road (no fault classification)', faultOf(otherFault) === null, faultOf(otherFault) ?? 'null')
}

section('R9 the text road is bounded by the same ladder: one round larger than a 32,768 window on a model that answers nothing makes a handful of requests, then rung 3 — and the epoch ledger records the skipped prose as the cause')
{
  const { getContextEpoch } = await import('../../src/engine/run/contextEpochs.ts')
  const { ownerFromToolUseContext } = await import('../../src/engine/run-owner/resolveOwner.ts')
  const model = `local/${LOCAL_MODEL}`
  const messages: Message[] = [createUserMessage({ content: filler(100_000, 'an attached document'), isMeta: true }), assistantRow(model, 'msg_0', [{ type: 'text', text: 'Noted; the document is read.' }], { input: 30_000, output: 50 }, 'end_turn')]
  record(`the gauge reads ${tokenCountWithEstimation(messages, model).toLocaleString('en-US')} on window ${getContextWindowForModel(model).toLocaleString('en-US')} (blocking ${getBlockingLimit(model).toLocaleString('en-US')}) — the first round alone is larger than the window, so the summariser reads it as text in chunks`)
  localHits.length = 0
  localAnswer = () => ''
  const context = makeContext(model, messages)
  const cache = { systemPrompt: ['fixture system prompt'], userContext: {}, systemContext: {}, toolUseContext: context, forkContextMessages: messages } as never
  let landed = false
  let error = ''
  let summaryText = ''
  let notes: string[] = []
  try {
    const result = await foldConversation(messages, context as never, cache, true, undefined, true, { isRefold: false, turnsSincePreviousFold: -1, autoFoldThreshold: getAutoFoldThreshold(model) }, undefined, model)
    landed = true
    const summary = result.summaryMessages[0]
    summaryText = summary !== undefined && typeof summary.message.content === 'string' ? summary.message.content : ''
    notes = result.notes ?? []
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }
  record(`${landed ? 'LANDED' : `FAILED (${error})`} after ${localHits.length} request(s) of ${localHits.map(hit => hit.chars.toLocaleString('en-US')).join(', ')} chars`)
  check('the fold landed on rung 3 with the one-line cause', landed && summaryText.includes(`${PROSE_SKIPPED_KEY}: the answer had no text`), error || summaryText.slice(0, 200))
  check('the text road made at most 1 + 2 + 1 requests — the chunk halving stops where the ladder\'s retries stop (red on 41304f7c53: the halving walked 40k → 2k chars, six requests and more, before the final request)', localHits.length <= 4, String(localHits.length))
  const epoch = getContextEpoch(ownerFromToolUseContext(context as never))
  check('the epoch ledger records the skipped prose as the degraded capsule\'s reason, the receipt\'s own sentence (red on 41304f7c53: "semantic summary under 200 chars")', epoch.capsule.state === 'degraded' && notes.length === 1 && epoch.capsule.reason === notes[0] && epoch.degraded.at(-1) === `epoch ${epoch.epoch}: ${notes[0]}`, JSON.stringify({ capsule: epoch.capsule, notes, last: epoch.degraded.at(-1) }))
}

section('R10 an answer that is not a summary is a fault, never stored as one: the four answers the 2B gave on a 32,768 window (two on the Air, one on 1.1.4, one on Windows)')
{
  const row = (text: string): AssistantMessage => assistantRow(GEMINI, 'msg_n', [{ type: 'text', text }], { input: 10, output: 5 }, 'end_turn')
  for (const answer of NOT_SUMMARIES) {
    const fault = faultOf(row(answer))
    check(`${JSON.stringify(answer)} is named as carrying none of the summary's sections, quoted to 120 characters`, fault === `the answer carried none of the summary's sections: ${JSON.stringify(answer.slice(0, 120))}`, `${fault ?? 'null'}; ${NOT_A_SUMMARY_FIX}`)
  }
  const messages = conversation({ rounds: 6, resultChars: 4_000, model: GEMINI, lastUsage: { input: 9_000, output: 300 } })
  let before = fixture.captured.length
  fixture.script(() => ({ text: NOT_SUMMARIES[0]! }))
  const stuck = await fold(GEMINI, messages, 'auto')
  let requests = fixture.captured.slice(before)
  const line = `${PROSE_SKIPPED_KEY}: the answer carried none of the summary's sections: ${JSON.stringify(NOT_SUMMARIES[0])}.`
  record(`${stuck.landed ? 'LANDED' : `FAILED (${stuck.error})`} after ${requests.length} request(s)`)
  check('a model that answers with its next step whatever it is sent: the ladder retries twice and no more, then the fold lands with its prose skipped and says why', stuck.landed && requests.length >= 3 && requests.length <= 4 && (stuck.summaryText ?? '').includes(line) && (stuck.notes ?? []).some(note => note.startsWith(line)), `${requests.length} request(s) · ${(stuck.summaryText ?? stuck.error ?? '').slice(0, 300)}; ${NOT_A_SUMMARY_FIX}; the retries are summarizeWithPtlRetry and the line is proseSkippedLine in src/engine/compaction/fold/ladder.ts`)
  before = fixture.captured.length
  fixture.script([{ text: NOT_SUMMARIES[2]! }, SUMMARY, SUMMARY, SUMMARY])
  const once = await fold(GEMINI, messages, 'auto')
  requests = fixture.captured.slice(before)
  check('one such answer and then a summary: the retry answers and the fold carries the model\'s prose, nothing skipped', once.landed && requests.length === 3 && (once.summaryText ?? '').includes('Where Work Stands') && !(once.summaryText ?? '').includes(PROSE_SKIPPED_KEY) && !(once.summaryText ?? '').includes(NOT_SUMMARIES[2]!), `${requests.length} request(s) · ${(once.summaryText ?? once.error ?? '').slice(0, 300)}; ${NOT_A_SUMMARY_FIX}`)
  const nine = ['Operator Intent', 'Technical Ground', 'Files and Code Touched', 'Corrections in Force', 'Problems Worked', 'Open Work', 'Where Work Stands', 'Next Move', 'Agents in flight']
  const shapes: Array<[string, string]> = [
    ['the nine numbered sections', nine.map((title, at) => `${at + 1}. ${title}:\n   - none`).join('\n')],
    ['each heading on a line of its own with its content under it', nine.map(title => `${title}\nnone`).join('\n\n')],
    ['one heading with its content on the same line', 'Open Work: read f09.txt to f12.txt.'],
    ['one heading in bold with two words under it', '**Where Work Stands**\nf08 read'],
    ['a prefix summary\'s own section', 'Delivered This Stretch: f01 to f06 read.'],
    ['plain prose with as many words as the nine headings', PLAIN_SUMMARY],
  ]
  for (const [shape, text] of shapes) check(`no fault: ${shape}`, faultOf(row(text)) === null && faultOf(row(`<summary>\n${text}\n</summary>`)) === null, `${faultOf(row(text)) ?? 'null'}; ${NOT_A_SUMMARY_FIX}`)
  const { summarySkeleton } = await import('../../src/engine/compaction/summariserPrompt.ts')
  const headings = wordsOf(summarySkeleton())
  const plain = (words: number): string => Array.from({ length: words }, () => 'ledger').join(' ')
  record(`the nine headings hold ${headings} words; the longest of the four answers holds ${Math.max(...NOT_SUMMARIES.map(wordsOf))}`)
  check('the line between the two is the headings\' own word count: one word fewer with no title is a fault, as many is none', headings > Math.max(...NOT_SUMMARIES.map(wordsOf)) && faultOf(row(plain(headings - 1))) !== null && faultOf(row(plain(headings))) === null, `${headings} words in the headings; ${faultOf(row(plain(headings))) ?? 'null'}; ${NOT_A_SUMMARY_FIX}`)
  const limits = (await import('../../src/engine/compaction/fold/foldLimits.ts')) as { UNSECTIONED_ANSWER_LABEL?: string; UNSECTIONED_ANSWER_CAP_CHARS?: number }
  const LABEL = limits.UNSECTIONED_ANSWER_LABEL ?? '(no label: UNSECTIONED_ANSWER_LABEL is not exported)'
  const CAP = limits.UNSECTIONED_ANSWER_CAP_CHARS ?? 0
  const WHOLE_FIX = "where a fold lands with its prose skipped, the first answer that carried none of the summary's sections must ride whole in the summary text: the ladder keeps it (FoldLadder in src/engine/compaction/fold/ladder.ts) and proseSkippedLine writes it under UNSECTIONED_ANSWER_LABEL unless the line's own quote already holds it whole; past UNSECTIONED_ANSWER_CAP_CHARS (src/engine/compaction/fold/foldLimits.ts) it keeps the head and the tail and saves the whole, through boundSeamContext (src/integrations/event-hooks/contextBound.ts); the receipt's note keeps its 120-character quote"
  const FIVE_NOTES = ['f01.txt read. Last line: 212648', 'f02.txt read. Last line: 220567', 'f03.txt read. Last line: 228486', 'f04.txt read. Last line: 236405', 'f05.txt read. Last line: 244324'].join('\n')
  const answering = async (answer: (request: number) => string): Promise<{ run: Drive; requests: number }> => {
    const from = fixture.captured.length
    let request = 0
    fixture.script(() => ({ text: answer(request++) }))
    const run = await fold(GEMINI, messages, 'auto')
    return { run, requests: fixture.captured.length - from }
  }
  const textOf = (drive: { run: Drive }): string => drive.run.summaryText ?? drive.run.error ?? ''
  check(`the Air's five lines of notes (${wordsOf(FIVE_NOTES)} words, no title) are a fault by the rule, quoted to 120 characters`, wordsOf(FIVE_NOTES) < headings && faultOf(row(FIVE_NOTES)) === `the answer carried none of the summary's sections: ${JSON.stringify(FIVE_NOTES.slice(0, 120))}`, `${faultOf(row(FIVE_NOTES)) ?? 'null'}; ${NOT_A_SUMMARY_FIX}`)
  const notes = await answering(() => FIVE_NOTES)
  const cutLine = `${PROSE_SKIPPED_KEY}: the answer carried none of the summary's sections: ${JSON.stringify(FIVE_NOTES.slice(0, 120))}.`
  check('a model that gives those notes every time: the fold lands with its prose skipped, and its summary text holds all five lines under a label that says what they are', notes.run.landed && notes.requests >= 3 && textOf(notes).includes(cutLine) && textOf(notes).includes(`${LABEL}\n${FIVE_NOTES}`), `${notes.requests} request(s) · ${textOf(notes).slice(0, 500)}; ${WHOLE_FIX}`)
  check('…and the receipt\'s note is as it was: the cause with its 120-character quote, not the whole answer', (notes.run.notes ?? []).length === 1 && (notes.run.notes ?? [])[0] === cutLine && !(notes.run.notes ?? []).join('').includes('f05.txt'), `${JSON.stringify(notes.run.notes)}; ${WHOLE_FIX}`)
  const firstThenStep = await answering(request => (request === 0 ? FIVE_NOTES : NOT_SUMMARIES[0]!))
  check('the notes on the whole input, then a next step on the retries: the line names the last answer and the summary text carries the first, whole', firstThenStep.run.landed && textOf(firstThenStep).includes(`${PROSE_SKIPPED_KEY}: the answer carried none of the summary's sections: ${JSON.stringify(NOT_SUMMARIES[0])}.`) && textOf(firstThenStep).includes(`${LABEL}\n${FIVE_NOTES}`), `${firstThenStep.requests} request(s) · ${textOf(firstThenStep).slice(0, 500)}; ${WHOLE_FIX}`)
  const firstThenNothing = await answering(request => (request === 0 ? FIVE_NOTES : ''))
  check('the notes, then answers with no text: the line names the empty answer and the notes still ride whole', firstThenNothing.run.landed && textOf(firstThenNothing).includes(`${PROSE_SKIPPED_KEY}: the answer had no text`) && textOf(firstThenNothing).includes(`${LABEL}\n${FIVE_NOTES}`), `${firstThenNothing.requests} request(s) · ${textOf(firstThenNothing).slice(0, 500)}; ${WHOLE_FIX}`)
  check('a short answer the line already quotes whole is not written a second time', (stuck.summaryText ?? '').includes(line) && !(stuck.summaryText ?? '').includes(LABEL), `${(stuck.summaryText ?? '').slice(0, 400)}; ${WHOLE_FIX}`)
  const RUN = 'a'.repeat(CAP) + 'z'.repeat(3_000)
  const blob = await answering(() => RUN)
  const headChars = Math.floor(CAP * 0.7)
  const cut = new RegExp(`${LABEL.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')}\\na{${headChars}}\\n\\[\\.\\.\\. 3,000 characters omitted — the complete output \\(${RUN.length.toLocaleString('en-US')} characters\\) is saved at (.+) — read it in chunks if it matters \\.\\.\\.\\]\\nz{${CAP - headChars}}(?!z)`).exec(textOf(blob))
  check(`one enormous word keeps ${CAP.toLocaleString('en-US')} characters, its head and its tail, with the cut marked and the whole saved where the text says`, CAP > 0 && blob.run.landed && cut !== null && readFileSync(cut[1]!, 'utf8') === RUN, `${textOf(blob).length} characters · ${textOf(blob).slice(0, 300)}; ${WHOLE_FIX}`)
}

section('R11 a fold the operator typed instructions for keeps its answer whatever its shape; an automatic fold and a hook\'s instructions do not')
{
  const ONE_LINE = 'f01 to f06 read; six files left.'
  const ASKED = 'Answer in one line.'
  const SHAPE_FIX = "where the operator typed instructions for the fold (customInstructions of compactConversation in src/engine/compaction/foldConversation.ts, the feedback of a partial fold), the fold's ladder carries it (FoldLadder in src/engine/compaction/fold/ladder.ts) and summaryAnswerFault (src/engine/compaction/fold/summaryCheck.ts) leaves the no-section case out; a hook's instructions do not set it, and every other fault still judges"
  const skipped = `${PROSE_SKIPPED_KEY}: the answer carried none of the summary's sections: ${JSON.stringify(ONE_LINE)}.`
  const messages = conversation({ rounds: 6, resultChars: 4_000, model: GEMINI, lastUsage: { input: 9_000, output: 300 } })
  const drive = async (road: 'auto' | 'manual', typed: string | undefined, text: string): Promise<{ run: Drive; requests: number; asked: boolean }> => {
    const before = fixture.captured.length
    fixture.script(() => ({ text }))
    const run = await fold(GEMINI, messages, road, typed)
    const sent = fixture.captured.slice(before)
    return { run, requests: sent.length, asked: sent.some(request => JSON.stringify(request.body).includes(ASKED)) }
  }
  const typed = await drive('manual', ASKED, ONE_LINE)
  check('/compact with typed instructions and a one-line answer: one request carrying the instructions, and that line is the summary', typed.run.landed && typed.requests === 1 && typed.asked && (typed.run.summaryText ?? '').includes(ONE_LINE) && !(typed.run.summaryText ?? '').includes(PROSE_SKIPPED_KEY) && (typed.run.notes ?? []).length === 0, `${typed.requests} request(s) · ${(typed.run.summaryText ?? typed.run.error ?? '').slice(0, 300)}; ${SHAPE_FIX}`)
  const bare = await drive('manual', undefined, ONE_LINE)
  check('/compact with nothing typed: the same answer is retried and the fold lands with its prose skipped', bare.run.landed && bare.requests >= 3 && (bare.run.summaryText ?? '').includes(skipped), `${bare.requests} request(s) · ${(bare.run.summaryText ?? bare.run.error ?? '').slice(0, 300)}; ${SHAPE_FIX}`)
  const auto = await drive('auto', undefined, ONE_LINE)
  check('an automatic fold: the same answer is the fault it was', auto.run.landed && auto.requests >= 3 && (auto.run.summaryText ?? '').includes(skipped), `${auto.requests} request(s) · ${(auto.run.summaryText ?? auto.run.error ?? '').slice(0, 300)}; ${SHAPE_FIX}`)
  hookInstructions = ASKED
  const hooked = await drive('auto', undefined, ONE_LINE)
  hookInstructions = null
  check('an automatic fold whose compaction.before hook gives the same instructions to the summariser: still the fault', hooked.run.landed && hooked.asked && !auto.asked && hooked.requests >= 3 && (hooked.run.summaryText ?? '').includes(skipped), `${hooked.requests} request(s) · ${(hooked.run.summaryText ?? hooked.run.error ?? '').slice(0, 300)}; ${SHAPE_FIX}`)
  const empty = await drive('manual', ASKED, '')
  check('typed instructions lift only that case: an answer with no text is still retried and skipped', empty.run.landed && empty.requests >= 3 && (empty.run.summaryText ?? '').includes(`${PROSE_SKIPPED_KEY}: the answer had no text`), `${empty.requests} request(s) · ${(empty.run.summaryText ?? empty.run.error ?? '').slice(0, 300)}; ${SHAPE_FIX}`)
  const refused = await drive('manual', ASKED, 'I cannot summarize this conversation.')
  check('…and a refusal in prose is still named as one', refused.run.landed && (refused.run.summaryText ?? '').includes(`${PROSE_SKIPPED_KEY}: the answer refused in prose`), `${refused.requests} request(s) · ${(refused.run.summaryText ?? refused.run.error ?? '').slice(0, 300)}; ${SHAPE_FIX}`)
}

section('R12 a summariser that never stops writing on a local llama.cpp server: every request of the fold carries the fold\'s own summary reserve as its output cap')
{
  const CAP_FIX = "on a local model the summariser's request must carry the fold's own summary reserve as its output cap: summarizeDirect in src/engine/compaction/fold/summarise.ts passes getSummaryReserveTokens(model) (src/engine/compaction-window/autoFoldWindow.ts, the figure effectiveSizeOf takes off the window) as maxOutputTokensOverride where declaredRouteOf(model) is 'local'; a hosted road's request stays as its session sends it"
  const neverStops = async (id: string, window: number): Promise<{ root: string; caps: unknown[]; close: () => void }> => {
    const caps: unknown[] = []
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = ''
      req.on('data', chunk => {
        raw += String(chunk)
      })
      req.on('end', () => {
        const path = (req.url ?? '').split('?')[0]
        if (req.method === 'GET' && path === '/health') return json(res, 200, { status: 'ok' })
        if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) return json(res, 200, { object: 'list', data: [{ id, object: 'model', owned_by: 'llamacpp', meta: { n_ctx: window, n_ctx_train: 262_144, n_params: 1_881_825_088, size: 1_269_873_920 } }] })
        if (req.method === 'GET' && path === '/props') return json(res, 200, { default_generation_settings: { n_ctx: window }, total_slots: 1, modalities: { vision: false }, chat_template_caps: { supports_tools: true, supports_tool_calls: true } })
        if (req.method === 'GET' && path === '/slots') return json(res, 200, [{ id: 0, n_ctx: window, is_processing: false }])
        if (req.method !== 'POST' || path !== '/v1/chat/completions') return json(res, 404, { error: { message: 'File Not Found', type: 'not_found_error', code: 404 } })
        const cap = (JSON.parse(raw) as { max_tokens?: unknown }).max_tokens
        caps.push(cap ?? null)
        const promptTokens = Math.round(raw.length / 4)
        const written = typeof cap === 'number' ? cap : window - promptTokens
        const base = { id: `chatcmpl-never-stops-${caps.length}`, object: 'chat.completion.chunk', created: 1, model: id }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: `<summary> 1. Operator Intent: the operator asked to read every source. ${'And on it runs. '.repeat(400)}` }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: promptTokens, completion_tokens: written, total_tokens: promptTokens + written } })}\n\n`)
        res.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    return { root: `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`, caps, close: () => void server.close() }
  }
  const stands = [
    { id: 'never-stops-32k', window: 32_768, reserve: 8_192, server: await neverStops('never-stops-32k', 32_768) },
    { id: 'never-stops-131k', window: 131_072, reserve: 20_000, server: await neverStops('never-stops-131k', 131_072) },
  ]
  process.env.MERCURY_LOCAL_PROBE_TARGETS = [`ollama=${ollama.root}`, ...stands.map(stand => `llamacpp=${stand.server.root}`)].join(',')
  await refreshLocalDiscovery({ force: true })
  for (const { id, window, reserve, server } of stands) {
    const model = `local/${id}`
    const messages = conversation({ rounds: 14, resultChars: 4_000, model, lastUsage: { input: 16_000, output: 300 } })
    const run = await fold(model, messages, 'auto')
    record(`window ${window.toLocaleString('en-US')}: ${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${server.caps.length} request(s), output caps ${JSON.stringify(server.caps)}; ${run.ms} ms`)
    check(`a served window of ${window.toLocaleString('en-US')}: the fold's arithmetic holds ${reserve.toLocaleString('en-US')} tokens back for the summary, and every request of the fold carries exactly that as its output cap`, localRecordFor(model)?.server === 'llamacpp' && getContextWindowForModel(model) === window && window - getEffectiveContextWindowSize(model) === reserve && server.caps.length >= 1 && server.caps.every(cap => cap === reserve), `${JSON.stringify(server.caps)} on a window of ${getContextWindowForModel(model)} with ${window - getEffectiveContextWindowSize(model)} held back; ${CAP_FIX}`)
    check('…and an answer cut at the cap is the fault it already was: two retries on half the input, then the fold lands on its own records and names the cause', run.landed && server.caps.length === 3 && (run.summaryText ?? '').includes(`${PROSE_SKIPPED_KEY}: the answer hit its output limit before a summary`), `${server.caps.length} request(s) · ${(run.summaryText ?? run.error ?? '').slice(0, 300)}; an answer that stops at its output limit is a fault in summaryAnswerFault (src/engine/compaction/fold/summaryCheck.ts) and summarizeWithPtlRetry (src/engine/compaction/fold/ladder.ts) retries it NO_SUMMARY_RETRY_LIMIT times`)
    server.close()
  }
}

section('R13 an answer that calls a tool and carries none of the summary\'s sections is not a summary, at any length (Windows\' fold 3 on a 32,768 window)')
{
  const CALL_FIX = "an answer that holds a tool call and names none of the summary's sections must be a fault whatever its length: summaryAnswerFault in src/engine/compaction/fold/summaryCheck.ts reads the tool_use blocks before the word count and says so in the cause (it opens with the no-section words, so the ladder still carries the answer whole); an answer that holds the sections keeps its summary, call or no call, and typed instructions lift this case as they lift the no-section one"
  const NEXT_STEP = 'f10.txt read. Last line: `0110 keel pier storm shoal net harbour anchor deck chart dawn beacon quay wind sail cargo gull reef oar barrel ledger mast lantern calm buoy catch tide rope crew compass dusk` · Continuing with f11.txt:'
  const call = { type: 'tool_use', id: 'toolu_next_step', name: 'Read', input: { file_path: '/fixture/f11.txt' } }
  const calling = (text: string): AssistantMessage => assistantRow(GEMINI, 'msg_c', [{ type: 'text', text }, call], { input: 10, output: 5 }, 'tool_use')
  const said = (text: string): AssistantMessage => assistantRow(GEMINI, 'msg_s', [{ type: 'text', text }], { input: 10, output: 5 }, 'end_turn')
  const cause = `the answer carried none of the summary's sections and called a tool (1 tool call): ${JSON.stringify(NEXT_STEP.slice(0, 120))}`
  check('the next step with a tool call is a fault that names the call, though its text runs past the headings\' word count', faultOf(calling(NEXT_STEP)) === cause && faultOf(said(NEXT_STEP)) === null, `${faultOf(calling(NEXT_STEP)) ?? 'null'} · the same words with no call: ${faultOf(said(NEXT_STEP)) ?? 'null'}; ${CALL_FIX}`)
  check('an answer that holds the sections keeps its summary though it also calls a tool', faultOf(calling('Where Work Stands: f01 to f10 read.\nOpen Work: read f11.txt and f12.txt, then write SUMMARY.md.')) === null, CALL_FIX)
  check('where the operator typed instructions the same answer stands, as an answer of any shape does there', summaryAnswerFault(calling(NEXT_STEP), true) === null, `${summaryAnswerFault(calling(NEXT_STEP), true) ?? 'null'}; ${CALL_FIX}`)
  const messages = conversation({ rounds: 6, resultChars: 4_000, model: GEMINI, lastUsage: { input: 9_000, output: 300 } })
  const before = fixture.captured.length
  fixture.script(() => ({ text: NEXT_STEP, calls: [{ id: 'call_next_step', name: 'Read', args: '{"file_path":"/fixture/f11.txt"}' }] }))
  const run = await fold(GEMINI, messages, 'auto')
  const requests = fixture.captured.length - before
  record(`${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${requests} request(s); the summary text opens ${JSON.stringify((run.summaryText ?? '').slice(0, 200))}`)
  check('a model that answers the fold with that step and a call every time: the fold lands with no summary taken, names the call as the cause, and carries the step whole under its label', run.landed && requests >= 3 && (run.summaryText ?? '').includes(`${PROSE_SKIPPED_KEY}: ${cause}.`) && (run.summaryText ?? '').includes(`whole (the model's own words, not a summary):\n${NEXT_STEP}`) && (run.notes ?? []).some(note => note.startsWith(`${PROSE_SKIPPED_KEY}: ${cause}.`)), `${requests} request(s) · notes ${JSON.stringify(run.notes ?? null)} · ${(run.summaryText ?? run.error ?? '').slice(0, 400)}; ${CALL_FIX}`)
}

section('R14 an answer that holds tool calls is asked once more on the same input, with the answer and a refusal for each call after it, before any halving')
{
  const RUNG_FIX = "where the summariser's answer holds tool calls and is no summary, the ladder must ask once more on the same input before it halves anything: the request in summarizeWithPtlRetry and summarizeTextInParts (src/engine/compaction/fold/ladder.ts) is followed by one more whose messages are the first's, then the answer as it came, a tool result refusing each call (FOLD_CALL_REFUSAL in src/engine/compaction/fold/foldLimits.ts) and the prompt's closing line (NO_TOOLS_TRAILER in src/engine/compaction/summariserPrompt.ts); it is not one of the no-summary retries, and its answer is judged like any other"
  const { FOLD_CALL_REFUSAL } = (await import('../../src/engine/compaction/fold/foldLimits.ts')) as { FOLD_CALL_REFUSAL?: string }
  const { NO_TOOLS_TRAILER } = (await import('../../src/engine/compaction/summariserPrompt.ts')) as { NO_TOOLS_TRAILER?: string }
  const REFUSAL = FOLD_CALL_REFUSAL ?? 'no refusal words are exported'
  const TRAILER = NO_TOOLS_TRAILER ?? 'no closing line is exported'
  const TAKEN = 'Where Work Stands: f01 to f06 read, six files left.\nOpen Work: read f07.txt to f12.txt, then write SUMMARY.md.'
  const CALL = { id: 'call_refused_1', name: 'Read', args: '{"file_path":"/fixture/f07.txt"}' }
  type Row = Record<string, any>
  const rowsOf = (request: Captured): Row[] => ((request.dialect === 'responses' ? request.body.input : request.dialect === 'gemini' ? request.body.contents : request.body.messages) ?? []) as Row[]
  const refused = (request: Captured): boolean => JSON.stringify(request.body).includes(JSON.stringify(REFUSAL).slice(1, -1))
  const wellFormed = (dialect: string, tail: Row[]): boolean => {
    const text = JSON.stringify(tail)
    if (!(text.indexOf(JSON.stringify(REFUSAL).slice(1, -1)) >= 0 && text.indexOf(JSON.stringify(REFUSAL).slice(1, -1)) < text.lastIndexOf(JSON.stringify(TRAILER).slice(1, -1)))) return false
    if (dialect === 'chat') {
      const asked = tail.findIndex(row => row.role === 'assistant' && Array.isArray(row.tool_calls) && row.tool_calls.some((call: Row) => call.function?.name === CALL.name))
      const id = asked < 0 ? undefined : tail[asked]!.tool_calls[0].id
      return asked >= 0 && tail[asked + 1]?.role === 'tool' && tail[asked + 1]?.tool_call_id === id && String(tail[asked + 1]?.content).includes(REFUSAL) && tail.at(-1)?.role === 'user' && JSON.stringify(tail.at(-1)).includes(TRAILER)
    }
    if (dialect === 'responses') {
      const asked = tail.findIndex(row => row.type === 'function_call' && row.name === CALL.name)
      const answered = tail.findIndex(row => row.type === 'function_call_output' && row.call_id === tail[asked]?.call_id)
      return asked >= 0 && answered > asked && JSON.stringify(tail[answered]).includes(JSON.stringify(REFUSAL).slice(1, -1)) && JSON.stringify(tail.at(-1)).includes(TRAILER)
    }
    const asked = tail.findIndex(row => row.role === 'model' && (row.parts ?? []).some((part: Row) => part.functionCall?.name === CALL.name))
    const answered = tail.findIndex(row => row.role === 'user' && (row.parts ?? []).some((part: Row) => part.functionResponse?.name === CALL.name && JSON.stringify(part.functionResponse).includes(JSON.stringify(REFUSAL).slice(1, -1))))
    return asked >= 0 && answered > asked && JSON.stringify(tail.slice(answered)).includes(TRAILER)
  }
  const drive = async (model: string, script: Turn[] | ((request: Captured) => Turn), road: 'auto' | 'manual' = 'auto', typed?: string): Promise<{ run: Drive; sent: Captured[] }> => {
    const messages = conversation({ rounds: 6, resultChars: 4_000, model, lastUsage: { input: 9_000, output: 300 } })
    const before = fixture.captured.length
    fixture.script(script)
    const run = await fold(model, messages, road, typed)
    return { run, sent: fixture.captured.slice(before) }
  }
  for (const [dialect, model] of [['chat', 'glm-5.2'], ['responses', 'gpt-5.6-sol'], ['gemini', GEMINI]] as const) {
    const { run, sent } = await drive(model, [{ calls: [CALL] }, { text: TAKEN }, { text: TAKEN }, { text: TAKEN }])
    const [first, second] = [sent[0], sent[1]]
    const head = first === undefined ? [] : rowsOf(first)
    const next = second === undefined ? [] : rowsOf(second)
    record(`${dialect} (${model}): ${run.landed ? 'LANDED' : `FAILED (${run.error})`} after ${sent.length} request(s); rows ${head.length} then ${next.length}`)
    check(`${dialect}: a call, then a summary once the call is refused: the fold is taken on two requests, on the whole input`, run.landed && sent.length === 2 && sent.every(request => request.dialect === dialect) && (run.summaryText ?? '').includes('six files left') && !(run.summaryText ?? '').includes(PROSE_SKIPPED_KEY), `${sent.length} request(s) on ${sent.map(request => request.dialect).join(',')} · ${(run.summaryText ?? run.error ?? '').slice(0, 200)}; ${RUNG_FIX}`)
    check(`${dialect}: the second request's messages begin with the first's, byte for byte`, head.length > 0 && next.length > head.length && JSON.stringify(next.slice(0, head.length)) === JSON.stringify(head), `${head.length} rows then ${next.length}; ${RUNG_FIX}`)
    check(`${dialect}: after them come the call as it was made, its refusal as that wire's own tool result, and the prompt's closing line as the user's words`, wellFormed(dialect, next.slice(head.length)), `${JSON.stringify(next.slice(head.length)).slice(0, 600)}; ${RUNG_FIX}`)
  }
  const again = await drive(GEMINI, () => ({ calls: [CALL] }))
  const pairs = again.sent.map(refused)
  record(`a model that calls every time: ${again.run.landed ? 'LANDED' : `FAILED (${again.run.error})`} after ${again.sent.length} request(s), the refusal carried on ${JSON.stringify(pairs)}`)
  check('a model that calls again after every refusal: each of the ladder\'s three requests is asked once more and no more (six requests, the bound being twice the ladder\'s own), then the fold lands with no summary taken', again.run.landed && again.sent.length === 6 && JSON.stringify(pairs) === JSON.stringify([false, true, false, true, false, true]) && (again.run.summaryText ?? '').includes(`${PROSE_SKIPPED_KEY}: the answer had no text`), `${again.sent.length} request(s) ${JSON.stringify(pairs)} · ${(again.run.summaryText ?? again.run.error ?? '').slice(0, 200)}; ${RUNG_FIX}`)
  const both = await drive(GEMINI, [{ text: TAKEN, calls: [CALL] }, { text: 'never asked' }])
  check('an answer that holds the sections and also a call is taken as it is, on one request', both.run.landed && both.sent.length === 1 && (both.run.summaryText ?? '').includes('six files left'), `${both.sent.length} request(s) · ${(both.run.summaryText ?? both.run.error ?? '').slice(0, 200)}; ${RUNG_FIX}`)
  const ONE_LINE = 'f01 to f06 read; six files left.'
  const typed = await drive(GEMINI, [{ text: 'Continuing with f07.txt:', calls: [CALL] }, { text: ONE_LINE }, { text: 'never asked' }], 'manual', 'Answer in one line.')
  check('typed instructions: the call is refused once like any other, and the one line that comes back is kept as the summary', typed.run.landed && typed.sent.length === 2 && refused(typed.sent[1]!) && (typed.run.summaryText ?? '').includes(ONE_LINE) && !(typed.run.summaryText ?? '').includes('Continuing with f07.txt') && !(typed.run.summaryText ?? '').includes(PROSE_SKIPPED_KEY), `${typed.sent.length} request(s) · ${(typed.run.summaryText ?? typed.run.error ?? '').slice(0, 200)}; ${RUNG_FIX}`)
  const untyped = await drive(GEMINI, [{ text: 'Continuing with f07.txt:', calls: [CALL] }, { text: ONE_LINE }, { text: TAKEN }, { text: TAKEN }, { text: TAKEN }])
  check('nothing typed: the same one line after the refusal is the fault it always was, and the ladder goes on to half the input', untyped.run.landed && untyped.sent.length === 4 && refused(untyped.sent[1]!) && !refused(untyped.sent[2]!) && (untyped.run.summaryText ?? '').includes('six files left') && !(untyped.run.summaryText ?? '').includes(PROSE_SKIPPED_KEY), `${untyped.sent.length} request(s) · ${(untyped.run.summaryText ?? untyped.run.error ?? '').slice(0, 200)}; ${RUNG_FIX}`)
}

ollama.server.close()
await fixture.close()
console.log(`\n${failures === 0 ? '✅' : '❌'} prove-fold-ladder-rungs — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)

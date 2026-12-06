#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

delete process.env.NODE_ENV
delete process.env.CI
for (const key of Object.keys(process.env)) {
  if (
    /^(ANTHROPIC_(AUTH_TOKEN|BASE_URL|API_KEY)|MERCURY_MODEL|MERCURY_OAUTH_TOKEN|MERCURY_SCRIPTED_STREAM|MERCURY_BARE|MERCURY_MAX_OUTPUT_TOKENS|MERCURY_HOME|MERCURY_EFFORT_LEVEL|MERCURY_THINKING_BUDGET|MERCURY_COMPACT_KEEP_TAIL|MERCURY_AUTOCOMPACT_PCT_OVERRIDE|MERCURY_BLOCKING_LIMIT_OVERRIDE|MERCURY_DISABLE_1M_CONTEXT|MERCURY_COMPACT|MERCURY_AUTO_COMPACT|MERCURY_CTX_COMPACTION|MERCURY_THINKING_BINDING|MERCURY_STREAM_IDLE_TIMEOUT_MS|MERCURY_SILENT_AFTER_HEADERS_MS|MERCURY_TOOL_DEFER_PROBE|DEBUG)$/.test(key) ||
    /^(OPENAI|ZAI|MOONSHOT|DEEPSEEK|GEMINI|GOOGLE|OPENROUTER|HF)_/.test(key) ||
    /^HF_TOKEN$/.test(key) ||
    /^MERCURY_(OPENAI|ZAI|MOONSHOT|DEEPSEEK|GEMINI|OPENROUTER|HUGGINGFACE|COMPAT|LOCAL)_/.test(key)
  ) {
    delete process.env[key]
  }
}
const CONFIG_DIR = mkdtempSync(join(tmpdir(), 'fold-stall-wire-'))
process.env.MERCURY_CONFIG_DIR = CONFIG_DIR
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const DEBUG_LOG = join(CONFIG_DIR, 'debug.txt')
process.argv.push(`--log-file=${DEBUG_LOG}`)

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const j = (v: unknown): string => JSON.stringify(v) ?? ''
const guard = setTimeout(() => {
  console.log('\nTIMEOUT — fold stall wire-budget prover exceeded 420s; a compactConversation run (src/engine/compaction/foldConversation.ts) did not settle, so read the compact: lines in the debug log under the config dir for the lane that stopped')
  process.exit(1)
}, 420_000)
guard.unref?.()

const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
const evt = (name: string, obj: unknown): string => `event: ${name}\n${sse(obj)}`
const SUMMARY_TEXT = 'Where Work Stands: Fixture summary: the lane worked through the modules, the suite ran green, and the changelog entry is the next step.'
const SILENCE_MS = 4_000
const FLAT_STALL_MS = 120_000
const SHORT_FLOOR_MS = 1_000
const PINNED_WIRE_MS = 241_000

type Seen = { n: number; startedAt: number; firstEventAt?: number; summaryAt?: number; closedAt?: number; finished: boolean }
const seen: Seen[] = []
const usage = { input_tokens: 8, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 3 }
function writeSummary(res: ServerResponse, entry: Seen, n: number): void {
  res.write(evt('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
  res.write(evt('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: SUMMARY_TEXT } }))
  res.write(evt('content_block_stop', { type: 'content_block_stop', index: 0 }))
  res.write(evt('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }))
  res.write(evt('message_stop', { type: 'message_stop' }))
  entry.summaryAt = Date.now()
  entry.finished = true
  res.end()
}
const silentServer = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c as Buffer))
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0] ?? ''
    if (req.method !== 'POST' || !path.endsWith('/v1/messages')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const n = seen.length + 1
    const entry: Seen = { n, startedAt: Date.now(), finished: false }
    seen.push(entry)
    let timer: NodeJS.Timeout | null = null
    res.on('close', () => {
      entry.closedAt = Date.now()
      if (timer !== null) clearTimeout(timer)
    })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(evt('message_start', { type: 'message_start', message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage } }))
    entry.firstEventAt = Date.now()
    timer = setTimeout(() => {
      if (!res.destroyed) writeSummary(res, entry, n)
    }, SILENCE_MS)
  })
})
await new Promise<void>(resolve => silentServer.listen(0, '127.0.0.1', resolve))
const silentAddress = silentServer.address()
const SILENT_BASE = `http://127.0.0.1:${typeof silentAddress === 'object' && silentAddress ? silentAddress.port : 0}`

const { startOverflowFixture } = await import('./overflowFixture.ts')
const fixture = await startOverflowFixture()
Object.assign(process.env, fixture.env)

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const compactModule = await import('../../src/engine/compaction/foldConversation.ts')
const { turnDoor: startTurn } = await import('../../src/engine/turnDoor.ts')
const { foldConversation, shouldRideCacheSharingFork, setFoldFloorForTests } = compactModule
const foldStallMsFor: ((model: string, floorMs?: number) => number) | undefined = (compactModule as { foldStallMsFor?: (model: string, floorMs?: number) => number }).foldStallMsFor
const { streamIdleTimeoutMsForRoute, STREAM_IDLE_DEFAULT_MS } = await import('../../src/models/roads/streamIdleBudget.ts')
const { PATIENCE_NORMAL } = await import('../../src/models/roads/patience.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { FileStateCache, READ_FILE_STATE_CACHE_SIZE } = await import('../../src/platform/files/fileStateCache.ts')

const HOME_MODEL = 'claude-opus-5-5'
const OPENAI_MODEL = 'gpt-5.6-sol'
let uuidSeq = 0
const nextUuid = (): string => `00000000-0000-4000-a000-${String(++uuidSeq).padStart(12, '0')}`
function assistantRow(model: string, text: string, inputTokens = 100): unknown {
  const id = `msg_${nextUuid().slice(-6)}`
  return {
    type: 'assistant',
    uuid: nextUuid(),
    requestId: `req_${id}`,
    timestamp: new Date().toISOString(),
    message: {
      id,
      type: 'message',
      role: 'assistant',
      model,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  }
}
function makeMessages(model: string): unknown[] {
  return [
    createUserMessage({ content: 'please work through the modules and run the tests' }),
    assistantRow(model, 'Worked through the modules and ran the suite — all green.'),
    createUserMessage({ content: 'now write the changelog entry' }),
  ]
}
type Run = { result?: Record<string, unknown>; error?: Error; ms: number }
async function runFold(model: string, history: unknown[] = makeMessages(model)): Promise<Run> {
  const toolPermissionContext = { ...getEmptyToolPermissionContext(), mode: 'default' as const }
  const appState = { toolPermissionContext, sessionHooks: new Map(), tasks: {}, mcp: { clients: [], tools: [], commands: [], resources: {} }, effortValue: 'high' }
  const readFileState = new FileStateCache(READ_FILE_STATE_CACHE_SIZE, 25 * 1024 * 1024)
  const ctx = {
    abortController: new AbortController(),
    getAppState: () => appState,
    setAppState: () => {},
    messages: [],
    agentType: undefined,
    agentId: undefined,
    startTurn,
    readFileState,
    options: { tools: [], mcpClients: [], engineModel: model, maxThinkingTokens: 0, thinkingConfig: { type: 'disabled' as const }, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [] } },
  }
  const messages = history
  const posture = asSystemPrompt(['You are a fixture-driven session posture.'])
  const cacheSafe = shouldRideCacheSharingFork(model, { type: 'disabled' })
    ? { systemPrompt: posture, userContext: {}, systemContext: {}, toolUseContext: ctx, forkContextMessages: messages }
    : { systemPrompt: posture }
  const startedAt = Date.now()
  let result: Record<string, unknown> | undefined
  let error: Error | undefined
  try {
    result = (await foldConversation(messages as never, ctx as never, cacheSafe as never, true)) as never as Record<string, unknown>
  } catch (err) {
    error = err as Error
  }
  return { result, error, ms: Date.now() - startedAt }
}
const summaryOf = (run: Run): string => j(run.result?.summaryMessages ?? [])
let debugCursor = 0
function debugLinesSince(): string[] {
  const text = existsSync(DEBUG_LOG) ? readFileSync(DEBUG_LOG, 'utf8') : ''
  const fresh = text.slice(debugCursor)
  debugCursor = text.length
  return fresh.split('\n').filter(l => l.includes('compact:'))
}

console.log('============================================================')
console.log(' the fold\'s stall after the first event is the wire\'s own idle budget')
console.log('============================================================')

section('§1 the law, pure — the stall after the first event is the wire\'s idle budget for the model\'s route, never under the flat floor')
check('the law exists (foldStallMsFor)', typeof foldStallMsFor === 'function', 'export foldStallMsFor from src/engine/compaction/foldConversation.ts (defined in src/engine/compaction/fold/foldBound.ts)')
if (typeof foldStallMsFor === 'function') {
  const anthropicIdle = streamIdleTimeoutMsForRoute('anthropic')
  check(`a home-wire model waits the Anthropic idle budget (${anthropicIdle} ms = the patience's 6 minutes)`, foldStallMsFor(HOME_MODEL) === anthropicIdle && anthropicIdle === PATIENCE_NORMAL.streamIdleMs && anthropicIdle === 360_000, `${String(foldStallMsFor(HOME_MODEL))}; foldStallMsFor in src/engine/compaction/fold/foldBound.ts must return streamIdleTimeoutMsForRoute for the model route (src/models/roads/streamIdleBudget.ts)`)
  const openaiIdle = streamIdleTimeoutMsForRoute('openai')
  check(`an OpenAI model waits the quiet idle budget (${openaiIdle} ms = the patience's 15 minutes)`, foldStallMsFor(OPENAI_MODEL) === openaiIdle && openaiIdle === PATIENCE_NORMAL.quietStreamIdleMs, `${String(foldStallMsFor(OPENAI_MODEL))}; foldStallMsFor in src/engine/compaction/fold/foldBound.ts must return the route idle budget for an OpenAI model`)
  check(`a model with no route keeps the flat floor (${FLAT_STALL_MS} ms = the default idle budget)`, foldStallMsFor('no-such-model-anywhere') === FLAT_STALL_MS && STREAM_IDLE_DEFAULT_MS === FLAT_STALL_MS, `${String(foldStallMsFor('no-such-model-anywhere'))}; foldStallMsFor in src/engine/compaction/fold/foldBound.ts must fall back to its flat floor when the model has no route`)
  check('a floor above the wire\'s budget stands', foldStallMsFor(HOME_MODEL, 1_000_000) === 1_000_000, `got ${foldStallMsFor(HOME_MODEL, 1_000_000)}; foldStallMsFor in src/engine/compaction/fold/foldBound.ts must return a floorMs that is above the route budget`)
  process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS = '200000'
  check('the wire\'s pinned idle budget is the fold\'s stall too (200 s pinned → 200,000 ms)', foldStallMsFor(HOME_MODEL) === 200_000, `${String(foldStallMsFor(HOME_MODEL))}; foldStallMsFor in src/engine/compaction/fold/foldBound.ts must follow MERCURY_STREAM_IDLE_TIMEOUT_MS through streamIdleTimeoutMsForRoute`)
  process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS = '30000'
  check('a pinned budget under the floor never lowers the stall below the floor (30 s pinned → 120,000 ms)', foldStallMsFor(HOME_MODEL) === FLAT_STALL_MS, `${String(foldStallMsFor(HOME_MODEL))}; foldStallMsFor in src/engine/compaction/fold/foldBound.ts must take the larger of the route budget and the flat floor`)
  delete process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS
}

section('§2 the armed bound names the wire\'s number — both lanes over the loopback at production bounds')
{
  fixture.script([{ text: SUMMARY_TEXT }])
  debugLinesSince()
  const fork = await runFold(HOME_MODEL)
  const forkLines = debugLinesSince()
  check('the home model rides the fork lane', shouldRideCacheSharingFork(HOME_MODEL, { type: 'disabled' }) === true, 'shouldRideCacheSharingFork in src/engine/compaction/foldConversation.ts must say true for the home model')
  check(`the fold landed over the loopback (${fork.ms} ms)`, fork.result !== undefined && fork.error === undefined && summaryOf(fork).includes(SUMMARY_TEXT), `${(fork.error?.message ?? '').slice(0, 300)}; compactConversation (src/engine/compaction/foldConversation.ts) did not return the fixture summary from the fork lane, so read its compact: lines in the debug log`)
  check('the fork lane\'s bound was armed with the Anthropic idle budget as its stall (stall 360000 ms after the first event)', forkLines.some(l => /fork lane bound armed — first-byte allowance \d+ ms for ≈\d+ tokens, stall 360000 ms after the first event/.test(l)), `${j(forkLines)}; the armed line is logged in src/engine/compaction/fold/foldBound.ts and its stall comes from foldStallMsFor`)
  check('the first-byte allowance is never shorter than the route idle budget', forkLines.some(l => /fork lane bound armed — first-byte allowance 360000 ms for ≈\d+ tokens/.test(l)), `${j(forkLines)}; the first-byte allowance armed in src/engine/compaction/fold/foldBound.ts must not be below the route idle budget`)
  check('the fork lane itself landed the summary — no hand-over to the direct call', !forkLines.some(l => /handing over to the direct call/.test(l)) && !forkLines.some(l => /direct lane bound armed/.test(l)), `${j(forkLines)}; the fork lane in src/engine/compaction/fold/summarise.ts handed over to the direct call, so look for the line before the hand-over to see why it failed or was cut`)

  fixture.script([{ text: SUMMARY_TEXT }])
  debugLinesSince()
  const direct = await runFold(OPENAI_MODEL)
  const directLines = debugLinesSince()
  check('the OpenAI model rides the direct lane', shouldRideCacheSharingFork(OPENAI_MODEL, { type: 'disabled' }) === false, 'shouldRideCacheSharingFork in src/engine/compaction/foldConversation.ts must say false for the OpenAI model')
  check(`the fold landed over the loopback (${direct.ms} ms)`, direct.result !== undefined && direct.error === undefined && summaryOf(direct).includes(SUMMARY_TEXT), `${(direct.error?.message ?? '').slice(0, 300)}; compactConversation (src/engine/compaction/foldConversation.ts) did not return the fixture summary from the direct lane, so read its compact: lines in the debug log`)
  check('the direct lane\'s bound was armed with the quiet idle budget as its stall (stall 900000 ms after the first event)', directLines.some(l => /direct lane bound armed — first-byte allowance \d+ ms for ≈\d+ tokens, stall 900000 ms after the first event/.test(l)), `${j(directLines)}; the armed line is logged in src/engine/compaction/fold/foldBound.ts and its stall comes from foldStallMsFor`)
}

section(`§3 the long lane's death, driven — with the floor at ${SHORT_FLOOR_MS / 1000} s and the wire's idle budget pinned at ${PINNED_WIRE_MS / 1000} s, the summariser sends its first event, then nothing for ${SILENCE_MS / 1000} s (past the floor, well inside the wire's budget), then the summary: the fold LANDS on the fork lane`)
{
  const savedBase = process.env.ANTHROPIC_BASE_URL
  process.env.ANTHROPIC_BASE_URL = SILENT_BASE
  process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS = String(PINNED_WIRE_MS)
  setFoldFloorForTests(SHORT_FLOOR_MS)
  debugLinesSince()
  const run = await runFold(HOME_MODEL)
  const lines = debugLinesSince()
  setFoldFloorForTests(null)
  delete process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS
  process.env.ANTHROPIC_BASE_URL = savedBase
  const first = seen[0]
  check(`the fold landed after ${run.ms} ms with the whole summary`, run.result !== undefined && run.error === undefined && summaryOf(run).includes(SUMMARY_TEXT), `${(run.error?.message ?? '').slice(0, 300)}; the fork lane in src/engine/compaction/fold/summarise.ts gave up before the silent server answered, so check the stall it was armed with in src/engine/compaction/fold/foldBound.ts`)
  check(`one request reached the wire, completed by the server after its ${SILENCE_MS} ms silence (never a hand-over to the direct lane)`, seen.length === 1 && first !== undefined && first.finished, `${j(seen.map(s => ({ n: s.n, finished: s.finished, silentMs: (s.summaryAt ?? 0) - (s.firstEventAt ?? 0) })))}; a second request or an unfinished one means the fork lane in src/engine/compaction/fold/summarise.ts was cut during the silence`)
  check(`the fold outlived the flat stall: ${run.ms} ms ≥ ${SILENCE_MS} ms`, run.ms >= SILENCE_MS, `${String(run.ms)}; the fold returned before the server finished its silence, so it did not wait for the fork lane summary (src/engine/compaction/fold/summarise.ts)`)
  check('no fold bound was hit and no lane was cut', !lines.some(l => /hit its fold bound|lane cut for/.test(l)), `${j(lines)}; the stall armed in src/engine/compaction/fold/foldBound.ts (foldStallMsFor) is shorter than the ${SILENCE_MS} ms silence`)
  check('the fork lane recorded its summary, not a hand-over', lines.some(l => /fork lane bound armed/.test(l)) && !lines.some(l => /handing over to the direct call/.test(l)), `${j(lines)}; the fork lane in src/engine/compaction/fold/summarise.ts handed over to the direct call, so read the line before the hand-over`)
}

section('§4 the first-byte allowance on a cold prefix is never shorter than the transport\'s own first-byte budget (the fold waits at least as long as the session\'s turn would)')
{
  const { firstByteBudgetMs, coldPrefixOf } = await import('../../src/models/roads/streamIdleBudget.ts')
  const allowanceOf = (lines: string[]): { allowance: number; tokens: number; prefix: string } | null => {
    const line = lines.find(l => /fork lane bound armed — first-byte allowance \d+ ms for ≈\d+ tokens/.test(l))
    const m = line === undefined ? null : /first-byte allowance (\d+) ms for ≈(\d+) tokens.*\((cold|warm) prefix\)/.exec(line)
    return m === null ? null : { allowance: Number(m[1]), tokens: Number(m[2]), prefix: m[3]! }
  }
  fixture.script([{ text: SUMMARY_TEXT }])
  debugLinesSince()
  const warmRun = await runFold(HOME_MODEL)
  const warm = allowanceOf(debugLinesSince())
  check(`warm prefix (the last reply is ${HOME_MODEL}'s): the fold landed`, warmRun.result !== undefined && warmRun.error === undefined, `${(warmRun.error?.message ?? '').slice(0, 300)}; compactConversation (src/engine/compaction/foldConversation.ts) failed on the warm history`)
  check('warm prefix: the armed line names it warm and the allowance is the route idle budget (360000 ms)', warm !== null && warm.prefix === 'warm' && warm.allowance === 360_000, `${j(warm)}; the first-byte allowance armed in src/engine/compaction/fold/foldBound.ts must be the route idle budget on a warm prefix and the line must end with (warm prefix)`)
  const longAsk = createUserMessage({ content: 'carry every detail of this long exploration into the summary: ' + 'the parser accepts quoted commas, the CLI verifies the output, '.repeat(400) })
  const coldHistory = [longAsk, assistantRow('claude-opus-4-1', 'Worked through the modules under the previous model.', 150_000), createUserMessage({ content: 'now write the changelog entry' })]
  check('the cold history reads cold to the transport\'s own prefix reader (the last reply came from another model)', coldPrefixOf(coldHistory, HOME_MODEL) === true, 'coldPrefixOf in src/models/roads/streamIdleBudget.ts must read a history whose last reply is from another model as cold')
  fixture.script([{ text: SUMMARY_TEXT }])
  debugLinesSince()
  const coldRun = await runFold(HOME_MODEL, coldHistory)
  const cold = allowanceOf(debugLinesSince())
  check('cold prefix: the fold landed', coldRun.result !== undefined && coldRun.error === undefined, `${(coldRun.error?.message ?? '').slice(0, 300)}; compactConversation (src/engine/compaction/foldConversation.ts) failed on the cold history`)
  const transport = cold === null ? Number.NaN : firstByteBudgetMs({ cold: true, promptTokens: cold.tokens, idleMs: 360_000 })
  check(`cold prefix: the armed line names it cold and the allowance (${cold?.allowance} ms for ≈${cold?.tokens} tokens) is at least the transport's own cold first-byte budget (${transport} ms) — longer than the route idle budget alone`, cold !== null && cold.prefix === 'cold' && cold.allowance >= transport && transport > 360_000, `${j({ cold, transport })}; the allowance armed in src/engine/compaction/fold/foldBound.ts must be at least firstByteBudgetMs (src/models/roads/streamIdleBudget.ts) for a cold prefix, and the line must end with (cold prefix)`)
}

fixture.close()
silentServer.closeAllConnections?.()
await new Promise<void>(resolve => silentServer.close(() => resolve()))
clearTimeout(guard)
console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} — ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)

#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail: unknown = '', changeHint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && (detail || changeHint) ? ` — ${[detail ? (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '', changeHint].filter(Boolean).join(' | ')}` : ''}`)
}
const autoFoldWhere = 'change the automatic fold road in query (src/engine/turnDoor.ts) or compactConversation (src/engine/compaction/foldConversation.ts)'
const thresholdWhere = 'change getAutoCompactThreshold or getBlockingLimit in src/engine/compaction/autoFold.ts, or the autoCompactWindow setting this rig saves, or this rig seed numbers'
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const watchdog = setTimeout(() => {
  console.log('\nTIMEOUT — long-lane shape prover exceeded 300s; a request to the overflow fixture (scripts/compact/overflowFixture.ts) got no scripted turn, or query (src/engine/turnDoor.ts) did not finish')
  process.exit(1)
}, 300_000)
watchdog.unref?.()

delete process.env.NODE_ENV
for (const ambient of [
  'ANTHROPIC_API_KEY', 'MERCURY_MODEL', 'MERCURY_OAUTH_TOKEN', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_BARE',
  'GOOGLE_API_KEY', 'MERCURY_COMPACT', 'MERCURY_AUTO_COMPACT', 'MERCURY_OVERFLOW_RECOVERY', 'MERCURY_BLOCKING_LIMIT_OVERRIDE',
  'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_EFFORT_LEVEL', 'MERCURY_MAX_OUTPUT_TOKENS', 'MERCURY_COMPACT_KEEP_TAIL',
  'MERCURY_DISABLE_1M_CONTEXT', 'MERCURY_STREAM_IDLE_TIMEOUT_MS', 'MERCURY_CTX_COMPACTION', 'MERCURY_TIME_BASED_MC',
]) {
  delete process.env[ambient]
}
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'overflow-long-lane-'))
process.env.MERCURY_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'overflow-long-lane-daemon-'))
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const { startOverflowFixture, OVERFLOW_WIRE_SHAPES } = await import('./overflowFixture.ts')
type Turn = import('./overflowFixture.ts').Turn
type Captured = import('./overflowFixture.ts').Captured
const fixture = await startOverflowFixture()
Object.assign(process.env, fixture.env)

console.log('============================================================')
console.log(' the long lane\'s shape through the whole road, over the loopback')
console.log('============================================================')

const { enableConfigs, saveGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const { turnDoor } = await import('../../src/engine/turnDoor.ts')
const { productionDeps } = await import('../../src/engine/turn-entry/turnLoopDeps.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { createContentReplacementState } = await import('../../src/engine/tool-dispatch/toolResultStorage.ts')
const { contextFill, tokenCountWithEstimation } = await import('../../src/engine/context-window/contextTokenCount.ts')
const { getBlockingLimit, getAutoFoldThreshold } = await import('../../src/engine/compaction/autoFold.ts')
const { getContextWindowForModel } = await import('../../src/models/facts/capabilities.ts')
const { getSdkBetas } = await import('../../src/boot/process-state/processState.ts')

type AnyMsg = Record<string, unknown> & { type?: string }
const MODEL = 'claude-opus-5-5'
const fmt = (n: number): string => n.toLocaleString('en-US')
const textOf = (m: unknown): string => {
  const msg = m as AnyMsg
  const c = (msg.message as { content?: unknown } | undefined)?.content
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return (c as AnyMsg[]).filter(b => b.type === 'text').map(b => String(b.text ?? '')).join('\n')
  if (typeof msg.content === 'string') return msg.content
  return ''
}

function makeCtx(): Record<string, unknown> {
  let appState: Record<string, unknown> = { ...(getDefaultAppState() as unknown as Record<string, unknown>), effortValue: 'max' }
  return {
    abortController: new AbortController(),
    options: {
      commands: [],
      tools: [],
      engineModel: MODEL,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: false,
      debug: false,
      verbose: false,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    getAppState: () => appState,
    setAppState: (f: (prev: never) => never): void => {
      appState = f(appState as never) as unknown as Record<string, unknown>
    },
    messages: [],
    readFileState: createFileStateCacheWithSizeLimit(100),
    contentReplacementState: createContentReplacementState(),
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    agentId: undefined,
  }
}

function seedLongLane(rounds: number, anchorInputTokens: number, resultChars: number): unknown[] {
  const out: unknown[] = [createUserMessage({ content: 'the lane ask: work through every module of the estate, land each fix with its proof, and keep the notes tidy' })]
  for (let i = 0; i < rounds; i++) {
    const last = i === rounds - 1
    const id = `toolu_${String(i).padStart(4, '0')}`
    const name = i % 3 === 0 ? 'Bash' : i % 3 === 1 ? 'Read' : 'Edit'
    out.push({
      type: 'assistant',
      uuid: `00000000-0000-4000-a000-${String(1000 + i).padStart(12, '0')}`,
      timestamp: new Date().toISOString(),
      requestId: `req_${i}`,
      message: {
        id: `msg_${i}`,
        type: 'message',
        role: 'assistant',
        model: MODEL,
        content: [
          { type: 'text', text: `step ${i}: ${name === 'Bash' ? 'running the suite' : name === 'Read' ? 'reading the module' : 'landing the edit'} for module ${i % 40}` },
          { type: 'tool_use', id, name, input: name === 'Bash' ? { command: `bun scripts/suite-${i % 40}/run-all.sh` } : { file_path: `/tmp/lane/module-${i % 40}.ts` } },
        ],
        stop_reason: 'tool_use',
        stop_sequence: null,
        usage: last
          ? { input_tokens: 2, output_tokens: 8, cache_creation_input_tokens: 1_901, cache_read_input_tokens: anchorInputTokens - 1_903 }
          : { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    })
    out.push({
      type: 'user',
      uuid: `00000000-0000-4000-b000-${String(1000 + i).padStart(12, '0')}`,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `${name} result ${i}: ${'[PASS] the check holds and the row reads as it should; '.repeat(Math.ceil(resultChars / 56))}` }] },
    })
  }
  return out
}

type Drive = { yields: AnyMsg[]; terminal: Record<string, unknown>; threw: string | undefined; wire: Captured[] }
async function drive(ctx: Record<string, unknown>, messages: unknown[]): Promise<Drive> {
  const before = fixture.captured.length
  const yields: AnyMsg[] = []
  let terminal: Record<string, unknown> = {}
  let threw: string | undefined
  try {
    const gen = turnDoor({
      messages: messages as never,
      systemPrompt: ['fixture system prompt'] as never,
      userContext: {},
      systemContext: {},
      canUseTool: (async () => ({ behavior: 'deny', message: 'no tools in this rig' })) as never,
      toolUseContext: ctx as never,
      querySource: 'sdk' as never,
      deps: productionDeps(),
    })
    let r = await gen.next()
    while (!r.done) {
      yields.push(r.value as AnyMsg)
      r = await gen.next()
    }
    terminal = r.value as Record<string, unknown>
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error)
  }
  await new Promise(resolve => setTimeout(resolve, 5))
  return { yields, terminal, threw, wire: fixture.captured.slice(before) }
}
const boundaryOf = (yields: AnyMsg[]): AnyMsg | undefined => yields.find(y => y.type === 'system' && (y as { subtype?: string }).subtype === 'compact_boundary')
const errorTexts = (yields: AnyMsg[]): string[] => yields.filter(y => y.type === 'assistant' && y.isApiErrorMessage === true).map(textOf)
const noticeTexts = (yields: AnyMsg[]): string[] => yields.filter(y => y.type === 'system' && (y as { subtype?: string }).subtype !== 'compact_boundary').map(y => String(y.content ?? ''))
const isSummariserRequest = (body: Record<string, unknown>): boolean => /summar/i.test(JSON.stringify((body.messages as unknown[] | undefined)?.at(-1) ?? ''))
const bodyTokens = (body: Record<string, unknown>): number => Math.ceil(JSON.stringify(body).length / 4)

saveGlobalConfig(c => ({ ...c, autoCompactWindow: 800_000 }))
const BLOCKING = getBlockingLimit(MODEL)
const THRESHOLD = getAutoFoldThreshold(MODEL)
const WIRE_WINDOW = getContextWindowForModel(MODEL, getSdkBetas())
const wirePromptTooLong = (actual: number): Turn => ({
  error: { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: `prompt is too long: ${actual} tokens > ${WIRE_WINDOW} maximum` } } },
})
function scriptWithWireLaw(turns: Turn[]): void {
  let ordinal = 0
  fixture.script((request: Captured) => {
    const actual = bodyTokens(request.body)
    if (actual > WIRE_WINDOW) return wirePromptTooLong(actual)
    return turns[ordinal++] ?? { text: 'script exhausted' }
  })
}

section('S1 the shape — the 800,000-token window setting, a 760,000-token anchor and 320 tool rounds of large results cross the fold threshold')
const seed = seedLongLane(320, 760_000, 10_000)
const ctx = makeCtx()
const estimate = tokenCountWithEstimation(seed as never, MODEL)
const seedBytes = Buffer.byteLength(JSON.stringify(seed))
check(`the window setting gives the owner's numbers: fold at ${fmt(THRESHOLD)}, blocked at ${fmt(BLOCKING)}; the wire's own window is ${fmt(WIRE_WINDOW)}`, THRESHOLD === 757_000 && BLOCKING === 777_000 && WIRE_WINDOW === 1_000_000, { THRESHOLD, BLOCKING, WIRE_WINDOW }, thresholdWhere)
check(`the view by Mercury's count is over the fold threshold and under the blocking limit (${fmt(estimate)})`, estimate >= THRESHOLD && estimate < BLOCKING, String(estimate), thresholdWhere)
check('the captured conversation retains its multi-megabyte shape', seedBytes > 3_000_000, String(seedBytes), 'change seedLongLane in this file so the seed stays multi-megabyte')
check('the shape holds hundreds of tool rounds (641 rows)', seed.length === 641, String(seed.length), 'change seedLongLane in this file so 320 rounds give 641 rows')

section('S2 the road — a refused summary keeps the history; the next message makes a fresh automatic fold')
{
  scriptWithWireLaw([
    { refusal: true },
    { text: 'the reply after the refused fold', usage: { input: 760_000, output: 12 } },
    { text: 'Where Work Stands: WHOLE SUMMARY: the lane worked through every module of the estate, landing each fix with its proof; the notes stayed tidy; the next step is the remaining suites.' },
    { text: 'the reply after the fold', usage: { input: 9_000, output: 12 } },
  ])
  const first = await drive(ctx, seed)
  check('the refused summary is one request, followed by the ordinary turn', first.wire.length === 2 && first.wire.filter(w => isSummariserRequest(w.body)).length === 1, first.wire.map(w => isSummariserRequest(w.body) ? 'summary' : 'turn'), autoFoldWhere + ' so a refused summary is one request and the ordinary turn follows')
  check('a refused fold installs no boundary or summary', boundaryOf(first.yields) === undefined && !first.yields.some(y => y.type === 'user' && y.isCompactSummary === true))
  check('the ordinary turn still carries the original tool rounds', JSON.stringify(first.wire.at(-1)?.body.messages).includes('Bash result 3:'), '', autoFoldWhere + ' so a refused fold keeps the original history')
  check('the first turn completes without treating refusal text as a summary', first.threw === undefined && first.terminal.reason === 'completed' && textOf(first.yields.filter(y => y.type === 'assistant' && y.isApiErrorMessage !== true).at(-1)) === 'the reply after the refused fold', first.terminal, autoFoldWhere + ' so refusal text is not taken as a summary')
  const nextRows = [...seed, ...first.yields.filter(y => y.type === 'user' || y.type === 'assistant' || y.type === 'system'), createUserMessage({ content: 'Continue the remaining suites on this next message.' })]
  const r = await drive(ctx, nextRows)
  const summaries = r.wire.filter(w => isSummariserRequest(w.body))
  check('the next message starts a fresh fold and the turn completes', r.threw === undefined && r.terminal.reason === 'completed' && r.wire.length === 2 && summaries.length === 1, { terminal: r.terminal, requests: r.wire.length, summaries: summaries.length }, autoFoldWhere + ' so the next message starts one fresh fold')
  check('the fresh summary request retains the original tool rounds and never the new message — the operator\'s just-sent turn is carried around the fold and ends the post-fold request', !JSON.stringify(summaries[0]?.body).includes('Continue the remaining suites') && JSON.stringify(summaries[0]?.body).includes('Bash result 3:') && JSON.stringify(r.wire.at(-1)?.body.messages).includes('Continue the remaining suites'))
  check('every request fits the wire window', fixture.refusals.length === 0 && [...first.wire, ...r.wire].every(w => bodyTokens(w.body) <= WIRE_WINDOW), [...first.wire, ...r.wire].map(w => bodyTokens(w.body)), autoFoldWhere + ' so no request exceeds the wire window')
  const boundary = boundaryOf(r.yields)
  const meta = (boundary as { compactMetadata?: { trigger?: string; preTokens?: number } } | undefined)?.compactMetadata
  check('the fresh fold yields its automatic boundary with the folded weight', meta?.trigger === 'auto' && typeof meta.preTokens === 'number' && meta.preTokens >= THRESHOLD, meta, autoFoldWhere + ' (the compact_boundary row carries trigger auto and preTokens)')
  const summaryRow = r.yields.find(y => y.type === 'user' && y.isCompactSummary === true)
  check('the accepted summary is the one installed', summaryRow !== undefined && textOf(summaryRow).includes('WHOLE SUMMARY: the lane worked through every module'))
  const retry = r.wire.at(-1)
  check('the next request opens on the summary without the folded tool rounds', retry !== undefined && !isSummariserRequest(retry.body) && JSON.stringify(retry.body).includes('WHOLE SUMMARY') && !JSON.stringify(retry.body).includes('Bash result 3:'))
  check('the last settled assistant is the reply', textOf(r.yields.filter(y => y.type === 'assistant' && y.isApiErrorMessage !== true).at(-1)) === 'the reply after the fold')
  check('the accepted fold emits no error or overflow notice', errorTexts(r.yields).length === 0 && !noticeTexts(r.yields).some(t => t.startsWith('context overflowed')))
  const transcript = [...nextRows, ...r.yields.filter(y => y.type === 'user' || y.type === 'assistant' || y.type === 'system' || y.type === 'attachment')]
  const fill = contextFill(transcript as never, MODEL)
  check('the gauge after the fold anchors on the reply usage (the transcript as the product holds it, attachment rows included)', fill.source === 'usage' && fill.tokens === 9_012, fill, 'change contextFill in src/engine/context-window/contextTokenCount.ts so the gauge anchors on the last reply usage')
}

section('S3 the wire\'s own law stands in the rig — a request over the wire\'s window is refused as the home wire refuses it')
{
  const shape = OVERFLOW_WIRE_SHAPES.anthropic!
  const over = wirePromptTooLong(1_200_000)
  check('the rig\'s refusal is the home wire\'s shape (status 400, invalid_request_error, "prompt is too long")', 'error' in over && over.error.status === shape.status && /prompt is too long: 1200000 tokens > 1000000 maximum/.test(JSON.stringify(over.error.body)))
}

await fixture.close()
clearTimeout(watchdog)
console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} — ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)

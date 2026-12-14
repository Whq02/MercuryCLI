#!/usr/bin/env bun
import {
  EMPTY_STREAM_TRIES,
  PROVIDER_ID_SPACES,
  ROAD_STREAM_FAULT_POLICY,
  STREAM_FAULT_CONTINUATION_LIMIT,
  STREAM_FAULT_NO_PROGRESS_LIMIT,
  anthropicCallModel,
  asSystemPrompt,
  classifyStreamArrival,
  classifyStreamFault,
  createAssistantAPIErrorMessage,
  createAssistantMessage,
  createUserMessage,
  decideStreamFaultRecovery,
  emptyStreamSpentWords,
  entryToRecord,
  nextStreamCutStep,
  openAfterHeadersCutLadder,
  openStreamCutLadder,
  openTurnRetries,
  openTurnWaitClock,
  recordToEntry,
  reportOf,
  requestWaitLine,
  roadStreamFaultPolicy,
  type CallModelRoute,
  type ClassifiedFaultInput,
} from '../lib/streamFaultRoads.ts'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

const canonicalRoutes = new Set<CallModelRoute>(['anthropic', ...PROVIDER_ID_SPACES.map(s => s.route)])
const policyRoutes = new Set<CallModelRoute>(Object.keys(ROAD_STREAM_FAULT_POLICY) as CallModelRoute[])
const missingRoutes = [...canonicalRoutes].filter(r => !policyRoutes.has(r))
const extraRoutes = [...policyRoutes].filter(r => !canonicalRoutes.has(r))
check('ROAD_STREAM_FAULT_POLICY matches every CallModelRoute in PROVIDER_ID_SPACES + anthropic',
  missingRoutes.length === 0 && extraRoutes.length === 0 && policyRoutes.size === 26,
  `missing=${JSON.stringify(missingRoutes)} extra=${JSON.stringify(extraRoutes)} size=${policyRoutes.size}`)

const routes = [...policyRoutes]
check('every route retries pre-header cuts', routes.every(r => ROAD_STREAM_FAULT_POLICY[r].beforeHeaders === 'retry'))
check('melious declares empty200=stop, afterVisible=stop with reason and source',
  ROAD_STREAM_FAULT_POLICY.melious.empty200 === 'stop' &&
  ROAD_STREAM_FAULT_POLICY.melious.afterVisible === 'stop' &&
  typeof ROAD_STREAM_FAULT_POLICY.melious.reason === 'string' &&
  typeof ROAD_STREAM_FAULT_POLICY.melious.source === 'string')
check('devin declares empty200=stop, afterVisible=stop with reason and source',
  ROAD_STREAM_FAULT_POLICY.devin.empty200 === 'stop' &&
  ROAD_STREAM_FAULT_POLICY.devin.afterVisible === 'stop' &&
  typeof ROAD_STREAM_FAULT_POLICY.devin.reason === 'string' &&
  typeof ROAD_STREAM_FAULT_POLICY.devin.source === 'string')
const SETTLED_TOOL_ROUTES = new Set<CallModelRoute>(['anthropic', 'openai', 'gemini', 'local'])
check('anthropic, openai, gemini, and local declare settledToolsOnCut="keep"; every other route declares truthful settledToolsNote',
  [...SETTLED_TOOL_ROUTES].every(r => ROAD_STREAM_FAULT_POLICY[r].settledToolsOnCut === 'keep') &&
  routes.every(r =>
    SETTLED_TOOL_ROUTES.has(r)
      ? ROAD_STREAM_FAULT_POLICY[r].settledToolsOnCut === 'keep'
      : ROAD_STREAM_FAULT_POLICY[r].settledToolsOnCut === 'retry-unsettled' &&
        typeof ROAD_STREAM_FAULT_POLICY[r].settledToolsNote === 'string' &&
        ROAD_STREAM_FAULT_POLICY[r].settledToolsNote.length > 0))

const std = roadStreamFaultPolicy('gemini')
const mel = roadStreamFaultPolicy('melious')
const dev = roadStreamFaultPolicy('devin')

const faultCases: Array<[string, ClassifiedFaultInput, string, string]> = [
  ['fetch-failed (EPIPE)', { kind: 'transport-error', code: 'fetch-failed', retryable: true }, 'transport-cut', 'transport-cut'],
  ['read-failed (transport)', { kind: 'transport-error', code: 'read-failed', retryable: true }, 'after-headers-cut', 'terminal'],
  ['read-failed (truncated)', { kind: 'truncated-stream', code: 'read-failed', retryable: true }, 'after-headers-cut', 'terminal'],
  ['no-body', { kind: 'transport-error', code: 'no-body', retryable: true }, 'after-headers-cut', 'terminal'],
  ['first-byte-timeout', { kind: 'timeout', code: 'first-byte-timeout', retryable: true }, 'transport-cut', 'transport-cut'],
  ['idle-timeout', { kind: 'timeout', code: 'idle-timeout', retryable: true, silentMs: 5000 }, 'after-headers-cut', 'terminal'],
  ['silent-after-headers', { kind: 'timeout', code: 'silent-after-headers', retryable: true, silentMs: 30000 }, 'after-headers-cut', 'terminal'],
  ['no-finish', { kind: 'truncated-stream', code: 'no-finish', retryable: true }, 'empty-eof', 'terminal'],
  ['no-terminal-event', { kind: 'truncated-stream', code: 'no-terminal-event', retryable: true }, 'empty-eof', 'terminal'],
  ['no-end-stream', { kind: 'truncated-stream', code: 'no-end-stream', retryable: true }, 'empty-eof', 'terminal'],
  ['no-done', { kind: 'truncated-stream', code: 'no-done', retryable: false }, 'empty-eof', 'terminal'],
  ['finish:MALFORMED_RESPONSE', { kind: 'truncated-stream', code: 'finish:MALFORMED_RESPONSE', retryable: true }, 'empty-eof', 'terminal'],
  ['unknown-stream-error (explicit)', { kind: 'unknown-stream-error', code: 'invented-boom', retryable: true }, 'empty-eof', 'terminal'],
  ['unknown truncated code (default)', { kind: 'truncated-stream', code: 'invented-truncated-code', retryable: true }, 'empty-eof', 'terminal'],
  ['unknown fault kind (default)', { kind: 'invented-kind' as never, code: 'invented-code', retryable: true }, 'empty-eof', 'terminal'],
  ['http 400 invalid_request', { kind: 'http-error', code: 'http-400', status: 400, retryable: false }, 'terminal', 'terminal'],
  ['permanent fetch-failed (bad port)', { kind: 'transport-error', code: 'fetch-failed', message: 'fetch failed (cause: bad port)', retryable: true }, 'terminal', 'terminal'],
  ['permanent fetch-failed (non-retryable SSL)', { kind: 'transport-error', code: 'fetch-failed', message: 'self-signed certificate', retryable: false }, 'terminal', 'terminal'],
  ['SAFETY provider-termination', { kind: 'provider-termination', code: 'finish:SAFETY', retryable: false }, 'terminal', 'terminal'],
  ['local-dead-server', { kind: 'timeout', code: 'local-dead-server', retryable: false }, 'terminal', 'terminal'],
  ['cancelled', { kind: 'cancelled', code: 'cancelled', retryable: false }, 'terminal', 'terminal'],
  ['outage DNS', { kind: 'transport-error', code: 'fetch-failed', retryable: true, outage: { code: 'ENOTFOUND', words: 'host not found' } }, 'outage', 'outage'],
]
for (const [label, fault, expectedStd, expectedStop] of faultCases) {
  const gotStd = classifyStreamFault(fault, std).kind
  const gotMel = classifyStreamFault(fault, mel).kind
  const gotDev = classifyStreamFault(fault, dev).kind
  check(`classify ${label}: standard=${expectedStd}, melious/devin=${expectedStop}`, gotStd === expectedStd && gotMel === expectedStop && gotDev === expectedStop, `std=${gotStd} mel=${gotMel} dev=${gotDev}`)
}

check('arrival nothing-visible when only reasoning/incomplete tool arrived',
  classifyStreamArrival({ visibleTextStarted: false, settledToolCalls: 0, typedEnd: null }) === 'nothing-visible')
check('arrival partial-visible-text when visible text started',
  classifyStreamArrival({ visibleTextStarted: true, settledToolCalls: 0, typedEnd: null }) === 'partial-visible-text')
check('arrival settled-tool-calls when a tool call settled',
  classifyStreamArrival({ visibleTextStarted: false, settledToolCalls: 1, typedEnd: null }) === 'settled-tool-calls')
check('arrival completed-tail when typedEnd stands',
  classifyStreamArrival({ visibleTextStarted: true, settledToolCalls: 0, typedEnd: { reason: 'closed-after-last-item', provider: 'OpenAI' } }) === 'completed-tail')

{
  const clock20mPre = openTurnWaitClock(20 * 60_000)
  const preLadder = openStreamCutLadder(1)
  let tPre = 1_000_000
  let preSteps = 0
  while (true) {
    const s = nextStreamCutStep(preLadder, clock20mPre, tPre)
    if (s === null) break
    preSteps++
    tPre += s.waitMs
  }
  const clock20mAfter = openTurnWaitClock(20 * 60_000)
  const afterLadder = openAfterHeadersCutLadder(1)
  let tAfter = 1_000_000
  let afterSteps = 0
  const firstTwoAfterMs: number[] = []
  let maxAfterMs = 0
  while (true) {
    const s = nextStreamCutStep(afterLadder, clock20mAfter, tAfter)
    if (s === null) break
    afterSteps++
    if (afterSteps <= 2) firstTwoAfterMs.push(s.waitMs)
    if (s.waitMs > maxAfterMs) maxAfterMs = s.waitMs
    tAfter += s.waitMs
  }
  check('after-headers cut ladder starts with two ~1s waits, backs off to ~5min (300s), and makes ~12-15 retries over 20m (strictly fewer than pre-header ladder)',
    firstTwoAfterMs.every(ms => ms >= 750 && ms <= 1250) &&
    maxAfterMs >= 200_000 &&
    afterSteps >= 11 && afterSteps <= 16 &&
    afterSteps < preSteps,
    JSON.stringify({ preSteps, afterSteps, firstTwoAfterMs, maxAfterMs }))

  const line = requestWaitLine({ kind: 'retry', reconnecting: true, attempt: 4, of: 13, reason: 'a dropped stream', delayMs: 8_000, sinceMs: Date.now() })
  check('reconnecting wait line names attempt number and Esc ends',
    line.includes('attempt 4') && line.includes('Esc ends'),
    line)

  const preEventWords = emptyStreamSpentWords('Gemini', 3_000, EMPTY_STREAM_TRIES, false)
  const afterThinkingWords = emptyStreamSpentWords('Gemini', 3_000, EMPTY_STREAM_TRIES, true)
  check('after-thinking empty-stream spent error does NOT say "before its first event"',
    preEventWords.includes('before its first event') &&
    !afterThinkingWords.includes('before its first event') &&
    afterThinkingWords.includes('before any visible output'),
    JSON.stringify({ preEventWords, afterThinkingWords }))
}

{
  const clock = openTurnWaitClock(10_000)
  const ladder = openStreamCutLadder(1)
  const t0 = 1_000_000
  const s1 = nextStreamCutStep(ladder, clock, t0)
  const s2 = nextStreamCutStep(ladder, clock, t0 + 9_500)
  const s3 = nextStreamCutStep(ladder, clock, t0 + 10_000)
  check('WaitClock starts on first wait, clamps near deadline, returns null when spent',
    s1 !== null && s1.waitMs >= 750 && s1.waitMs <= 1250 &&
    s2 !== null && s2.waitMs === 500 &&
    s3 === null,
    JSON.stringify({ s1, s2, s3 }))
  const infClock = openTurnWaitClock(Infinity)
  const infStep = nextStreamCutStep(openStreamCutLadder(1), infClock, t0)
  check('WaitClock with 0 (Infinity) never expires', infStep !== null && infClock.remainingMs(t0 + 99_999_999) === Infinity)
}

{
  check('STREAM_FAULT_NO_PROGRESS_LIMIT is 2', STREAM_FAULT_NO_PROGRESS_LIMIT === 2)
  const c1 = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: 0, noProgressStreak: 0, budgetElapsedMs: 100, budgetCapMs: 60_000 })
  const c2 = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: 5, noProgressStreak: 0, budgetElapsedMs: 1_000, budgetCapMs: 60_000 })
  const c3 = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: 6, noProgressStreak: 1, budgetElapsedMs: 2_000, budgetCapMs: 60_000 })
  const sNoProg = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: 7, noProgressStreak: 2, budgetElapsedMs: 3_000, budgetCapMs: 60_000 })
  const sBudget = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: 1, noProgressStreak: 0, budgetElapsedMs: 60_000, budgetCapMs: 60_000 })
  check('progress resets allow >1 continuations; 2 no-progress stops; budget stops',
    c1.kind === 'continue' && c1.attempt === 1 &&
    c2.kind === 'continue' && c2.attempt === 6 &&
    c3.kind === 'continue' && c3.attempt === 7 &&
    sNoProg.kind === 'surface' && sNoProg.why === 'no-progress' &&
    sBudget.kind === 'surface' && sBudget.why === 'budget',
    JSON.stringify({ c1, c2, c3, sNoProg, sBudget }))
  const last = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: STREAM_FAULT_CONTINUATION_LIMIT - 1, noProgressStreak: 0, budgetElapsedMs: 1_000, budgetCapMs: 60_000 })
  const over = decideStreamFaultRecovery({ continuableTail: true, recoveryCount: STREAM_FAULT_CONTINUATION_LIMIT, noProgressStreak: 0, budgetElapsedMs: 1_000, budgetCapMs: 60_000 })
  check('a reply that adds text at every continuation is continued 8 times and no more: the stop is by the count, with budget left',
    STREAM_FAULT_CONTINUATION_LIMIT === 8 &&
    last.kind === 'continue' && last.attempt === STREAM_FAULT_CONTINUATION_LIMIT &&
    over.kind === 'surface' && over.why === 'limit',
    JSON.stringify({ last, over }))
}

{
  const errMsg = createAssistantAPIErrorMessage({ content: 'API Error: boom', error: 'server_error', errorDetails: 'fetch-failed' })
  check('synthetic API error has stop_reason: null and stop_sequence: null',
    errMsg.message.stop_reason === null && errMsg.message.stop_sequence === null)
  const ctx = { sessionId: 'sess-1' as never, source: { channel: 'sdk' as const }, observedAt: '2026-12-09T00:00:00.000Z', nextOrdinal: () => '1' as never }
  const rec = entryToRecord(errMsg as never, ctx)
  const payload = rec.payload as { kind: string; outcome: { result: string; classification?: string; detail?: string } }
  check('entryToRecord encodes synthetic API error as outcome.result === "error"',
    payload.kind === 'output' && payload.outcome.result === 'error' && payload.outcome.classification === 'server_error' && payload.outcome.detail === 'fetch-failed',
    JSON.stringify(payload.outcome))
  const decoded = recordToEntry(rec) as { isApiErrorMessage?: boolean; error?: string; errorDetails?: string; message?: { stop_reason?: unknown } }
  check('recordToEntry preserves isApiErrorMessage, error, errorDetails and stop_reason: null',
    decoded.isApiErrorMessage === true && decoded.error === 'server_error' && decoded.errorDetails === 'fetch-failed' && decoded.message?.stop_reason === null,
    JSON.stringify(decoded))
  const oldRec = {
    ...rec,
    payload: {
      ...(rec.payload as Record<string, unknown>),
      outcome: { result: 'completed' as const, stopReason: 'stop_sequence', stopSequence: '' },
    },
  }
  const decodedOld = recordToEntry(oldRec as never) as { isApiErrorMessage?: boolean; error?: string; message?: { stop_reason?: unknown } }
  check('old v1.1.5 transcript record with outcome.result="completed" + isApiErrorMessage still decodes cleanly',
    decodedOld.isApiErrorMessage === true && decodedOld.error === 'server_error' && decodedOld.message?.stop_reason === 'stop_sequence',
    JSON.stringify(decodedOld))
}

{
  const turn1User = createUserMessage({ content: 'first task' })
  const turn1Assistant = createAssistantMessage({ content: 'earlier turn narration that must not leak' })
  const turn2User = createUserMessage({ content: 'second task' })
  const turn2Err = createAssistantAPIErrorMessage({ content: 'API Error: boom', error: 'server_error' })
  const failedNoWords = reportOf([turn1User, turn1Assistant, turn2User, turn2Err], undefined, 'gemini-4-neon', false)
  check('Condition 5: failed turn with no own words returns empty blocks (never earlier turn narration)',
    failedNoWords.blocks.length === 0,
    JSON.stringify(failedNoWords))
  const turn2OwnWords = createAssistantMessage({ content: 'partial progress in turn two' })
  const failedWithOwnWords = reportOf([turn1User, turn1Assistant, turn2User, turn2OwnWords, turn2Err], undefined, 'gemini-4-neon', false)
  check('Condition 5: failed turn with own words returns only that turn\'s own words',
    failedWithOwnWords.blocks.length === 1 && failedWithOwnWords.blocks[0] === 'partial progress in turn two',
    JSON.stringify(failedWithOwnWords))
}

{
  const prevScale = process.env.MERCURY_RECONNECT_SCALE
  process.env.MERCURY_RECONNECT_SCALE = '0.001'
  try {
    const counts: Record<string, number> = {}
    const runRoutes = Promise.all(
      routes.map(async route => {
        const ac = new AbortController()
        const retries = openTurnRetries({
          route,
          signal: ac.signal,
          maxAttempts: 2,
          backoffMs: () => 1,
          provider: route,
          log: `[proof:${route}]`,
          agent: false,
          singleShot: false,
          clock: openTurnWaitClock(60_000),
        })
        let attempts = 0
        while (retries.next()) {
          attempts++
          const gen = retries.afterFault(
            { kind: 'unknown-stream-error', code: 'invented-error', message: 'invented error', retryable: true },
            { typed: 'server_error', retryEligible: true },
          )
          let step = await gen.next()
          while (!step.done) step = await gen.next()
          if (step.value.kind !== 'again') break
        }
        counts[route] = attempts
      }),
    )

    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const scratchCfg = mkdtempSync(join(tmpdir(), 'mercury-policy-anth-'))
    const prevKey = process.env.ANTHROPIC_API_KEY
    const prevBase = process.env.ANTHROPIC_BASE_URL
    const prevCfg = process.env.MERCURY_CONFIG_DIR
    const prevNodeEnv = process.env.NODE_ENV
    const prevHome = process.env.MERCURY_HOME
    const g = globalThis as Record<string, unknown>
    const hadMacro = 'MACRO' in g
    const prevMacro = g.MACRO
    if (!hadMacro) g.MACRO = { VERSION: '1.1.6', ISSUETIME: '', IS_DEMO: false }
    process.env.ANTHROPIC_API_KEY = 'proof-key'
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1'
    process.env.MERCURY_CONFIG_DIR = scratchCfg
    process.env.NODE_ENV = 'test'
    delete process.env.MERCURY_HOME
    let anthAttempts = 0
    const runAnthropic = (async () => {
      try {
        const fetchOverride: typeof fetch = Object.assign(async () => {
          anthAttempts++
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new TypeError('invented-anthropic-stream-error'))
            },
          })
          return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
        }, { preconnect: fetch.preconnect })
        const ac = new AbortController()
        const stream = anthropicCallModel({
          messages: [createUserMessage({ content: 'hi' })],
          systemPrompt: asSystemPrompt(['test']),
          thinkingConfig: { type: 'disabled' },
          tools: [],
          signal: ac.signal,
          options: {
            querySource: 'sdk',
            isNonInteractiveSession: true,
            getToolPermissionContext: async () => ({ mode: 'sovereign' } as never),
            agents: [],
            mcpTools: [],
            hasAppendSystemPrompt: false,
            model: 'claude-sonnet-5',
            conversationModel: 'claude-sonnet-5',
            fetchOverride,
            waitClock: openTurnWaitClock(60_000),
          },
        })
        for await (const _item of stream) {
          void _item
        }
      } finally {
        if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY
        else process.env.ANTHROPIC_API_KEY = prevKey
        if (prevBase === undefined) delete process.env.ANTHROPIC_BASE_URL
        else process.env.ANTHROPIC_BASE_URL = prevBase
        if (prevCfg === undefined) delete process.env.MERCURY_CONFIG_DIR
        else process.env.MERCURY_CONFIG_DIR = prevCfg
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = prevNodeEnv
        if (prevHome !== undefined) process.env.MERCURY_HOME = prevHome
        if (!hadMacro) delete g.MACRO
        else g.MACRO = prevMacro
        rmSync(scratchCfg, { recursive: true, force: true })
      }
    })()

    await Promise.all([runRoutes, runAnthropic])
    const wrong = routes.filter(r => counts[r] !== (ROAD_STREAM_FAULT_POLICY[r].empty200 === 'stop' ? 1 : EMPTY_STREAM_TRIES))
    check('Item 4: invented unknown stream error gets exactly 3 attempts on every standard road (1 on melious/devin)',
      wrong.length === 0,
      wrong.map(r => `${r}=${counts[r]}`).join(', '))
    check('Item 4: Anthropic streamCore catch-all routes invented stream error to 3 attempts (not 13-step after-headers ladder)',
      anthAttempts === EMPTY_STREAM_TRIES,
      `anthAttempts=${anthAttempts}`)
  } finally {
    if (prevScale === undefined) delete process.env.MERCURY_RECONNECT_SCALE
    else process.env.MERCURY_RECONNECT_SCALE = prevScale
  }
}

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)

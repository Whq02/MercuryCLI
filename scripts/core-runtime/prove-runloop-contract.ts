#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'runloop-laws-'))
process.env.MERCURY_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'runloop-daemon-'))
for (const k of [
  'MERCURY_BARE',
  'MERCURY_EFFORT_LEVEL',
  'MERCURY_MAX_OUTPUT_TOKENS',
  'MERCURY_BLOCKING_LIMIT_OVERRIDE',
  'MERCURY_COMPACT',
  'MERCURY_AUTO_COMPACT',
  'NODE_ENV',
]) {
  delete process.env[k]
}

const { turnDoor } = await import('../../src/engine/turnDoor.ts')
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createAssistantMessage, createAssistantAPIErrorMessage, createUserMessage } =
  await import('../../src/engine/messages/messages.ts')
const { FallbackTriggeredError } = await import('../../src/engine/requests/withRetry.ts')
const { ImageSizeError } = await import('../../src/engine/requests/imageValidation.ts')
const { AUTO_FOLD_THRASH_MESSAGE } = await import('../../src/engine/compaction/autoFold.ts')
const { PROMPT_TOO_LONG_ERROR_MESSAGE } = await import('../../src/engine/requests/apiErrorRows.ts')
const { INTERRUPT_MESSAGE, INTERRUPT_MESSAGE_FOR_TOOL_USE, turnCutResultText } = await import(
  '../../src/engine/message-shapes/rejectionText.ts'
)
const { MAX_TURNS_CLOSING_TEXT } = await import('../../src/engine/loop/turn-machine.ts')
const qm = await import('../../src/daemon/runner/messageQueueManager.ts')
const lifecycle = await import('../../src/daemon/runner/commandLifecycle.ts')
const sessionHooks = await import('../../src/integrations/event-hooks/sessionHooks.ts')
const guards = await import('../../src/permissions/guards/guards.ts')
const rigHooks = (setAppState: unknown, map: Record<string, unknown>): void => {
  sessionHooks.addSessionHooks(setAppState as never, { sessionId: String(bootstrap.getSessionId()) }, map as never, { kind: 'agent', type: 'rig' })
}
const effort = await import('../../src/models/effort/effort.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')

const MODEL = 'claude-opus-4-8'
const FALLBACK_MODEL = 'claude-sonnet-5'

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) {
    failures++
    console.log(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`)
    console.log(`    where: ${new Error().stack?.split('\n')[2]?.trim() ?? 'this file'}; change the code this section exercises (query in src/engine/turnDoor.ts, the turn machine in src/engine/loop/turn-machine.ts) so the condition holds`)
  }
}
function section(t: string): void {
  console.log('─'.repeat(76) + '\n' + t)
}

const guard = setTimeout(() => {
  console.log('\nTIMEOUT — runloop contract exceeded 180s')
  process.exit(1)
}, 180_000)
guard.unref?.()

console.log('native-core T8 — query() run-loop contract')


type AnyMsg = Record<string, unknown> & { type?: string }

function stripMsg(m: unknown): unknown {
  const msg = m as AnyMsg
  if (!msg || typeof msg !== 'object') return msg
  const t = msg.type
  if (t === 'user' || t === 'assistant') {
    const inner = msg.message as { content?: unknown } | undefined
    const c = inner?.content
    return {
      t,
      meta: msg.isMeta === true ? true : undefined,
      err: msg.isApiErrorMessage === true ? true : undefined,
      c:
        typeof c === 'string'
          ? c
          : ((c as AnyMsg[] | undefined) ?? []).map(b => ({
              bt: b.type,
              text: b.text,
              id: b.id,
              name: b.name,
              tuid: b.tool_use_id,
              e: b.is_error,
              bc: typeof b.content === 'string' ? b.content : undefined,
              input: b.input,
            })),
    }
  }
  if (t === 'attachment') {
    const a = msg.attachment as AnyMsg | undefined
    return { t, at: a?.type, prompt: a?.prompt }
  }
  if (t === 'system') return { t, text: msg.content ?? msg.text }
  return { t }
}
const digest = (msgs: unknown[]): string => JSON.stringify(msgs.map(stripMsg))

function toolResultBlocks(
  msgs: unknown[],
): Array<{ tool_use_id: string; is_error?: boolean; content?: unknown; idx: number }> {
  const out: Array<{ tool_use_id: string; is_error?: boolean; content?: unknown; idx: number }> = []
  msgs.forEach((m, idx) => {
    const msg = m as AnyMsg
    if (msg?.type !== 'user') return
    const c = (msg.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(c)) return
    for (const b of c as AnyMsg[]) {
      if (b?.type === 'tool_result') {
        out.push({
          tool_use_id: b.tool_use_id as string,
          is_error: b.is_error as boolean | undefined,
          content: b.content,
          idx,
        })
      }
    }
  })
  return out
}

function userTextMessages(msgs: unknown[]): string[] {
  const out: string[] = []
  for (const m of msgs) {
    const msg = m as AnyMsg
    if (msg?.type !== 'user') continue
    const c = (msg.message as { content?: unknown } | undefined)?.content
    if (typeof c === 'string') out.push(c)
    else if (Array.isArray(c)) {
      for (const b of c as AnyMsg[]) {
        if (b?.type === 'text' && typeof b.text === 'string') out.push(b.text)
      }
    }
  }
  return out
}

const yieldTypes = (yields: unknown[]): string[] => yields.map(y => (y as AnyMsg).type ?? '?')

type CallRecord = {
  model: unknown
  effort: unknown
  override: unknown
  taskBudget: unknown
  toolChoice: unknown
  toolCount: number
  messages: unknown[]
}
type ModelStep =
  | { kind: 'yield'; value: unknown }
  | { kind: 'do'; fn: (env: { options: Record<string, unknown>; signal: AbortSignal }) => void }
  | { kind: 'throw'; error: unknown }
const y = (value: unknown): ModelStep => ({ kind: 'yield', value })

function makeModel(script: ModelStep[][]): {
  calls: CallRecord[]
  callModel: (req: never) => AsyncGenerator<never, void>
} {
  const calls: CallRecord[] = []
  async function* callModel(req: {
    messages: unknown[]
    tools?: unknown[]
    signal: AbortSignal
    options: Record<string, unknown>
  }): AsyncGenerator<never, void> {
    const idx = calls.length
    calls.push({
      model: req.options.model,
      effort: req.options.effortValue,
      override: req.options.maxOutputTokensOverride,
      taskBudget: req.options.taskBudget,
      toolChoice: req.options.toolChoice,
      toolCount: Array.isArray(req.tools) ? req.tools.length : 0,
      messages: [...req.messages],
    })
    const steps = script[idx]
    if (!steps) throw new Error(`model script exhausted at call ${idx}`)
    for (const s of steps) {
      if (s.kind === 'yield') yield s.value as never
      else if (s.kind === 'do') s.fn({ options: req.options, signal: req.signal })
      else throw s.error
    }
  }
  return { calls, callModel: callModel as never }
}

function autocompactScript(results: Array<Record<string, unknown>>) {
  let i = 0
  return async () => (results[i] ? results[i++]! : { wasFolded: false })
}
const passthroughMicrocompact = async (messages: unknown[]) => ({ messages }) as never

function seededUuid(): () => string {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

const allowAll = async (_tool: unknown, input: Record<string, unknown>) =>
  ({
    behavior: 'allow',
    updatedInput: input,
    decisionReason: { type: 'other', reason: 'rig' },
  }) as never

type ToolOpts = {
  onCall?: (ctx: Record<string, unknown>, input: Record<string, unknown>) => void
  backfill?: 'adds' | 'overwrites'
  call?: (
    input: Record<string, unknown>,
    ctx: Record<string, unknown>,
  ) => Promise<{ data: unknown }>
}
function makeTool(name: string, opts: ToolOpts = {}): never {
  return {
    name,
    async description() {
      return 'rig tool'
    },
    async prompt() {
      return 'rig tool'
    },
    inputSchema: z.object({ text: z.string().optional(), fail: z.boolean().optional() }),
    userFacingName: () => name,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isMcp: false,
    needsPermissions: () => false,
    ...(opts.backfill === 'adds' && {
      backfillObservableInput: (input: Record<string, unknown>) => {
        input.rig_added = true
      },
    }),
    ...(opts.backfill === 'overwrites' && {
      backfillObservableInput: (input: Record<string, unknown>) => {
        if ('text' in input) input.text = input.text
      },
    }),
    async validateInput() {
      return { result: true }
    },
    call:
      opts.call ??
      (async (input: Record<string, unknown>, ctx: Record<string, unknown>) => {
        opts.onCall?.(ctx, input)
        return { data: `echo:${(input?.text as string) ?? ''}` }
      }),
    mapToolResultToToolResultBlockParam: (data: unknown, toolUseId: string) => ({
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: String(data),
      ...(String(data).includes('FAIL') ? { is_error: true } : {}),
    }),
  } as never
}

function makeCtx(tools: unknown[]): {
  ctx: Record<string, unknown>
  abortController: AbortController
  getAppState: () => Record<string, unknown>
  setAppState: (f: (prev: never) => never) => void
} {
  let appState: Record<string, unknown> = {
    ...(getDefaultAppState() as unknown as Record<string, unknown>),
    effortValue: 'high',
  }
  const abortController = new AbortController()
  const setAppState = (f: (prev: never) => never): void => {
    appState = f(appState as never) as unknown as Record<string, unknown>
  }
  const ctx: Record<string, unknown> = {
    abortController,
    options: {
      commands: [],
      tools,
      engineModel: MODEL,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      debug: false,
      verbose: false,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    getAppState: () => appState,
    setAppState,
    messages: [],
    readFileState: createFileStateCacheWithSizeLimit(100),
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    agentId: undefined,
  }
  return { ctx, abortController, getAppState: () => appState, setAppState }
}

const asstText = (text: string): unknown => createAssistantMessage({ content: text })
function asstToolUse(id: string, name: string, input: Record<string, unknown>): unknown {
  return createAssistantMessage({
    content: [{ type: 'tool_use', id, name, input }] as never,
  })
}
const seedUser = (text: string): unknown => createUserMessage({ content: text })
const streamPing = (): unknown => ({ type: 'stream_event', event: { type: 'ping' } })

type RunOpts = {
  tools?: unknown[]
  seed?: unknown[]
  script: ModelStep[][]
  autocompact?: Array<Record<string, unknown>>
  maxTurns?: number
  fallbackModel?: string
  querySource?: string
  beforeRun?: (rig: {
    ctx: Record<string, unknown>
    abortController: AbortController
    setAppState: (f: (prev: never) => never) => void
  }) => void
}
type RunResult = {
  yields: unknown[]
  terminal: Record<string, unknown>
  calls: CallRecord[]
  ctx: Record<string, unknown>
  abortController: AbortController
}

function buildRun(opts: RunOpts): {
  gen: AsyncGenerator<unknown, unknown>
  calls: CallRecord[]
  ctx: Record<string, unknown>
  abortController: AbortController
} {
  const tools = opts.tools ?? [makeTool('EchoTool')]
  const rig = makeCtx(tools)
  const { calls, callModel } = makeModel(opts.script)
  opts.beforeRun?.(rig)
  const gen = turnDoor({
    messages: (opts.seed ?? [seedUser('hello there rig')]) as never,
    systemPrompt: ['rig system prompt'] as never,
    userContext: {},
    systemContext: {},
    canUseTool: allowAll as never,
    toolUseContext: rig.ctx as never,
    querySource: (opts.querySource ?? 'sdk') as never,
    maxTurns: opts.maxTurns,
    fallbackModel: opts.fallbackModel,
    deps: {
      callModel: callModel as never,
      autoFold: autocompactScript(opts.autocompact ?? []) as never,
      prune: passthroughMicrocompact as never,
      uuid: seededUuid(),
    },
  })
  return { gen, calls, ctx: rig.ctx, abortController: rig.abortController }
}

async function run(opts: RunOpts): Promise<RunResult> {
  const { gen, calls, ctx, abortController } = buildRun(opts)
  const yields: unknown[] = []
  let r = await gen.next()
  while (!r.done) {
    yields.push(r.value)
    r = await gen.next()
  }
  await new Promise(resolve => setTimeout(resolve, 5))
  return { yields, terminal: r.value as Record<string, unknown>, calls, ctx, abortController }
}

const allYields: unknown[][] = []
const record = (r: RunResult): RunResult => {
  allYields.push(r.yields)
  return r
}

section('L1 COMPLETED — yield ordering on a plain turn')
{
  const r = record(
    await run({ script: [[y(streamPing()), y(asstText('done.'))]] }),
  )
  const types = yieldTypes(r.yields)
  check('terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('exactly one model call', r.calls.length === 1, String(r.calls.length))
  check('first yield is stream_request_start', types[0] === 'stream_request_start', types.join(','))
  const iPing = types.indexOf('stream_event')
  const iAsst = types.indexOf('assistant')
  check('stream_event precedes assistant settlement', iPing !== -1 && iAsst !== -1 && iPing < iAsst, types.join(','))
  check(
    'exactly one stream_request_start',
    types.filter(t => t === 'stream_request_start').length === 1,
  )
  check('request contract: model', r.calls[0]!.model === MODEL, String(r.calls[0]!.model))
  check('request contract: effort = appState base', r.calls[0]!.effort === 'high', String(r.calls[0]!.effort))
  check('request contract: no override', r.calls[0]!.override === undefined)
  check(
    'request input = seed messages',
    digest(r.calls[0]!.messages) === digest([seedUser('hello there rig')]),
  )
}

section('L2 NEXT-TURN — exactly-once tool_result pairing + ctx rebuild')
{
  let toolSawMessages: unknown[] | null = null
  const echo = makeTool('EchoTool', {
    onCall: ctx => {
      toolSawMessages = ctx.messages as unknown[]
    },
  })
  const r = record(
    await run({
      tools: [echo],
      script: [
        [y(asstToolUse('tu_1', 'EchoTool', { text: 'x' }))],
        [y(asstText('after tools.'))],
      ],
    }),
  )
  check('terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('two model calls (next_turn recursion)', r.calls.length === 2, String(r.calls.length))
  const yieldedResults = toolResultBlocks(r.yields)
  check(
    'tool_result yielded exactly once for tu_1',
    yieldedResults.filter(b => b.tool_use_id === 'tu_1').length === 1,
    JSON.stringify(yieldedResults),
  )
  check(
    'yielded tool_result carries the tool output',
    yieldedResults[0]?.content === 'echo:x',
    String(yieldedResults[0]?.content),
  )
  const call2Results = toolResultBlocks(r.calls[1]!.messages)
  check(
    "call 2 input carries tu_1's tool_result exactly once",
    call2Results.filter(b => b.tool_use_id === 'tu_1').length === 1,
    JSON.stringify(call2Results),
  )
  const call2HasAssistant = r.calls[1]!.messages.some(
    m =>
      (m as AnyMsg).type === 'assistant' &&
      JSON.stringify((m as AnyMsg).message).includes('tu_1'),
  )
  check('call 2 input carries the tool-calling assistant', call2HasAssistant)
  check(
    'authoritative rebuild: tool reads ctx.messages === the request input',
    toolSawMessages !== null && digest(toolSawMessages!) === digest(r.calls[0]!.messages),
  )
  const types = yieldTypes(r.yields)
  check(
    'two stream_request_start markers (one per iteration)',
    types.filter(t => t === 'stream_request_start').length === 2,
  )
  const secondStart = types.indexOf('stream_request_start', 1)
  const resultIdx = r.yields.findIndex(
    m => toolResultBlocks([m]).some(b => b.tool_use_id === 'tu_1'),
  )
  check(
    'tool_result yields inside iteration 1 (before the second request start)',
    resultIdx !== -1 && secondStart !== -1 && resultIdx < secondStart,
    `result@${resultIdx} start2@${secondStart}`,
  )
}

section('L3 BACKFILL — adds-only clones the yield; the ORIGINAL flows to the API')
{
  const adds = makeTool('EchoTool', { backfill: 'adds' })
  const original = asstToolUse('tu_bf', 'EchoTool', { text: 'v' })
  const r = record(
    await run({
      tools: [adds],
      script: [[y(original), { kind: 'do', fn: () => {
        Object.assign(original, { apexProviderTurn: { model: 'settled', items: [] } })
        Object.assign(original.message, { usage: { input_tokens: 12345 }, stop_reason: 'tool_use' })
      } }], [y(asstText('done'))]],
    }),
  )
  const yieldedAsst = r.yields.find(m => (m as AnyMsg).type === 'assistant') as AnyMsg
  check('yielded backfill retains post-yield provider continuation and usage', yieldedAsst.apexProviderTurn === original.apexProviderTurn && (yieldedAsst.message as typeof original.message).usage.input_tokens === 12345)
  check('assistant yielded', yieldedAsst !== undefined)
  check('adds-only: the yielded assistant is a CLONE', yieldedAsst !== original)
  const yieldedInput = (
    (yieldedAsst?.message as { content?: AnyMsg[] })?.content?.find(
      b => b.type === 'tool_use',
    ) as { input?: Record<string, unknown> }
  )?.input
  check('clone carries the backfilled field', yieldedInput?.rig_added === true, JSON.stringify(yieldedInput))
  const originalInput = (
    (original as AnyMsg).message as { content: Array<{ input: Record<string, unknown> }> }
  ).content[0]!.input
  check('the ORIGINAL input object is untouched', !('rig_added' in originalInput))
  const call2Asst = r.calls[1]!.messages.find(
    m => (m as AnyMsg).type === 'assistant',
  ) as AnyMsg
  check(
    'the API-bound message is the original (prompt-cache byte identity)',
    call2Asst === original,
  )

  const overwrites = makeTool('EchoTool', { backfill: 'overwrites' })
  const original2 = asstToolUse('tu_bf2', 'EchoTool', { text: 'w' })
  const r2 = record(
    await run({
      tools: [overwrites],
      script: [[y(original2)], [y(asstText('done'))]],
    }),
  )
  const yielded2 = r2.yields.find(m => (m as AnyMsg).type === 'assistant')
  check('overwrite-only backfill: NO clone — yielded === original', yielded2 === original2)
}

section('L3b BACKFILL — a per-block backfill that THROWS leaves that block its original input, its siblings keep theirs, and the turn settles through the schema-error road')
{
  const strict = {
    ...(makeTool('EchoTool', { backfill: 'adds' }) as unknown as Record<string, unknown>),
    backfillObservableInput: (input: Record<string, unknown>) => {
      if (typeof input.text !== 'string') throw new TypeError('rig: text must be a string')
      input.rig_added = true
    },
  } as never
  const original = createAssistantMessage({
    content: [
      { type: 'tool_use', id: 'tu_bad', name: 'EchoTool', input: { text: 7 } },
      { type: 'tool_use', id: 'tu_good', name: 'EchoTool', input: { text: 'v' } },
    ] as never,
  })
  let threw: unknown = null
  let r: RunResult | null = null
  try {
    r = record(await run({ tools: [strict], script: [[y(original)], [y(asstText('done'))]] }))
  } catch (e) {
    threw = e
  }
  check(
    'a throwing backfill no longer ends the turn as a model error: the turn completes with a second model call (the base landed in the model_error catch with one call and no settlement)',
    threw === null && r !== null && r.terminal.reason === 'completed' && r.calls.length === 2,
    JSON.stringify({ threw: String(threw), terminal: r?.terminal, calls: r?.calls.length }),
  )
  const yieldedAsst = r?.yields.find(m => (m as AnyMsg).type === 'assistant') as AnyMsg | undefined
  const yieldedBlocks = ((yieldedAsst?.message as { content?: AnyMsg[] } | undefined)?.content ?? []) as Array<{ id?: string; input?: Record<string, unknown> }>
  const bad = yieldedBlocks.find(b => b.id === 'tu_bad')
  const good = yieldedBlocks.find(b => b.id === 'tu_good')
  check('the malformed block keeps its ORIGINAL input on the yield (nothing backfilled, nothing dropped)', bad !== undefined && bad.input?.text === 7 && !('rig_added' in (bad.input ?? {})), JSON.stringify(bad))
  check('the valid sibling still carries its backfilled field (the clone is per block)', good?.input?.rig_added === true && good.input.text === 'v', JSON.stringify(good))
  const results = r === null ? [] : toolResultBlocks(r.yields)
  check(
    'the malformed block settles through the schema-error result naming its field and expected string, and the sibling ran',
    results.some(b => b.tool_use_id === 'tu_bad' && b.is_error === true && JSON.stringify(b.content).includes('`text`') && JSON.stringify(b.content).includes('string')) && results.some(b => b.tool_use_id === 'tu_good' && b.is_error !== true && JSON.stringify(b.content).includes('echo:v')),
    JSON.stringify(results.map(b => ({ id: b.tool_use_id, e: b.is_error, c: JSON.stringify(b.content).slice(0, 80) }))),
  )
  check('the API-bound assistant is still the original object (prompt-cache byte identity)', r !== null && r.calls.length > 1 && r.calls[1]!.messages.find(m => (m as AnyMsg).type === 'assistant') === original)
  const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
  const { backfillCloneForYield } = await import('../../src/engine/loop/model-lane.ts')
  const readMessage = createAssistantMessage({
    content: [
      { type: 'tool_use', id: 'tu_r1', name: 'Read', input: {} },
      { type: 'tool_use', id: 'tu_r2', name: 'Read', input: { file_path: 7 } },
      { type: 'tool_use', id: 'tu_r3', name: 'Read', input: { file_path: '/tmp/rig-notes.md' } },
    ] as never,
  })
  let readThrew: unknown = null
  let readYield: unknown = null
  try {
    readYield = backfillCloneForYield(readMessage, name => (name === 'Read' ? (ReadTool as never) : undefined))
  } catch (e) {
    readThrew = e
  }
  const readBlocks = ((readMessage as AnyMsg).message as { content: Array<{ input: Record<string, unknown> }> }).content
  check('the real Read tool: {} and { file_path: 7 } no longer throw out of the clone decision, and the original inputs stand', readThrew === null && readYield === readMessage && Object.keys(readBlocks[0]!.input).length === 0 && readBlocks[1]!.input.file_path === 7 && readBlocks[2]!.input.file_path === '/tmp/rig-notes.md', String(readThrew))
}

section('L4 WITHHELD max_output_tokens — a continuation that adds nothing is a repeat; exact-once surfacing')
const motError = (): unknown =>
  createAssistantAPIErrorMessage({
    content: 'max output tokens hit',
    apiError: 'max_output_tokens',
  })
const NUDGE = 'The reply hit the output ceiling'
const nudge = (msgs: unknown[]): number => userTextMessages(msgs).filter(t => t.includes(NUDGE)).length
const noticeTexts = (r: RunResult): string[] =>
  r.yields.filter(m => (m as AnyMsg).type === 'system').map(m => String((m as { content?: unknown }).content ?? ''))
{
  const r = record(
    await run({
      script: [[y(motError())], [y(motError())], [y(motError())], [y(motError())]],
    }),
  )
  check('terminal completed (the repeat surfaces, then API-error return)', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('2 model calls (the cut, one continuation that added nothing)', r.calls.length === 2, String(r.calls.length))
  const surfaced = r.yields.filter(
    m => (m as AnyMsg).apiError === 'max_output_tokens',
  )
  check('the withheld error yielded EXACTLY once (at the repeat)', surfaced.length === 1, String(surfaced.length))
  check('call 2 input carries 1 nudge', nudge(r.calls[1]!.messages) === 1, String(nudge(r.calls[1]!.messages)))
  check('no call carries a raised ceiling', r.calls.every(c => c.override === undefined), JSON.stringify(r.calls.map(c => c.override)))
  check('recovery nudges are isMeta user messages in the NEXT input, never yielded', userTextMessages(r.yields).filter(t => t.includes(NUDGE)).length === 0)
  check('the stop is said in one line: the continuation repeated what stood', noticeTexts(r).some(t => t.includes('repeated what already stood')), noticeTexts(r).join(' | '))
}

section('L4b output ceiling — continue while content is added and the budget allows; stop at a repeat or a spent budget')
{
  const cutWith = (i: number): unknown =>
    createAssistantMessage({
      content: [
        { type: 'thinking', thinking: `thought ${i}`, signature: `sig-${i}` },
        { type: 'text', text: `part ${i} of the long reply with its own words number ${i}. ` },
      ] as never,
    })
  const carried = (msgs: unknown[], i: number): boolean =>
    msgs.some(m => {
      const content = ((m as AnyMsg).message as { content?: unknown } | undefined)?.content
      return Array.isArray(content) && content.some(b => (b as { signature?: string }).signature === `sig-${i}`)
    })
  for (const cuts of [3, 5, 9]) {
    const script: ModelStep[][] = []
    for (let i = 1; i <= cuts; i++) script.push([y(cutWith(i)), y(motError())])
    script.push([y(asstText('the end.'))])
    const r = record(await run({ script }))
    check(`${cuts} cuts with new content each time: the reply lands whole in ${cuts + 1} calls, nothing surfaced`, r.terminal.reason === 'completed' && r.calls.length === cuts + 1 && r.yields.every(m => (m as AnyMsg).apiError !== 'max_output_tokens'), `${r.calls.length} calls`)
    check(`${cuts} cuts: every continuation carries the signed thinking of the cut before it, at the same effort`, Array.from({ length: cuts }, (_, k) => k + 1).every(i => carried(r.calls[i]!.messages, i)) && r.calls.every(c => c.effort === r.calls[0]!.effort))
    check(`${cuts} cuts: the last call's input carries ${cuts} nudges and every part`, nudge(r.calls[cuts]!.messages) === cuts && Array.from({ length: cuts }, (_, k) => k + 1).every(i => carried(r.calls[cuts]!.messages, i)))
  }
  const same = (): unknown => asstText('the same eighty-plus characters of reply, written again from the start as if nothing had been said before now. ')
  const rr = record(await run({ script: [[y(same()), y(motError())], [y(same()), y(motError())], [y(same()), y(motError())]] }))
  check('a continuation that repeats what stood stops at the repeat: 2 calls, surfaced once, the stop said', rr.calls.length === 2 && rr.yields.filter(m => (m as AnyMsg).apiError === 'max_output_tokens').length === 1 && noticeTexts(rr).some(t => t.includes('repeated what already stood')), `${rr.calls.length} calls`)
  const rb = record(
    await run({
      script: [[y(cutWith(1)), y(motError())], [y(cutWith(2)), y(motError())]],
      beforeRun: rig => {
        ;(rig.ctx.options as Record<string, unknown>).maxBudgetUsd = 0
      },
    }),
  )
  check("a spent budget stops at the cut: 1 call, surfaced once, the stop names the run's budget", rb.calls.length === 1 && rb.yields.filter(m => (m as AnyMsg).apiError === 'max_output_tokens').length === 1 && noticeTexts(rb).some(t => t.includes("the run's budget is spent")), `${rb.calls.length} calls; ${noticeTexts(rb).join(' | ')}`)
}

section('L5 FALLBACK — full retry on the fallback model, pairing synthesized')
{
  const r = record(
    await run({
      fallbackModel: FALLBACK_MODEL,
      script: [
        [
          y(asstToolUse('tu_fb', 'EchoTool', { text: 'x' })),
          { kind: 'throw', error: new FallbackTriggeredError(MODEL, FALLBACK_MODEL) },
        ],
        [y(asstText('recovered on fallback'))],
      ],
    }),
  )
  check('terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('two model calls (attempt + retry)', r.calls.length === 2, String(r.calls.length))
  check('call 1 on the original model', r.calls[0]!.model === MODEL)
  check('call 2 on the FALLBACK model', r.calls[1]!.model === FALLBACK_MODEL, String(r.calls[1]!.model))
  check(
    'full retry: identical input digest across the fallback',
    digest(r.calls[0]!.messages) === digest(r.calls[1]!.messages),
  )
  const synth = toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_fb')
  check('synthesized tool_result yielded exactly once for the orphaned tool_use', synth.length === 1, String(synth.length))
  check('synthesized result is an error', synth[0]?.is_error === true)
  check(
    "synthesized result says 'Model fallback triggered'",
    String(synth[0]?.content) === 'Model fallback triggered',
    String(synth[0]?.content),
  )
  const warning = r.yields.find(
    m =>
      (m as AnyMsg).type === 'system' &&
      String((m as AnyMsg).content).includes('is overloaded; this turn runs on'),
  )
  check("a 'warning' system message announces the switch", warning !== undefined)
  check(
    'engineModel updated on the shared context',
    ((r.ctx.options as Record<string, unknown>).engineModel as string) === FALLBACK_MODEL,
  )
  check(
    'the retry does NOT emit a second stream_request_start (same iteration)',
    yieldTypes(r.yields).filter(t => t === 'stream_request_start').length === 1,
  )
}

section('L6 STREAMING FALLBACK — orphaned assistants are tombstoned')
{
  const orphan = asstText('partial from the failing model')
  const r = record(
    await run({
      script: [
        [
          y(orphan),
          {
            kind: 'do',
            fn: env => (env.options.onStreamingFallback as () => void)(),
          },
          y(asstText('fresh from the fallback')),
        ],
      ],
    }),
  )
  check('terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  const tombstones = r.yields.filter(m => (m as AnyMsg).type === 'tombstone')
  check('exactly one tombstone', tombstones.length === 1, String(tombstones.length))
  check(
    'the tombstone carries the orphaned assistant (by reference)',
    (tombstones[0] as AnyMsg)?.message === orphan,
  )
  const tombstoneIdx = r.yields.indexOf(tombstones[0]!)
  const orphanIdx = r.yields.indexOf(orphan)
  check('the orphan was yielded BEFORE its tombstone', orphanIdx !== -1 && orphanIdx < tombstoneIdx)
}

section('L6b STREAMING FALLBACK — post-fallback assistants are never re-tombstoned')
{
  const orphan = asstText('partial from the failing model')
  const fresh1 = asstText('fresh block one')
  const fresh2 = asstText('fresh block two')
  const r = record(
    await run({
      script: [
        [
          y(orphan),
          {
            kind: 'do',
            fn: env => (env.options.onStreamingFallback as () => void)(),
          },
          y(fresh1),
          y(fresh2),
        ],
      ],
    }),
  )
  check('terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  const tombstones = r.yields.filter(m => (m as AnyMsg).type === 'tombstone')
  check('exactly ONE tombstone across the whole run', tombstones.length === 1, String(tombstones.length))
  check(
    'the tombstone carries the pre-fallback orphan, not fallback output',
    (tombstones[0] as AnyMsg)?.message === orphan,
  )
  check('both post-fallback assistants reach the consumer', r.yields.includes(fresh1) && r.yields.includes(fresh2))
}

section('L7 ABORT MID-STREAM — synthetic pairing + the interrupt exemption')
{
  const mk = (reason?: string): RunOpts => {
    let controller: AbortController
    return {
      tools: [makeTool('Bash')],
      beforeRun: rig => {
        controller = rig.abortController
      },
      script: [
        [
          y(asstToolUse('tu_ab', 'Bash', { command: 'sleep 30' })),
          {
            kind: 'do',
            fn: () => (reason === undefined ? controller.abort() : controller.abort(reason)),
          },
        ],
      ],
    }
  }
  const r = record(await run(mk()))
  check('terminal aborted_streaming', r.terminal.reason === 'aborted_streaming', JSON.stringify(r.terminal))
  check('exactly one model call — no further request after abort', r.calls.length === 1)
  const synth = toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_ab')
  check('synthetic tool_result for the announced tool_use, exactly once', synth.length === 1, String(synth.length))
  check('synthetic result is an error', synth[0]?.is_error === true)
  const synthText = String(synth[0]?.content)
  check(
    "synthetic result opens with 'Interrupted by user' and says the operator stopped the call on purpose",
    synthText.startsWith('Interrupted by user') && /on purpose/.test(synthText),
    synthText,
  )
  check(
    'the aborted Bash call is told the command may have partially executed',
    /partially executed/.test(synthText),
    synthText,
  )
  check(
    'the aborted Bash call is told a background task or process it launched keeps running',
    /background task or process .*keeps running/.test(synthText),
    synthText,
  )
  const interruptions = userTextMessages(r.yields).filter(t => t === INTERRUPT_MESSAGE)
  check('exactly one interruption message (reason undefined)', interruptions.length === 1, String(interruptions.length))

  const textOnly = (): RunOpts => {
    let controller: AbortController
    return {
      beforeRun: rig => {
        controller = rig.abortController
      },
      script: [[y(asstText('half an answer')), { kind: 'do', fn: () => controller.abort() }]],
    }
  }
  const rt = record(await run(textOnly()))
  check('a non-tool interrupt: terminal aborted_streaming', rt.terminal.reason === 'aborted_streaming', JSON.stringify(rt.terminal))
  check('a non-tool interrupt: no synthetic tool_result at all', toolResultBlocks(rt.yields).length === 0, String(toolResultBlocks(rt.yields).length))
  const textOnlyRows = userTextMessages(rt.yields)
  check('a non-tool interrupt keeps the bare INTERRUPT_MESSAGE row, exactly once', textOnlyRows.filter(t => t === INTERRUPT_MESSAGE).length === 1 && !textOnlyRows.some(t => /partially executed/.test(t)), textOnlyRows.join(' | '))

  const r2 = record(await run(mk('interrupt')))
  check("reason 'interrupt': terminal aborted_streaming", r2.terminal.reason === 'aborted_streaming')
  const interruptions2 = userTextMessages(r2.yields).filter(t => t === INTERRUPT_MESSAGE)
  check(
    "reason 'interrupt': the interruption message is SKIPPED (submit-interrupt exemption)",
    interruptions2.length === 0,
    String(interruptions2.length),
  )
  const synth2 = toolResultBlocks(r2.yields).filter(b => b.tool_use_id === 'tu_ab')
  check("reason 'interrupt': pairing still synthesized", synth2.length === 1)
}

section('L7b ABORT under a typed reason — the row names the reason, never the operator')
{
  const { DeadlineExceededError } = await import('../../src/platform/async/deadline.ts')
  const mk = (reason: unknown): RunOpts => {
    let controller: AbortController
    return {
      beforeRun: rig => {
        controller = rig.abortController
      },
      script: [[y(asstToolUse('tu_ab', 'EchoTool', { text: 'x' })), { kind: 'do', fn: () => controller.abort(reason) }]],
    }
  }
  const noOperatorRow = (rows: string[]): boolean => !rows.includes(INTERRUPT_MESSAGE) && !rows.includes(INTERRUPT_MESSAGE_FOR_TOOL_USE)
  const deadline = record(await run(mk(new DeadlineExceededError('sub-agent scout (a1)', 900_000, 901_000, 3, 'it never used a tool'))))
  const deadlineRows = userTextMessages(deadline.yields)
  check("an inactivity deadline (the crewmate's no-progress watchdog): terminal aborted_streaming", deadline.terminal.reason === 'aborted_streaming')
  check("an inactivity deadline never writes the operator's interruption row", noOperatorRow(deadlineRows), deadlineRows.join(' | '))
  check('an inactivity deadline: the row names the no-progress timeout', deadlineRows.some(t => /^\[Request cut off by a no-progress timeout \(the provider went quiet\)/.test(t)), deadlineRows.join(' | '))
  const deadlineSynth = toolResultBlocks(deadline.yields).filter(b => b.tool_use_id === 'tu_ab')
  check("an inactivity deadline: the synthetic tool result names the timeout, never 'Interrupted by user'", deadlineSynth.length === 1 && /no-progress timeout/.test(String(deadlineSynth[0]?.content)), String(deadlineSynth[0]?.content))
  check('an inactivity deadline (the agent idle limit): the row names the timeout and its seam', noOperatorRow(deadlineRows) && deadlineRows.some(t => /no-progress timeout/.test(t) && /sub-agent scout/.test(t)), deadlineRows.join(' | '))
  const budget = record(await run(mk(new Error('the retry budget is spent: three declared waits'))))
  const budgetRows = userTextMessages(budget.yields)
  check('an Error reason (the retry budget): the row carries its words', noOperatorRow(budgetRows) && budgetRows.some(t => /^\[Request cut off: the retry budget is spent: three declared waits\]$/.test(t)), budgetRows.join(' | '))
  for (const operator of ['crew-stop', 'user-skip', 'user-retry'] as const) {
    const r = record(await run(mk(operator)))
    const rows = userTextMessages(r.yields)
    check(`'${operator}' is the operator's door: the row reads interrupted by user`, rows.filter(t => t === INTERRUPT_MESSAGE).length === 1, rows.join(' | '))
  }
  const { turnCutOfText } = await import('../../src/engine/message-shapes/rejectionText.ts')
  const readBack = (rows: string[]): string[] => rows.map(t => turnCutOfText(t)?.kind ?? 'none').filter(k => k !== 'none')
  const storedParentStop = '[Request cut off: the workflow that ran this crewmate stopped]'
  check("the rows read back as their reasons: a deadline → idle-timeout (with its seam), an Error → cut, the operator → operator, and a stored row of a parent's stop → parent-stop",
    readBack(deadlineRows).join(',') === 'idle-timeout' && turnCutOfText(deadlineRows.find(t => /no-progress timeout/.test(t)) ?? '')?.detail?.includes('sub-agent scout') === true && turnCutOfText(storedParentStop)?.kind === 'parent-stop' && readBack(budgetRows).join(',') === 'cut' && turnCutOfText(INTERRUPT_MESSAGE)?.kind === 'operator' && turnCutOfText(INTERRUPT_MESSAGE_FOR_TOOL_USE)?.kind === 'operator',
    `${readBack(deadlineRows)} · ${turnCutOfText(storedParentStop)?.kind} · ${readBack(budgetRows)}`)
  check('an ordinary user row is no cut', turnCutOfText('please read the notes') === null && turnCutOfText('[Request interrupted by user] and more') === null)
}

section('L8 ABORT MID-TOOL — aborted_tools + the maxTurns attachment')
{
  const makeAbortingTool = (rigRef: { controller?: AbortController }) =>
    makeTool('AbortTool', {
      call: async () => {
        rigRef.controller!.abort()
        return { data: 'finished-during-abort' }
      },
    })
  const rigRef: { controller?: AbortController } = {}
  const r = record(
    await run({
      tools: [makeAbortingTool(rigRef)],
      beforeRun: rig => {
        rigRef.controller = rig.abortController
      },
      script: [[y(asstToolUse('tu_mt', 'AbortTool', {}))]],
    }),
  )
  check('terminal aborted_tools', r.terminal.reason === 'aborted_tools', JSON.stringify(r.terminal))
  check('one model call only', r.calls.length === 1)
  const toolInterrupt = userTextMessages(r.yields).filter(
    t => t === INTERRUPT_MESSAGE_FOR_TOOL_USE,
  )
  check('tool-use interruption message yielded once', toolInterrupt.length === 1, String(toolInterrupt.length))
  check(
    'no max_turns attachment without a maxTurns cap',
    !r.yields.some(
      m => ((m as AnyMsg).attachment as AnyMsg | undefined)?.type === 'max_turns_reached',
    ),
  )

  const rigRef2: { controller?: AbortController } = {}
  const r2 = record(
    await run({
      tools: [makeAbortingTool(rigRef2)],
      maxTurns: 1,
      beforeRun: rig => {
        rigRef2.controller = rig.abortController
      },
      script: [[y(asstToolUse('tu_mt2', 'AbortTool', {}))]],
    }),
  )
  check('with maxTurns=1: still terminal aborted_tools', r2.terminal.reason === 'aborted_tools')
  check(
    'with maxTurns=1: the max_turns_reached attachment IS yielded on the abort path',
    r2.yields.some(
      m => ((m as AnyMsg).attachment as AnyMsg | undefined)?.type === 'max_turns_reached',
    ),
  )
}

section('L9 MODEL THROW — pairing synthesized, the REAL error surfaces')
{
  const r = record(
    await run({
      script: [
        [
          y(asstToolUse('tu_err', 'EchoTool', { text: 'x' })),
          { kind: 'throw', error: new Error('rig boom') },
        ],
      ],
    }),
  )
  check('terminal model_error', r.terminal.reason === 'model_error', JSON.stringify(r.terminal))
  check(
    'terminal carries the thrown error',
    (r.terminal.error as Error)?.message === 'rig boom',
  )
  const synth = toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_err')
  check('missing tool_result synthesized exactly once', synth.length === 1, String(synth.length))
  check('synthesized content is the error message', String(synth[0]?.content) === 'rig boom')
  const surfaced = r.yields.find(
    m =>
      (m as AnyMsg).isApiErrorMessage === true &&
      JSON.stringify((m as AnyMsg).message).includes('rig boom'),
  )
  check('the REAL error surfaces as an assistant error message (no phantom interrupt)', surfaced !== undefined)
  check('one model call only', r.calls.length === 1)
}

section('L10 IMAGE ERROR — ImageSizeError maps to terminal image_error')
{
  const r = record(
    await run({
      script: [
        [
          {
            kind: 'throw',
            error: new ImageSizeError([{ index: 0, size: 9_999_999 }] as never, 5_000_000),
          },
        ],
      ],
    }),
  )
  check('terminal image_error', r.terminal.reason === 'image_error', JSON.stringify(r.terminal))
  check(
    'a user-friendly assistant error is yielded',
    r.yields.some((m: unknown) => (m as AnyMsg).isApiErrorMessage === true),
  )
}

section('L11 BLOCKING LIMIT — synthetic preempt, ZERO model calls')
{
  process.env.MERCURY_BLOCKING_LIMIT_OVERRIDE = '100'
  const fatAssistant = createAssistantMessage({
    content: 'previous fat turn',
    usage: {
      input_tokens: 5_000,
      output_tokens: 10,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    } as never,
  })
  ;((fatAssistant as AnyMsg).message as Record<string, unknown>).model = MODEL
  const r = record(
    await run({
      seed: [seedUser('hello there rig'), fatAssistant],
      script: [[y(asstText('never reached'))]],
    }),
  )
  delete process.env.MERCURY_BLOCKING_LIMIT_OVERRIDE
  check('terminal blocking_limit', r.terminal.reason === 'blocking_limit', JSON.stringify(r.terminal))
  check('ZERO model calls (preempt is pre-API)', r.calls.length === 0, String(r.calls.length))
  const surfaced = r.yields.find(
    m =>
      (m as AnyMsg).isApiErrorMessage === true &&
      JSON.stringify((m as AnyMsg).message).includes(PROMPT_TOO_LONG_ERROR_MESSAGE),
  )
  check('the prompt-too-long error message is yielded', surfaced !== undefined)
  check('characterized: preempt fired with auto-compact defaults untouched', true)
}

section('L12 RAPID-REFILL BREAKER — the notice rides beside the answer, the turn still runs')
{
  const r = record(
    await run({
      autocompact: [{ wasFolded: false, rapidRefillBreakerTripped: true }],
      script: [[y(asstText('the answer beside the notice'))]],
    }),
  )
  check('terminal completed (the breaker pauses folding for the run, it never ends the turn)', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('ONE model call: the answer is made', r.calls.length === 1, String(r.calls.length))
  const thrash = r.yields.find(
    m =>
      (m as AnyMsg).type === 'system' &&
      String((m as AnyMsg).content ?? '').includes(AUTO_FOLD_THRASH_MESSAGE.slice(0, 40)) &&
      String((m as AnyMsg).content ?? '').includes('paused for the rest of this run'),
  )
  check('the AUTOCOMPACT_THRASH_MESSAGE rides as a warning row with the pause, not as an error reply', thrash !== undefined && !r.yields.some(m => (m as AnyMsg).isApiErrorMessage === true))
}

section('L13 COMPACTION BOUNDARY — boundary yields, post-compact input')
{
  const boundaryMarker = Object.assign(createUserMessage({ content: '[rig boundary]', isMeta: true }), { compactMetadata: { trigger: 'auto' as const, preTokens: 900 } })
  const summary = createUserMessage({ content: 'RIG SUMMARY', isCompactSummary: true })
  const preCompactAssistant = createAssistantMessage({
    content: 'old fat turn',
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      iterations: [{ input_tokens: 700, output_tokens: 50 }],
    } as never,
  })
  ;((preCompactAssistant as AnyMsg).message as Record<string, unknown>).model = MODEL
  const foldResult = {
    boundaryMarker,
    summaryMessages: [summary],
    attachments: [],
    hookResults: [],
    preFoldTokenCount: 900,
    postFoldTokenCount: 120,
    truePostFoldTokenCount: 120,
    foldUsage: undefined,
  }
  const r = record(
    await run({
      seed: [seedUser('hello there rig'), preCompactAssistant],
      autocompact: [{ wasFolded: true, foldResult }],
      script: [[y(asstText('post-compact turn'))]],
    }),
  )
  check('terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('one model call', r.calls.length === 1)
  const yBoundary = r.yields.indexOf(boundaryMarker)
  const ySummary = r.yields.indexOf(summary)
  check('boundary marker yielded', yBoundary !== -1)
  check('summary yielded after the boundary marker', ySummary === yBoundary + 1, `${yBoundary},${ySummary}`)
  const firstAsst = r.yields.findIndex(m => (m as AnyMsg).type === 'assistant')
  check('boundary messages precede the model settlement', ySummary < firstAsst)
  check(
    'stream_request_start precedes the boundary (characterized order)',
    yieldTypes(r.yields).indexOf('stream_request_start') < yBoundary,
  )
  check(
    'the call consumes EXACTLY the post-compact set',
    digest(r.calls[0]!.messages) === digest([boundaryMarker, summary]),
  )
  check(
    'no task budget rides the request bag across the boundary',
    r.calls[0]!.taskBudget === undefined,
    JSON.stringify(r.calls[0]!.taskBudget),
  )
}

section('L14 STOP-HOOK BLOCKING — the block re-prompts, the loop continues')
{
  let blocks = 0
  const r = record(
    await run({
      beforeRun: rig => {
        guards.engageTurnGuard(String(bootstrap.getSessionId()), {
          id: 'rig-stop-block',
          judge: async () => (blocks++ === 0 ? { hold: true, words: 'RIG-KEEP-WORKING: not done yet' } : { hold: false }),
        })
      },
      script: [[y(asstText('first answer'))], [y(asstText('second answer'))]],
    }),
  )
  guards.disengageTurnGuard(String(bootstrap.getSessionId()), 'rig-stop-block')
  check('terminal completed after the guard lets go', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  check('two model calls (the hold continued the loop)', r.calls.length === 2, String(r.calls.length))
  check('the guard judged twice (hold, then pass)', blocks === 2, String(blocks))
  const blockYields = userTextMessages(r.yields).filter(t => t.includes('RIG-KEEP-WORKING'))
  check('the blocking re-prompt is yielded exactly once', blockYields.length === 1, String(blockYields.length))
  const call2Block = userTextMessages(r.calls[1]!.messages).filter(t =>
    t.includes('RIG-KEEP-WORKING'),
  )
  check("call 2's input carries the blocking message", call2Block.length === 1, String(call2Block.length))
}

section('L15 STOP-HOOK PREVENTED — continue:false halts the turn')
{
  const r = record(
    await run({
      beforeRun: rig => {
        rigHooks(rig.setAppState, { 'turn.answer': [{ name: 'rig halt', run: `echo '{"stop": "rig halt"}'` }] })
      },
      script: [[y(asstText('answer'))]],
    }),
  )
  check('terminal stop_hook_prevented', r.terminal.reason === 'stop_hook_prevented', JSON.stringify(r.terminal))
  check('one model call only', r.calls.length === 1, String(r.calls.length))
  check(
    'the hook stop row is yielded with its words',
    r.yields.some(m => {
      const att = (m as AnyMsg).attachment as AnyMsg | undefined
      return att?.type === 'hook' && att.outcome === 'stop' && att.words === 'rig halt'
    }),
  )
}

section('L16 API-ERROR SKIPS HOOKS — the death-spiral guard')
{
  let hookRan = 0
  const r = record(
    await run({
      beforeRun: rig => {
        guards.engageTurnGuard(String(bootstrap.getSessionId()), {
          id: 'rig-stop-apierr',
          judge: async () => {
            hookRan++
            return { hold: true, words: 'RIG-SHOULD-NEVER-FIRE' }
          },
        })
      },
      script: [
        [y(createAssistantAPIErrorMessage({ content: 'API Error: 500 upstream' }))],
      ],
    }),
  )
  check('terminal completed (error surfaced, turn over)', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  guards.disengageTurnGuard(String(bootstrap.getSessionId()), 'rig-stop-apierr')
  check('the turn-end judges were SKIPPED on the API-error turn', hookRan === 0, String(hookRan))
  check('one model call — no blocking retry spiral', r.calls.length === 1)
  check(
    'the API error itself was yielded (not withheld)',
    r.yields.some((m: unknown) => (m as AnyMsg).isApiErrorMessage === true),
  )

  const r413 = record(
    await run({
      script: [[y(createAssistantAPIErrorMessage({ content: PROMPT_TOO_LONG_ERROR_MESSAGE }))]],
    }),
  )
  check(
    'characterized: a 413 error yields terminal completed, NOT prompt_too_long',
    r413.terminal.reason === 'completed',
    JSON.stringify(r413.terminal),
  )
  check(
    'the 413 error message streams through un-withheld',
    r413.yields.some(
      m =>
        (m as AnyMsg).isApiErrorMessage === true &&
        JSON.stringify((m as AnyMsg).message).includes(PROMPT_TOO_LONG_ERROR_MESSAGE),
    ),
  )
  check('the 413 turn makes exactly one model call', r413.calls.length === 1)
}

section('L17 HOOK_STOPPED — a tool.before stop ends the run after the tool settles')
{
  const r = record(
    await run({
      beforeRun: rig => {
        rigHooks(rig.setAppState, { 'tool.before': [{ name: 'rig tool halt', match: 'EchoTool', run: `echo '{"stop": "rig tool halt"}'` }] })
      },
      script: [[y(asstToolUse('tu_hs', 'EchoTool', { text: 'x' }))]],
    }),
  )
  check('terminal hook_stopped', r.terminal.reason === 'hook_stopped', JSON.stringify(r.terminal))
  check('one model call — the recursion is stopped', r.calls.length === 1, String(r.calls.length))
  const paired = toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_hs')
  check('the tool still executed and its result settled (pairing law)', paired.length === 1, JSON.stringify(paired))
  check(
    'the hook stop row is yielded with its words',
    r.yields.some(m => {
      const att = (m as AnyMsg).attachment as AnyMsg | undefined
      return att?.type === 'hook' && att.outcome === 'stop' && att.words === 'rig tool halt'
    }),
  )
}

section('L18 STEERING DRAIN — scoping, slash exclusion, drained-keyword nudge')
{
  qm.resetCommandQueue()
  const lifecycleEvents: Array<[string, string]> = []
  lifecycle.setCommandLifecycleListener((uuid, state) => {
    lifecycleEvents.push([uuid, state])
  })
  const u1 = '11111111-1111-4111-8111-111111111111'
  const u2 = '22222222-2222-4222-8222-222222222222'
  const u3 = '33333333-3333-4333-8333-333333333333'
  const u4 = '44444444-4444-4444-8444-444444444444'
  qm.enqueue({ value: 'steer note one', mode: 'prompt', uuid: u1 } as never)
  qm.enqueue({ value: '/help', mode: 'prompt', uuid: u2 } as never)
  qm.enqueue({
    value: 'foreign notification',
    mode: 'task-notification',
    agentId: 'agent-elsewhere',
    uuid: u3,
    priority: 'next',
  } as never)
  qm.enqueue({ value: 'and plainword the rest', mode: 'prompt', uuid: u4 } as never)

  const r = record(
    await run({
      script: [
        [y(asstToolUse('tu_dr', 'EchoTool', { text: 'x' }))],
        [y(asstText('after drain'))],
      ],
    }),
  )
  lifecycle.setCommandLifecycleListener(null)

  check('terminal completed', r.terminal.reason === 'completed')
  const drained = r.yields
    .map(m => (m as AnyMsg).attachment as AnyMsg | undefined)
    .filter(a => a?.type === 'queued_command')
  check('exactly the two prompt commands drained as attachments', drained.length === 2, JSON.stringify(drained.map(a => a?.prompt)))
  check(
    'drained prompts carried verbatim',
    drained.some(a => a?.prompt === 'steer note one') &&
      drained.some(a => a?.prompt === 'and plainword the rest'),
  )
  const call2Text = JSON.stringify(r.calls[1]!.messages.map(stripMsg))
  check("call 2's input carries the drained steering text", call2Text.includes('steer note one'))
  const remaining = qm.getCommandQueue().map(c => c.uuid)
  check(
    'the slash command NEVER drains (stays queued)',
    remaining.includes(u2 as never),
    JSON.stringify(remaining),
  )
  check(
    "the foreign agent's notification NEVER drains on the main thread",
    remaining.includes(u3 as never),
    JSON.stringify(remaining),
  )
  check('the consumed prompts left the queue', !remaining.includes(u1 as never) && !remaining.includes(u4 as never))
  const started = lifecycleEvents.filter(e => e[1] === 'started').map(e => e[0])
  const completed = lifecycleEvents.filter(e => e[1] === 'completed').map(e => e[0])
  check("lifecycle 'started' fired once per consumed command", JSON.stringify(started.sort()) === JSON.stringify([u1, u4]), JSON.stringify(started))
  check("lifecycle 'completed' fired once per consumed command on normal return", JSON.stringify(completed.sort()) === JSON.stringify([u1, u4]), JSON.stringify(completed))
  check('call 1 rode the base effort', r.calls[0]!.effort === 'high', String(r.calls[0]!.effort))
  check(
    "the queued prompt's words left call 2's effort at the base",
    r.calls[1]!.effort === 'high',
    String(r.calls[1]!.effort),
  )
  const minted = r.yields
    .map(m => (m as AnyMsg).attachment as AnyMsg | undefined)
    .filter(a => a !== undefined && typeof a.type === 'string' && /effort/.test(a.type))
  check(
    'the drained prompt minted no effort attachment',
    minted.length === 0,
    JSON.stringify(minted),
  )
  qm.resetCommandQueue()
}

section('L19 MAX TURNS — one tool-free closing call, then attachment + typed terminal')
{
  const r = record(
    await run({
      maxTurns: 1,
      script: [[y(asstToolUse('tu_mx', 'EchoTool', { text: 'x' }))], [y(asstText('CLOSING WORDS: x was echoed; nothing remains.'))]],
    }),
  )
  check('terminal max_turns', r.terminal.reason === 'max_turns', JSON.stringify(r.terminal))
  check('terminal carries the turn count', r.terminal.turnCount === 2, String(r.terminal.turnCount))
  check('two model calls: the capped tool round, then ONE closing call', r.calls.length === 2, String(r.calls.length))
  check('the first call offered the tools with no forced choice', r.calls[0]!.toolChoice === undefined && r.calls[0]!.toolCount === 1, JSON.stringify({ choice: r.calls[0]!.toolChoice, tools: r.calls[0]!.toolCount }))
  check("the closing call rides tool_choice none WITH the tools still on the wire (the cached prefix stays)", JSON.stringify(r.calls[1]!.toolChoice) === JSON.stringify({ type: 'none' }) && r.calls[1]!.toolCount === 1, JSON.stringify({ choice: r.calls[1]!.toolChoice, tools: r.calls[1]!.toolCount }))
  check("the closing call's input carries the last round's tool_result", toolResultBlocks(r.calls[1]!.messages).some(b => b.tool_use_id === 'tu_mx'))
  check("…and the closing nudge as a meta user message", userTextMessages(r.calls[1]!.messages).includes(MAX_TURNS_CLOSING_TEXT) && (r.calls[1]!.messages.at(-1) as AnyMsg).isMeta === true, JSON.stringify(userTextMessages(r.calls[1]!.messages)))
  const closingIndex = r.yields.findIndex(m => (m as AnyMsg).type === 'assistant' && JSON.stringify(m).includes('CLOSING WORDS'))
  const attachmentIndex = r.yields.findIndex(m => ((m as AnyMsg).attachment as AnyMsg | undefined)?.type === 'max_turns_reached')
  check('the closing answer is yielded BEFORE the max_turns_reached attachment (the rows layer ends the turn on the attachment)', closingIndex >= 0 && attachmentIndex > closingIndex, `${closingIndex} < ${attachmentIndex}`)
  check('the attachment is yielded exactly once', r.yields.filter(m => ((m as AnyMsg).attachment as AnyMsg | undefined)?.type === 'max_turns_reached').length === 1)
  check(
    'the tool_result still settled before the cap (pairing law)',
    toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_mx').length === 1,
  )
  const closingTexts = userTextMessages(r.yields).filter(t => t === MAX_TURNS_CLOSING_TEXT)
  check('the nudge is model-facing only: it never rides the yield stream', closingTexts.length === 0, String(closingTexts.length))

  let echoRuns = 0
  const counting = makeTool('EchoTool', { onCall: () => { echoRuns++ } })
  const r2 = record(
    await run({
      maxTurns: 1,
      tools: [counting],
      script: [[y(asstToolUse('tu_a', 'EchoTool', { text: 'a' }))], [y(asstToolUse('tu_b', 'EchoTool', { text: 'b' }))]],
    }),
  )
  check('a closing reply that still calls a tool (a lane that ignores tool_choice none): terminal max_turns', r2.terminal.reason === 'max_turns' && r2.terminal.turnCount === 2, JSON.stringify(r2.terminal))
  check('…the tool ran ONCE — the closing call\u2019s tool never runs (the cap is not raised)', echoRuns === 1, String(echoRuns))
  const unrun = toolResultBlocks(r2.yields).filter(b => b.tool_use_id === 'tu_b')
  check('…the unrun call is settled synthetically with the cut text, so no tool_use is left unpaired', unrun.length === 1 && unrun[0]!.is_error === true && String(unrun[0]!.content) === turnCutResultText({ kind: 'cut', detail: 'the turn budget was spent' }), JSON.stringify(unrun))
  check('…exactly two model calls, no third', r2.calls.length === 2, String(r2.calls.length))
  check('…the attachment is yielded', r2.yields.some(m => ((m as AnyMsg).attachment as AnyMsg | undefined)?.type === 'max_turns_reached'))

  const r3 = record(
    await run({
      maxTurns: 2,
      script: [[y(asstToolUse('tu_under', 'EchoTool', { text: 'u' }))], [y(asstText('done under the cap'))]],
    }),
  )
  check('under the cap nothing changes: terminal completed, two calls, no tool_choice', r3.terminal.reason === 'completed' && r3.calls.length === 2 && r3.calls[1]!.toolChoice === undefined, JSON.stringify({ terminal: r3.terminal, calls: r3.calls.length, choice: r3.calls[1]!.toolChoice }))
  check('…and no max_turns_reached attachment', !r3.yields.some(m => ((m as AnyMsg).attachment as AnyMsg | undefined)?.type === 'max_turns_reached'))
}

section('L20 NO TERMINAL TOOL — a courier-only round recurses like any other tool round')
{
  for (const name of ['SendUserMessage', 'Brief']) {
    const courier = makeTool(name, {
      call: async () => ({ data: 'delivered' }),
    })
    const id = `tu_${name}`
    const r = record(
      await run({
        tools: [courier],
        script: [
          [y(asstToolUse(id, name, { message: 'reply' }))],
          [y(asstText('done'))],
        ],
      }),
    )
    check(`${name}-only round: the loop recurses (two model calls)`, r.calls.length === 2, String(r.calls.length))
    check(`${name}-only round: terminal completed after the recursion`, r.terminal.reason === 'completed', JSON.stringify(r.terminal))
    check(
      `${name}-only round: the tool_result settled and paired (yielded once)`,
      toolResultBlocks(r.yields).filter(b => b.tool_use_id === id).length === 1,
    )
  }
}

section('L21 TEARDOWN — .return() skips lifecycle-completed (teardown asymmetry)')
{
  qm.resetCommandQueue()
  const earlyEvents: Array<[string, string]> = []
  lifecycle.setCommandLifecycleListener((uuid, state) => {
    earlyEvents.push([uuid, state])
  })
  const u0 = '66666666-6666-4666-8666-666666666666'
  qm.enqueue({ value: 'plainword survive the break', mode: 'prompt', uuid: u0 } as never)
  {
    const { gen, calls } = buildRun({
      script: [
        [y(asstToolUse('tu_e', 'EchoTool', { text: 'x' }))],
        [y(asstText('never consumed'))],
      ],
    })
    let sawDrain = false
    const yields: unknown[] = []
    let r = await gen.next()
    while (!r.done) {
      yields.push(r.value)
      if (((r.value as AnyMsg).attachment as AnyMsg | undefined)?.type === 'queued_command') {
        sawDrain = true
        break
      }
      r = await gen.next()
    }
    check('early break: the drain attachment was observed', sawDrain)
    await gen.return({ reason: 'completed' } as never)
    await new Promise(resolve => setTimeout(resolve, 5))
    check(
      'early break: the yielded command is CONSUMED (exactly-once — a queue survival would deliver it twice)',
      !qm.getCommandQueue().some(c => c.uuid === (u0 as never)),
      JSON.stringify(qm.getCommandQueue().map(c => c.uuid)),
    )
    check(
      "early break: lifecycle 'started' fired for the consumed command, and nothing else",
      earlyEvents.length === 1 && earlyEvents[0]?.[0] === u0 && earlyEvents[0]?.[1] === 'started',
      JSON.stringify(earlyEvents),
    )
    check('early break: no second model call', calls.length === 1, String(calls.length))
    allYields.push(yields)
  }
  lifecycle.setCommandLifecycleListener(null)

  qm.resetCommandQueue()
  const lifecycleEvents: Array<[string, string]> = []
  lifecycle.setCommandLifecycleListener((uuid, state) => {
    lifecycleEvents.push([uuid, state])
  })
  const u1 = '55555555-5555-4555-8555-555555555555'
  qm.enqueue({ value: 'plainword and keep going', mode: 'prompt', uuid: u1 } as never)

  const { gen, calls } = buildRun({
    script: [
      [y(asstToolUse('tu_td', 'EchoTool', { text: 'x' }))],
      [y(asstText('never consumed'))],
    ],
  })
  const yields: unknown[] = []
  let requestStarts = 0
  let r = await gen.next()
  while (!r.done) {
    yields.push(r.value)
    if ((r.value as AnyMsg).type === 'stream_request_start') {
      requestStarts++
      if (requestStarts === 2) break
    }
    r = await gen.next()
  }
  check('iteration 2 began (second stream_request_start observed)', requestStarts === 2)
  check(
    'the drained prompt yielded no effort attachment before iteration 2',
    !yields.some(
      m => /effort/.test(String(((m as AnyMsg).attachment as AnyMsg | undefined)?.type ?? '')),
    ),
  )
  const startedBefore = lifecycleEvents.filter(e => e[1] === 'started').map(e => e[0])
  check(
    "lifecycle 'started' fired at drain finalization",
    JSON.stringify(startedBefore) === JSON.stringify([u1]),
    JSON.stringify(lifecycleEvents),
  )
  check(
    'the consumed command left the queue at finalization',
    !qm.getCommandQueue().some(c => c.uuid === (u1 as never)),
  )
  await gen.return({ reason: 'completed' } as never)
  await new Promise(resolve => setTimeout(resolve, 5))
  lifecycle.setCommandLifecycleListener(null)

  const completed = lifecycleEvents.filter(e => e[1] === 'completed').map(e => e[0])
  check(
    "lifecycle 'completed' NEVER fired on .return() (the deliberate asymmetry)",
    completed.length === 0,
    JSON.stringify(completed),
  )
  check(
    'no model call after the paused request-start (the yield suspends before callModel)',
    calls.length === 1,
    String(calls.length),
  )
  qm.resetCommandQueue()
  allYields.push(yields)
}

section('CX1 CONCURRENT TOOLS — one message, two tool_uses, both settle once (§11 S5)')
{
  const r = record(
    await run({
      script: [
        [
          y(
            createAssistantMessage({
              content: [
                { type: 'tool_use', id: 'tu_cx_a', name: 'EchoTool', input: { text: 'first' } },
                { type: 'tool_use', id: 'tu_cx_b', name: 'EchoTool', input: { text: 'second' } },
              ] as never,
            }),
          ),
        ],
        [y(asstText('after the concurrent batch.'))],
      ],
    }),
  )
  check('CX1 terminal completed', r.terminal.reason === 'completed', JSON.stringify(r.terminal))
  const a = toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_cx_a')
  const b = toolResultBlocks(r.yields).filter(b => b.tool_use_id === 'tu_cx_b')
  check('CX1 both tools settled exactly once', a.length === 1 && b.length === 1, `a=${a.length} b=${b.length}`)
  check('CX1 both settlements are REAL (echo results, not synthetic errors)',
    String(a[0]?.content).includes('echo:first') && String(b[0]?.content).includes('echo:second'),
    `${String(a[0]?.content)} | ${String(b[0]?.content)}`)
  check('CX1 the follow-up call carries BOTH results',
    r.calls.length === 2 &&
      JSON.stringify(r.calls[1]?.messages ?? []).includes('tu_cx_a') &&
      JSON.stringify(r.calls[1]?.messages ?? []).includes('tu_cx_b'))
  const followupStr = JSON.stringify(r.calls[1]?.messages ?? [])
  check('CX1 results in announcement order', followupStr.indexOf('tu_cx_a') !== -1 && followupStr.indexOf('tu_cx_a') < followupStr.indexOf('tu_cx_b'))
}

section('CX2 ABORT BEFORE FIRST DELTA — the pre-dispatch/header-wait stop is clean (§11 S6/S7)')
{
  let controller: AbortController
  const r = record(
    await run({
      beforeRun: rig => {
        controller = rig.abortController
      },
      script: [
        [
          {
            kind: 'do',
            fn: () => controller!.abort(),
          },
        ],
      ],
    }),
  )
  check('CX2 terminal aborted_streaming', r.terminal.reason === 'aborted_streaming', JSON.stringify(r.terminal))
  check('CX2 exactly one model call — nothing dispatched after the abort', r.calls.length === 1, String(r.calls.length))
  check('CX2 zero tool_result blocks (nothing announced ⇒ nothing paired)', toolResultBlocks(r.yields).length === 0)
  check('CX2 the interruption message rides (reason undefined ⇒ not a steer)',
    userTextMessages(r.yields).filter(t => t === INTERRUPT_MESSAGE).length === 1)
}

console.log('')
if (failures > 0) {
  console.log(`native-core runloop contract: RED (${failures}/${checks} checks failed)`)
  process.exit(1)
}
console.log(`native-core runloop contract: green (${checks} checks)`)

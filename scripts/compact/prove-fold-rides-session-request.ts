import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
for (const key of ['MERCURY_HOME', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'MERCURY_EXTRA_BODY', 'MERCURY_EFFORT_LEVEL', 'MERCURY_MAX_OUTPUT_TOKENS', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_SM_COMPACT']) delete process.env[key]
const home = mkdtempSync(join(tmpdir(), 'fold-rides-session-request-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const ROAD_RECORD = mkdtempSync(join(tmpdir(), 'fold-rides-session-request-roads-'))
process.env.MERCURY_WIRE_DUMP = ROAD_RECORD
const foldRoads = (): string[] =>
  readdirSync(ROAD_RECORD)
    .flatMap(name => readFileSync(join(ROAD_RECORD, name), 'utf8').split('\n'))
    .filter(line => line.includes('"kind":"fold"'))
    .map(line => JSON.parse(line) as { seq: number; road: string; outcome: string; detail?: string })
    .sort((a, b) => a.seq - b.seq)
    .map(row => `${row.road}:${row.outcome}${row.detail !== undefined ? ` (${row.detail})` : ''}`)
const lanesAsked: string[] = []
const { startOverflowFixture, OVERFLOW_LANES } = await import('./overflowFixture.ts')
const fixture = await startOverflowFixture()
Object.assign(process.env, fixture.env)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
setIsInteractive(false)
const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { FileStateCache, READ_FILE_STATE_CACHE_SIZE } = await import('../../src/platform/files/fileStateCache.ts')
const { turnDoor: startTurn } = await import('../../src/engine/turnDoor.ts')
const { recordSentRequest } = await import('../../src/crew/agents/forkedAgent.ts')
const { rosterOwnerFromToolUseContext } = await import('../../src/engine/run-owner/resolveOwner.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { foldConversation, shouldRideCacheSharingFork } = await import('../../src/engine/compaction/foldConversation.ts')
const { getSummaryReserveTokens } = await import('../../src/engine/compaction-window/autoFoldWindow.ts')

let failures = 0
let checks = 0
const check = (name: string, ok: boolean, details: unknown = '', changeHint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(details)}${changeHint ? ` | ${changeHint}` : ''}`}`)
}
const foldRequestWhere = 'change how the fold builds its request so it matches the session request: compactConversation (src/engine/compaction/foldConversation.ts) and the summary request in src/engine/compaction/fold/summarise.ts'
const summary = 'Where Work Stands: The synthetic parser accepts quoted commas and its 14 checks passed. Preserve the test command and continue with CLI verification.'
const ENVELOPE_KEYS_OUTSIDE = new Set(['messages', 'input', 'system', 'instructions', 'tools', 'metadata', 'stream', 'stream_options', 'tool_choice', 'prompt_cache_key', 'previous_response_id', 'store', 'user', 'safety_identifier', 'model', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'include', 'cache_control', 'n', 'contents', 'systemInstruction', 'toolConfig', 'max_tokens', 'max_completion_tokens', 'max_output_tokens'])
type Body = Record<string, any>
const posture = (body: Body | undefined): Record<string, unknown> => {
  if (body === undefined) return { absent: true }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(body).sort()) if (!ENVELOPE_KEYS_OUTSIDE.has(key)) out[key] = body[key]
  return out
}
const ceilingOf = (body: Body | undefined): unknown => body === undefined ? undefined : (body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens ?? body.generationConfig?.maxOutputTokens ?? null)
const ceilingFollows = (fold: unknown, session: unknown): boolean => JSON.stringify(fold) === JSON.stringify(session) || (typeof fold === 'number' && typeof session === 'number' && fold <= session && session - fold < 4_000)
const localReserve = (road: { lane: string; model: string }): number | undefined => (road.lane === 'local' ? getSummaryReserveTokens(road.model) : undefined)
const ceilingsNear = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 4_000)
const assistantRows = (body: Body | undefined): Array<{ at: number; row: unknown }> => {
  if (body === undefined) return []
  if (Array.isArray(body.input)) return body.input.map((item: any, at: number) => ({ at, item })).filter(({ item }: any) => item.type === 'reasoning' || (item.type === 'message' && item.role === 'assistant')).map(({ at, item }: any) => ({ at, row: item }))
  return (body.messages ?? []).map((row: any, at: number) => ({ at, row })).filter(({ row }: any) => row.role === 'assistant').map(({ at, row }: any) => ({ at, row: { content: Array.isArray(row.content) ? row.content.filter((block: any) => block.type === 'thinking' || block.type === 'redacted_thinking') : row.content, reasoning_content: row.reasoning_content, reasoning_details: row.reasoning_details, reasoning: row.reasoning } }))
}
const requestCount = (body: Body | undefined): number => Array.isArray(body?.input) ? body!.input.length : Array.isArray(body?.messages) ? body!.messages.length : -1

const roads = [
  ...OVERFLOW_LANES,
  { lane: 'anthropic-adaptive', model: 'claude-fable-5-1', dialect: 'anthropic' as const },
  { lane: 'anthropic-budget', model: 'claude-sonnet-4-5', dialect: 'anthropic' as const },
  { lane: 'openrouter-responses', model: OVERFLOW_LANES.find(road => road.lane === 'openrouter')!.model, dialect: 'responses' as const },
]
const efforts = ['max', 'low', 'xhigh'] as const
const thinkingShapes = [{ type: 'adaptive' }, { type: 'enabled', budgetTokens: 8192 }, { type: 'enabled' }, { type: 'disabled' }] as const

function historyFor(road: { lane: string; model: string }, withRedacted: boolean): any[] {
  const signed = { type: 'thinking', thinking: 'Preserved fixture reasoning.', signature: 'fixture-signature-byte-exact' }
  const redacted = { type: 'redacted_thinking', data: 'fixture-redacted-bytes-exact' }
  const first: any = createAssistantMessage({ content: [signed, ...(withRedacted ? [redacted] : []), { type: 'text', text: 'The parser checks passed.' }] as never })
  first.message.model = road.model
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [{ type: 'summary_text', text: signed.thinking }], encrypted_content: 'fixture-encrypted-byte-exact' }
  const answer = { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', text: 'The parser checks passed.' }] }
  if (road.lane === 'openai') first.apexProviderTurn = { provider: 'openai', model: road.model, items: [reasoning, answer] }
  if (road.lane === 'openrouter-responses') first.openrouterProviderTurn = { model: road.model.slice('openrouter/'.length), items: [reasoning, answer] }
  const second: any = createAssistantMessage({ content: [{ type: 'thinking', thinking: 'Second preserved reasoning.', signature: 'fixture-signature-two' }, { type: 'text', text: 'The CLI run is next.' }] as never })
  second.message.model = road.model
  const reasoning2 = { type: 'reasoning', id: 'rs_fixture_two', summary: [], encrypted_content: 'fixture-encrypted-two' }
  const answer2 = { type: 'message', id: 'msg_fixture_two', role: 'assistant', content: [{ type: 'output_text', text: 'The CLI run is next.' }] }
  if (road.lane === 'openai') second.apexProviderTurn = { provider: 'openai', model: road.model, items: [reasoning2, answer2] }
  if (road.lane === 'openrouter-responses') second.openrouterProviderTurn = { model: road.model.slice('openrouter/'.length), items: [reasoning2, answer2] }
  return [createUserMessage({ content: 'Check the parser.' }), first, createUserMessage({ content: 'Run the CLI next.' }), second, createUserMessage({ content: 'Preserve the result.' })]
}

type Drive = { reference: Body | undefined; fold: Body[]; error: unknown; result: Awaited<ReturnType<typeof foldConversation>> | undefined }
async function drive(road: { lane: string; model: string; dialect: string }, effort: string, thinkingConfig: any, opts: { continued: boolean; redacted: boolean; auto?: boolean; overflow?: boolean; script?: unknown[]; messages?: any[]; threshold?: number }): Promise<Drive> {
  const state = { toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, crewmateNameRegistry: new Map(), mcp: { clients: [], tools: [], commands: [], resources: {} }, effortValue: effort }
  const tools = [ReadTool]
  const messages = opts.messages ?? historyFor(road, opts.redacted)
  const context: any = { abortController: new AbortController(), getAppState: () => state, setAppState: () => {}, messages: opts.messages ?? [], startTurn, readFileState: new FileStateCache(READ_FILE_STATE_CACHE_SIZE, 25 * 1024 * 1024), options: { tools, commands: [], mcpClients: [], engineModel: road.model, maxThinkingTokens: thinkingConfig.budgetTokens ?? 0, thinkingConfig, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [] } } }
  const systemPrompt = asSystemPrompt(['Synthetic fold request proof.'])
  fixture.script([{ text: summary }])
  const referenceAt = fixture.captured.length
  let referenceError: unknown
  try {
    for await (const _ of routedCallModel({ messages, systemPrompt, thinkingConfig, tools, signal: context.abortController.signal, options: { model: road.model, getToolPermissionContext: async () => state.toolPermissionContext, isNonInteractiveSession: true, hasAppendSystemPrompt: false, maxOutputTokensOverride: undefined, querySource: 'main_thread' as never, agents: [], mcpTools: [], effortValue: state.effortValue as never, ownerKey: String(rosterOwnerFromToolUseContext(context)), onWait: () => {}, onStreamActivity: () => {} } })) {}
  } catch (caught) { referenceError = String(caught) }
  const reference = fixture.captured[referenceAt]?.body as Body | undefined
  if (opts.continued) recordSentRequest(String(rosterOwnerFromToolUseContext(context)), messages)
  fixture.script((opts.script ?? [{ text: summary }]) as never)
  const before = fixture.captured.length
  let error: unknown = referenceError
  let result: Awaited<ReturnType<typeof foldConversation>> | undefined
  lanesAsked.push(shouldRideCacheSharingFork(road.model, thinkingConfig) ? 'fork' : 'direct')
  try {
    const overflow = opts.overflow ? { source: 'provider', family: road.lane, shape: 'context-length-exceeded' } : undefined
    result = await foldConversation(messages, context, { systemPrompt, userContext: {}, systemContext: {}, toolUseContext: context, forkContextMessages: messages } as never, opts.auto === true, undefined, opts.auto === true, opts.auto === true ? { isRefold: false, turnsSincePreviousFold: 3, autoFoldThreshold: opts.threshold ?? 150_000 } : undefined, overflow as never)
  } catch (caught) { error = String(caught) }
  const fold = fixture.captured.slice(before).map(request => request.body as Body)
  return { reference, fold, error, result }
}

function compare(label: string, reference: Body | undefined, fold: Body | undefined, messagesRef: any[], expectSameTail: boolean, ownRowsAfter = false, reserve?: number): void {
  check(`${label}: a request was built on both sides`, reference !== undefined && fold !== undefined, { reference: reference !== undefined, fold: fold !== undefined }, foldRequestWhere + ' so it sends a request on the declared wire')
  if (reference === undefined || fold === undefined) return
  const refPosture = posture(reference)
  const foldPosture = posture(fold)
  check(`${label}: every effort and thinking field outside the envelope is the session request's`, JSON.stringify(refPosture) === JSON.stringify(foldPosture), { session: refPosture, fold: foldPosture }, foldRequestWhere + ' (effort and thinking fields)')
  if (reserve !== undefined) check(`${label}: the session's request carries no output ceiling and the fold's carries its own summary reserve`, ceilingOf(reference) === null && ceilingOf(fold) === reserve, { session: ceilingOf(reference), fold: ceilingOf(fold), reserve }, 'on the local road the summary request must carry getSummaryReserveTokens(model) (src/engine/compaction-window/autoFoldWindow.ts) as its output cap: see summarizeDirect in src/engine/compaction/fold/summarise.ts')
  else check(`${label}: the output ceiling is the session request's, or the fit's answer for the fold prompt's few extra tokens (under 4,000 lower, never higher)`, ceilingFollows(ceilingOf(fold), ceilingOf(reference)), { session: ceilingOf(reference), fold: ceilingOf(fold) }, foldRequestWhere + ' (output ceiling)')
  const refRows = assistantRows(reference)
  const foldRows = assistantRows(fold)
  check(`${label}: every preserved thinking block rides byte-identically at its original position`, JSON.stringify(refRows) === JSON.stringify(ownRowsAfter ? foldRows.slice(0, refRows.length) : foldRows), { session: refRows, fold: foldRows }, foldRequestWhere + ' (preserved thinking blocks)')
  if (ownRowsAfter) check(`${label}: the fold's own turn rides after the session's rows, never among them`, foldRows.length > refRows.length && foldRows.slice(refRows.length).every(row => row.at > (refRows.at(-1)?.at ?? -1)), { session: refRows, fold: foldRows }, foldRequestWhere + ' (the fold own turn goes after the session rows)')
  const wire = JSON.stringify(fold)
  const refWire = JSON.stringify(reference)
  const count = (text: string, needle: RegExp): number => (text.match(needle) ?? []).length
  check(`${label}: no preserved block is duplicated or dropped`, count(wire, /fixture-signature-byte-exact/g) === count(refWire, /fixture-signature-byte-exact/g) && count(wire, /fixture-signature-two/g) === count(refWire, /fixture-signature-two/g) && count(wire, /fixture-encrypted-byte-exact/g) === count(refWire, /fixture-encrypted-byte-exact/g) && count(wire, /fixture-redacted-bytes-exact/g) === count(refWire, /fixture-redacted-bytes-exact/g), { fold: wire.match(/fixture-(?:signature|encrypted|redacted)[a-z-]*/g), session: refWire.match(/fixture-(?:signature|encrypted|redacted)[a-z-]*/g) }, foldRequestWhere + ' (no preserved block duplicated or dropped)')
  if (expectSameTail) {
    const rows = (body: Body): unknown[] => Array.isArray(body.input) ? body.input : Array.isArray(body.messages) ? body.messages : Array.isArray(body.contents) ? body.contents : []
    const uncached = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, inner) => (key === 'cache_control' ? undefined : inner)))
    const refRowsAll = uncached(rows(reference)) as unknown[]
    const foldRowsAll = uncached(rows(fold)) as unknown[]
    const lastAssistantAt = refRowsAll.map((row: any, at: number) => (row.role === 'assistant' || row.role === 'model' || row.type === 'reasoning' ? at : -1)).reduce((a, b) => Math.max(a, b), -1)
    check(`${label}: the session's rows through its last assistant row ride byte-identically ahead of the prompt`, lastAssistantAt >= 0 && JSON.stringify(refRowsAll.slice(0, lastAssistantAt + 1)) === JSON.stringify(foldRowsAll.slice(0, lastAssistantAt + 1)) && wire.includes('summary of the conversation') === wire.includes('summary of the conversation'), { lastAssistantAt, session: refRowsAll.slice(0, lastAssistantAt + 1), fold: foldRowsAll.slice(0, lastAssistantAt + 1) }, foldRequestWhere + ' (the session rows ride byte-identically ahead of the prompt)')
  }
  check(`${label}: no per-message effort row`, Array.isArray(fold.messages) ? fold.messages.every((row: any) => row.output_config === undefined) : true, fold.messages, foldRequestWhere + ' (no per-message output_config)')
  void messagesRef
}

try {
  for (const road of roads) {
    for (const effort of efforts) {
      for (const thinkingConfig of thinkingShapes) {
        if (effort !== 'max' && thinkingConfig.type !== 'adaptive') continue
        for (const continued of [false, true]) {
          const label = `${road.lane} · effort ${effort} · thinking ${thinkingConfig.type}${'budgetTokens' in thinkingConfig ? ` ${thinkingConfig.budgetTokens}` : ''} · ${continued ? 'continued' : 'fresh'} history`
          const driven = await drive(road, effort, thinkingConfig, { continued, redacted: road.dialect === 'anthropic' })
          check(`${label}: the fold made one request on its declared wire and settled`, driven.fold.length === 1 && driven.error === undefined && driven.result?.summaryMessages.some(row => String(row.message.content).includes(summary)) === true, { requests: driven.fold.length, error: driven.error }, foldRequestWhere + ' so the fold makes one request and settles')
          compare(label, driven.reference, driven.fold.at(-1), [], true, false, localReserve(road))
        }
      }
    }
  }
  {
    const road = roads.find(r => r.lane === 'anthropic-adaptive')!
    for (const thinkingConfig of [{ type: 'adaptive' }, { type: 'enabled' }] as const) {
      const label = `${road.lane} · thinking ${thinkingConfig.type} · fork spends its turn on a tool call and answers on its tool-free closing turn`
      const driven = await drive(road, 'max', thinkingConfig, { continued: true, redacted: true, script: [{ calls: [{ id: 'toolu_fixture_fork', name: 'Read', args: '{"file_path":"/tmp/x"}' }] }, { text: summary }] })
      check(`${label}: two requests, the fork's then its closing turn — no direct-lane request`, driven.fold.length === 2 && driven.error === undefined, { requests: driven.fold.length, error: driven.error }, 'change summarizeViaCacheSharingFork in src/engine/compaction/foldConversation.ts or the fork turn so the fork and its closing turn are the only two requests')
      compare(`${label} (fork)`, driven.reference, driven.fold[0], [], true)
      compare(`${label} (closing turn)`, driven.reference, driven.fold[1], [], true, true)
      const closing = driven.fold[1] as any
      check(`${label}: the closing turn forbids tool calls and settles the wasted call as spent`, closing?.tool_choice?.type === 'none' && JSON.stringify(closing?.messages ?? []).includes('The turn budget is spent'), { tool_choice: closing?.tool_choice }, 'change the fork closing turn in src/engine/compaction/foldConversation.ts so it sends tool_choice none and settles the spent call')
      check(`${label}: the fork and its closing turn carry one posture`, JSON.stringify(posture(driven.fold[0])) === JSON.stringify(posture(driven.fold[1])) && ceilingsNear(ceilingOf(driven.fold[0]), ceilingOf(driven.fold[1])), { fork: posture(driven.fold[0]), closing: posture(driven.fold[1]), ceilings: [ceilingOf(driven.fold[0]), ceilingOf(driven.fold[1])] }, foldRequestWhere + ' so the fork and its closing turn share one posture')
    }
  }
  {
    const road = roads.find(r => r.lane === 'anthropic-budget')!
    const budget = await drive(road, 'max', { type: 'enabled' }, { continued: true, redacted: false })
    compare(`${road.lane} · thinking enabled with the model's own budget`, budget.reference, budget.fold.at(-1), [], true)
    check(`${road.lane}: the budget_tokens the session carries rides the fold`, budget.reference?.thinking?.budget_tokens !== undefined && JSON.stringify(budget.reference?.thinking) === JSON.stringify(budget.fold.at(-1)?.thinking), { session: budget.reference?.thinking, fold: budget.fold.at(-1)?.thinking }, foldRequestWhere + ' so budget_tokens rides the fold')
  }
  for (const pinned of ['16000', '4096']) {
    process.env.MERCURY_MAX_OUTPUT_TOKENS = pinned
    for (const road of roads.filter(r => ['anthropic-adaptive', 'anthropic-budget', 'anthropic', 'zai', 'moonshot', 'deepseek', 'openai', 'openrouter', 'gemini', 'local', 'xai'].includes(r.lane))) {
      const thinkingConfig = road.lane === 'anthropic-budget' ? { type: 'enabled' } : { type: 'adaptive' }
      const driven = await drive(road, 'max', thinkingConfig, { continued: true, redacted: false })
      compare(`${road.lane} · MERCURY_MAX_OUTPUT_TOKENS=${pinned} · thinking ${thinkingConfig.type}`, driven.reference, driven.fold.at(-1), [], true, false, localReserve(road))
    }
    delete process.env.MERCURY_MAX_OUTPUT_TOKENS
  }
  for (const road of roads.filter(r => ['anthropic-adaptive', 'openai', 'zai', 'gemini'].includes(r.lane))) {
    const manual = await drive(road, 'max', { type: 'adaptive' }, { continued: true, redacted: false })
    const auto = await drive(road, 'max', { type: 'adaptive' }, { continued: true, redacted: false, auto: true })
    const overflow = await drive(road, 'max', { type: 'adaptive' }, { continued: true, redacted: false, auto: true, overflow: true })
    const same = (a: Body | undefined, b: Body | undefined): boolean => JSON.stringify(posture(a)) === JSON.stringify(posture(b)) && ceilingsNear(ceilingOf(a), ceilingOf(b))
    check(`${road.lane}: /compact, the threshold fold and the overflow fold carry one posture`, same(manual.fold.at(-1), auto.fold.at(-1)) && same(auto.fold.at(-1), overflow.fold.at(-1)) && manual.error === undefined && auto.error === undefined && overflow.error === undefined, { manual: posture(manual.fold.at(-1)), auto: posture(auto.fold.at(-1)), overflow: posture(overflow.fold.at(-1)), errors: [manual.error, auto.error, overflow.error] }, foldRequestWhere + ' so the manual, threshold and overflow folds build one posture')
  }
  {
    const { conversationAtThreshold } = await import('./thresholdFixture.ts')
    const { getAutoFoldThreshold, getBlockingLimit } = await import('../../src/engine/compaction/autoFold.ts')
    const { getContextWindowForModel } = await import('../../src/models/facts/capabilities.ts')
    for (const leg of [{ lane: 'anthropic', fixed: 20_000, ratio: 1 }, { lane: 'gemini', fixed: 42_723, ratio: 1.3 }]) {
      const road = roads.find(r => r.lane === leg.lane)!
      const threshold = getAutoFoldThreshold(road.model)
      const built = conversationAtThreshold({ model: road.model, family: leg.lane, resultChars: 24_000, fixed: leg.fixed, ratio: leg.ratio, target: threshold })
      const label = `${road.lane} · real-sized Read results (${built.ids.length} rounds, ${(JSON.stringify(built.messages).length / 1_048_576).toFixed(1)} MB) with a calibrated gauge AT the fold threshold (${built.gauge.toLocaleString('en-US')} of ${getContextWindowForModel(road.model).toLocaleString('en-US')}; blocking limit ${getBlockingLimit(road.model).toLocaleString('en-US')}) · continued history · the threshold fold`
      const driven = await drive(road, 'max', { type: 'adaptive' }, { continued: true, redacted: false, auto: true, messages: built.messages, threshold })
      const wire = JSON.stringify(driven.fold[0] ?? {})
      check(`${label}: the gauge sits at the threshold and the fold made one request on its declared wire and settled`, built.gauge === threshold && driven.fold.length === 1 && driven.error === undefined && driven.result?.summaryMessages.some(row => String(row.message.content).includes(summary)) === true, { gauge: built.gauge, threshold, requests: driven.fold.length, error: driven.error }, foldRequestWhere + ' so a fold at the threshold makes one request and settles')
      check(`${label}: every round's Read and every result's bytes ride, the newest round included, nothing capped`, built.paths.every(path => wire.includes(JSON.stringify(path).slice(1, -1))) && built.results.every(body => wire.includes(JSON.stringify(body).slice(1, -1))) && !wire.includes('characters omitted for the compaction') && !wire.includes('earlier turns folded into this summary'), { newest: wire.includes(built.paths.at(-1) ?? ''), capped: wire.includes('characters omitted for the compaction') }, foldRequestWhere + ' so every Read round and result rides uncapped')
      compare(label, driven.reference, driven.fold.at(-1), [], true)
    }
  }
  {
    const rows = foldRoads()
    const forkFolds = lanesAsked.filter(lane => lane === 'fork').length
    const astray = rows.map((row, at) => ({ row, lane: lanesAsked[at] })).filter(({ row, lane }) => row !== `${lane}:summary`)
    check(
      `the fold's road record reads one row for each of the ${lanesAsked.length} folds, the summary of the lane the model rides — the fork lane itself for the ${forkFolds} folds of a model that rides the cache-sharing fork`,
      rows.length === lanesAsked.length && astray.length === 0 && forkFolds > 0,
      { rows: rows.length, folds: lanesAsked.length, firstAstray: astray.slice(0, 3), change: 'summarizeViaCacheSharingFork (src/engine/compaction/foldConversation.ts) hands a failure of its nested turn to the direct lane, and every comparison above then reads the direct lane\'s request: the context drive builds must let that turn start (startTurn) and carry what runForkedAgent reads' },
    )
  }
  {
    const { runCrewmate } = await import('../../src/tools/crewmate/runCrewmate.ts')
    const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
    const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
    const { getAutoFoldThreshold } = await import('../../src/engine/compaction/autoFold.ts')
    const { setOriginalCwd, setCwdState, switchSession } = await import('../../src/boot/process-state/processState.ts')
    await import('../../src/engine/tasks/tasks.ts')
    setOriginalCwd(home)
    setCwdState(home)
    switchSession('00000000-0000-4000-8000-000000000072' as never)
    const model = roads.find(r => r.lane === 'anthropic-adaptive')!.model
    const contract = { schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }, mode: 'strict' as const, source: 'dispatch' as const }
    const foldAsk = 'Reply with prose only'
    const turns = { seat: 0, fold: 0 }
    fixture.script(request => {
      if (JSON.stringify(request.body).includes(foldAsk)) {
        turns.fold++
        return turns.fold === 1 ? { error: { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Fixture: the fork fold is refused, so the direct fold answers.' } } } } : { text: summary }
      }
      turns.seat++
      if (turns.seat === 1) return { calls: [{ id: 'toolu_seat_refused', name: 'StructuredOutput', args: JSON.stringify({ answer: 7 }) }], usage: { input: getAutoFoldThreshold(model) + 2_000, output: 12 } }
      return turns.seat === 2 ? { calls: [{ id: 'toolu_seat_yield', name: 'StructuredOutput', args: JSON.stringify({ answer: 'settled' }) }] } : { text: 'Settled.' }
    })
    let state = getDefaultAppState()
    const setState = (update: (previous: typeof state) => typeof state): void => { state = update(state) }
    const seatContext = { abortController: new AbortController(), options: { commands: [], tools: [], engineModel: model, thinkingConfig: { type: 'adaptive' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] } }, getAppState: () => state, setAppState: setState, setAppStateForTasks: setState, messages: [], startTurn, readFileState: createFileStateCacheWithSizeLimit(100), setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {} }
    const before = fixture.captured.length
    let seatError: unknown
    try {
      for await (const _ of runCrewmate({ agentDefinition: { agentType: 'mercury-crew', whenToUse: 'a seat that folds mid-run', source: 'projectSettings', getSystemPrompt: () => 'Return the required structured answer.' } as never, promptMessages: [createUserMessage({ content: [{ type: 'text', text: 'Read the parser notes and keep every finding. '.repeat(400) }] as never })], toolUseContext: seatContext as never, canUseTool: (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never, isAsync: true, canShowPermissionPrompts: false, querySource: 'agent:custom:fold-rides-seat' as never, availableTools: [] as never, model, override: { agentId: 'fold-rides-seat' as never }, description: 'a seat that folds mid-run', cwd: home, structuredOutputSpec: contract })) {}
    } catch (caught) { seatError = String(caught) }
    const sent = fixture.captured.slice(before).map(request => request.body as Body)
    const isFold = (body: Body): boolean => JSON.stringify(body).includes(foldAsk)
    const folds = sent.filter(isFold)
    const seat = sent.find(body => !isFold(body))
    const uncached = (value: unknown): string => JSON.stringify(value ?? null, (key, inner) => (key === 'cache_control' ? undefined : inner))
    const strictOf = (body: Body | undefined): unknown => (body?.tools as Array<{ name?: string; strict?: unknown }> | undefined)?.find(tool => tool.name === 'StructuredOutput')?.strict
    const seatRows = JSON.parse(uncached(seat?.messages)) as unknown[] | null
    const ridesAhead = (body: Body | undefined): boolean => {
      const rows = JSON.parse(uncached(body?.messages)) as unknown[] | null
      return seatRows !== null && rows !== null && seatRows.length > 0 && seatRows.every((row, at) => JSON.stringify(row) === JSON.stringify(rows[at]))
    }
    const seatWhere = 'a seat\'s strict StructuredOutput ask rides its context, so every request built from that context sends the same tools: strictTool on toolUseContext.options (childContextOf in src/tools/crewmate/run/setup.ts), read by openCall (src/engine/loop/turn/callRequest.ts) for the seat\'s turns and its fork fold, and by summarizeDirect (src/engine/compaction/fold/summarise.ts) for the direct fold'
    const label = `${model} seat bound to a strict contract, folding mid-run`
    const order = sent.map(body => (isFold(body) ? 'fold' : 'seat'))
    check(`${label}: its request, the fork fold, the direct fold the fork hands over to, then its own requests again, and the seat settles`, seatError === undefined && order[0] === 'seat' && order[1] === 'fold' && order[2] === 'fold' && folds.length === 2 && order.slice(3).length >= 1 && order.slice(3).every(kind => kind === 'seat'), { requests: order, error: seatError }, seatWhere)
    check(`${label}: the seat's own request sends its StructuredOutput with the strict flag`, strictOf(seat) === true, { strict: strictOf(seat) }, seatWhere)
    for (const [at, lane] of ['fork', 'direct'].entries()) {
      check(`${label}: the ${lane} fold sends the seat's tools byte for byte, the strict flag included`, folds[at] !== undefined && uncached(folds[at]?.tools) === uncached(seat?.tools), { seat: strictOf(seat), fold: strictOf(folds[at]) }, seatWhere)
      check(`${label}: the ${lane} fold sends the seat's system byte for byte and its rows ride ahead of the fold prompt`, folds[at] !== undefined && uncached(folds[at]?.system) === uncached(seat?.system) && ridesAhead(folds[at]), { system: uncached(folds[at]?.system) === uncached(seat?.system), rows: ridesAhead(folds[at]) }, foldRequestWhere)
    }
  }
} finally {
  await fixture.close()
  rmSync(home, { recursive: true, force: true })
  rmSync(ROAD_RECORD, { recursive: true, force: true })
}
console.log(`${failures ? 'FAIL' : 'PASS'} fold-rides-session-request: ${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)

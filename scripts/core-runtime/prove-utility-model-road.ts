#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
process.chdir(ROOT)
delete process.env.NODE_ENV
for (const ambient of [
  'ANTHROPIC_API_KEY', 'MERCURY_MODEL', 'MERCURY_OAUTH_TOKEN', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_BARE', 'GOOGLE_API_KEY', 'MERCURY_HOME',
  'MERCURY_THINKING_BINDING', 'MERCURY_DEFAULT_HAIKU_MODEL', 'MERCURY_AGENT_NEEDS_YOU', 'MERCURY_PROMPT_CACHING', 'MERCURY_WIRE_DUMP',
]) {
  delete process.env[ambient]
}
const HOMES = [
  (process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'utility-model-road-home-'))),
  (process.env.MERCURY_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'utility-model-road-daemon-'))),
]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.BROWSER = '/usr/bin/true'
process.env.MERCURY_EFFORT_LEVEL = 'max'
process.env.MERCURY_AGENT_NEEDS_YOU_LLM = '1'

let failures = 0
let checks = 0
const UTILITY_ROAD_FIX = 'fix the utility call road: floorEffort and utilityCallFor in src/models/catalogue/utilityModel.ts pick the seat model and its floor effort, and each site named in the label must call through it'
const LABEL_FIX = 'fix the label word callUtilityModel takes in src/models/roads/anthropic/streamCore.ts (on a local utility model: thinking disabled and 1,024 output tokens; on any other road nothing of its own), the word generateSessionTitle and generateSessionName pass with it, or the off-word buildLocalExtras writes in src/models/roads/openaicompat/compatWire.ts'
const check = (label: string, ok: boolean, detail = '', fix = UTILITY_ROAD_FIX): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}${ok ? '' : ` (${fix})`}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
const j = (v: unknown): string => JSON.stringify(v)
const watchdog = setTimeout(() => {
  console.log('\nTIMEOUT — the utility model road prover exceeded 180s')
  process.exit(1)
}, 180_000)
watchdog.unref?.()

const { startOverflowFixture } = await import('../compact/overflowFixture.ts')
type Captured = Awaited<ReturnType<typeof startOverflowFixture>>['captured'][number]
const SOL_LIST = { models: [{ slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', supported_reasoning_levels: [{ effort: 'none', description: 'none' }, { effort: 'minimal', description: 'minimal' }, { effort: 'low', description: 'low' }, { effort: 'high', description: 'high' }], default_reasoning_level: 'high', visibility: 'list', priority: 1, context_window: 272_000, input_modalities: ['text', 'image'], supported_in_api: true }] }
const probeAnswer = (request: Captured, response: import('node:http').ServerResponse): boolean => {
  if (request.dialect !== 'anthropic' || request.body.stream === true) return false
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ id: 'msg_probe', type: 'message', role: 'assistant', model: request.body.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 7, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }))
  return true
}
const heldTitles: Array<{ path: string; closed: boolean }> = []
let holdTitles = false
const holdTitle = (request: Captured, response: import('node:http').ServerResponse): boolean => {
  if (!holdTitles || !JSON.stringify(request.body).includes('Write a concise title for this coding session')) return false
  const ask = { path: request.path, closed: false }
  response.on('close', () => {
    ask.closed = true
  })
  heldTitles.push(ask)
  return true
}
const fixture = await startOverflowFixture({ openaiModels: SOL_LIST, stream: (request, response) => holdTitle(request, response) || probeAnswer(request, response) })
Object.assign(process.env, fixture.env)

const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { getEngineModel } = await import('../../src/models/catalogue/engineModel.ts')
const { resolveEffortTruth } = await import('../../src/models/effort/effort.ts')
const { generateSessionTitle } = await import('../../src/screen/concourse-model/sessionTitle.ts')
const { generateSessionName } = await import('../../src/commands/rename/generateSessionName.ts')
const { classifyAgentState } = await import('../../src/screen/attention/agentNeedsYou.ts')
const { applyPromptToMarkdown } = await import('../../src/tools/web-fetch/fetchContent.ts')
const { runQuestionHook } = await import('../../src/integrations/event-hook-runners/questionRunner.ts')
const { parseNaturalLanguageDateTime } = await import('../../src/integrations/mcp/dateTimeParser.ts')
const { verifyApiKey } = await import('../../src/models/roads/anthropic/requestParams.ts')
const { countTokensViaHaikuFallback } = await import('../../src/models/facts/tokenEstimation.ts')
const { getDefaultSonnetModel, normalizeModelStringForAPI } = await import('../../src/models/catalogue/engineModel.ts')
const { __resetOpenaiCatalogueForTest } = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const { runCrewmateHook } = await import('../../src/integrations/event-hook-runners/crewmateRunner.ts')
const { hookAnswerSchema } = await import('../../src/integrations/event-hooks/contract.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { turnDoor: startTurn } = await import('../../src/engine/turnDoor.ts')
const { createServer } = await import('node:http')
const { modelThinkingAlwaysOn } = await import('../../src/models/facts/capabilities.ts')
const { z } = await import('zod/v4')

const ROADS = [
  { road: 'anthropic', model: 'claude-fable-5-1', floor: 'low', serves: 'the first-party ladder low … max' },
  { road: 'openai', model: 'gpt-5.6-sol', floor: 'low', serves: 'the live list serves none, minimal, low and high, default high; the floor is low' },
  { road: 'gemini', model: 'gemini-3-pro', floor: undefined, serves: 'no effort control' },
  { road: 'local', model: 'local/fixture-local', floor: undefined, serves: 'no effort control' },
  { road: 'zai', model: 'glm-5.2', floor: 'low', serves: 'GLM-5.2 serves none … max; the floor is low, never none' },
] as const

const wireModelOf = (entry: Captured): string | undefined => {
  if (entry.dialect === 'gemini') return entry.path.match(/\/models\/([^:/]+):/)?.[1]
  return typeof entry.body.model === 'string' ? entry.body.model : undefined
}
const wireEffortOf = (entry: Captured): string | undefined => {
  const body = entry.body as { output_config?: { effort?: string }; reasoning?: { effort?: string }; reasoning_effort?: string; generationConfig?: { thinkingConfig?: { thinkingLevel?: string } } }
  if (entry.dialect === 'anthropic') return body.output_config?.effort
  if (entry.dialect === 'responses') return body.reasoning?.effort
  if (entry.dialect === 'gemini') return body.generationConfig?.thinkingConfig?.thinkingLevel
  return body.reasoning_effort
}
const wireCapOf = (entry: Captured): unknown => {
  const body = entry.body as { max_tokens?: unknown; max_completion_tokens?: unknown; max_output_tokens?: unknown; generationConfig?: { maxOutputTokens?: unknown } }
  return body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens ?? body.generationConfig?.maxOutputTokens
}

const appState = { toolPermissionContext: getEmptyToolPermissionContext() }
const toolUseContext = { agentId: 'utility-road-proof', getAppState: () => appState, setResponseLength: undefined } as never

const hookQuestion = (signal: AbortSignal, model?: string): Promise<unknown> =>
  runQuestionHook({ text: 'Is this fine?', name: 'fixture-hook', event: 'Stop', payloadJson: '{}', answerSchema: z.object({ note: z.string() }), timeoutMs: 30_000, signal, toolUseContext, ...(model !== undefined ? { model } : {}) })
const fallbackReading = (signal: AbortSignal): Promise<string> =>
  applyPromptToMarkdown('what does the page say?', 'PAGE', signal, true, false, { utility: async () => { throw new Error('the slot refused') }, utilityModelId: () => 'local/qwen3.5-2b' })

type Site = { name: string; reply: string; run: (signal: AbortSignal) => Promise<unknown>; landed: (result: unknown) => boolean }
const SITES: Site[] = [
  { name: 'session title', reply: '{"title":"Fix the parser"}', run: signal => generateSessionTitle('The parser drops quoted commas; fix it.', signal), landed: result => result === 'Fix the parser' },
  { name: 'needs-you classifier', reply: '{"state":"working","detail":"editing the parser"}', run: signal => classifyAgentState([], 'Editing the parser now and running the checks again', signal), landed: result => (result as { source?: string } | null)?.source === 'llm' },
  { name: 'WebFetch page reading', reply: 'The page says the parser accepts quoted commas.', run: signal => applyPromptToMarkdown('what does the page say?', 'PAGE', signal, true, false), landed: result => typeof result === 'string' && result.includes('[Model reading of the extracted page') && result.includes('accepts quoted commas') },
  { name: 'hook question', reply: '{"note":"fine"}', run: signal => hookQuestion(signal), landed: result => (result as { kind?: string }).kind === 'answered' },
  { name: 'WebFetch fallback leg (the slot refused; the seat is the second road at its own floor)', reply: 'The second road read the page.', run: fallbackReading, landed: result => typeof result === 'string' && result.includes('[Model reading of the extracted page') && result.includes('second road read') },
  { name: 'session rename', reply: '{"name":"fix-parser-commas"}', run: signal => generateSessionName([createUserMessage({ content: 'Fix the parser commas' })] as never, signal), landed: result => result === 'fix-parser-commas' },
  { name: 'date parser', reply: '2026-11-07', run: signal => parseNaturalLanguageDateTime('tomorrow', 'date', signal), landed: result => (result as { success?: boolean }).success === true },
]

const crewmateContext = (): unknown => {
  let state: Record<string, unknown> = { ...(getDefaultAppState() as unknown as Record<string, unknown>), effortValue: 'max', toolPermissionContext: getEmptyToolPermissionContext() }
  return {
    abortController: new AbortController(),
    options: { commands: [], tools: [], engineModel: 'claude-fable-5-1', thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] } },
    getAppState: () => state,
    setAppState: (next: (prev: never) => never): void => { state = next(state as never) as unknown as Record<string, unknown> },
    messages: [],
    startTurn,
    readFileState: createFileStateCacheWithSizeLimit(100),
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    agentId: undefined,
  }
}

const laneServer = async (models: unknown, wireModel: string, reply: () => string = () => '{"note":"fine"}'): Promise<{ requests: Array<Record<string, unknown>>; base: string; close: () => Promise<void> }> => {
  const requests: Array<Record<string, unknown>> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET' && path.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(models))
        return
      }
      if (req.method === 'POST' && path.endsWith('/chat/completions')) {
        try { requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) } catch { requests.push({}) }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const usage = { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 }
        res.end([
          `data: ${JSON.stringify({ id: 'chatcmpl-lane', object: 'chat.completion.chunk', created: 0, model: wireModel, choices: [{ index: 0, delta: { role: 'assistant', content: reply() }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: 'chatcmpl-lane', object: 'chat.completion.chunk', created: 0, model: wireModel, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\n`,
          'data: [DONE]\n\n',
        ].join(''))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { requests, base: `http://127.0.0.1:${port}`, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}
const meliousLane = await laneServer({ data: [{ id: 'orion-2', _meta: { type: 'chat', reasoning_type: 'reasoning', reasoning_effort: 'medium', capabilities: { reasoning: true, function_calling: true }, context_length: 128_000, max_output_tokens: 8_192 } }] }, 'orion-2')
const openrouterLane = await laneServer({ data: [{ id: 'fixture/thinker', name: 'Fixture Thinker', context_length: 128_000, supported_parameters: ['reasoning', 'tools'], reasoning: { supported_efforts: ['low', 'medium', 'high'], default_effort: 'medium' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, top_provider: { max_completion_tokens: 8_192 } }] }, 'fixture/thinker')
process.env.MERCURY_MELIOUS_API_BASE = `${meliousLane.base}/v1`
process.env.MERCURY_OPENROUTER_API_BASE = `${openrouterLane.base}/api/v1`
process.env.MELIOUS_API_KEY = 'fixture-melious-key'

section('the cold list: a GPT utility call and a GPT-named hook carry the floor before any list is cached (the list default is high, the dial max)')
{
  __resetOpenaiCatalogueForTest()
  process.env.MERCURY_MODEL = 'gpt-5.6-sol'
  const from = fixture.captured.length
  fixture.script(() => ({ text: '{"title":"Fix the parser"}' }))
  const title = await generateSessionTitle('The parser drops quoted commas; fix it.', new AbortController().signal)
  const first = fixture.captured.slice(from)
  check('cold list · session title: one request on the responses wire, the answer landed', first.length === 1 && first[0]?.dialect === 'responses' && title === 'Fix the parser', j({ title, requests: first.map(entry => `${entry.dialect} ${entry.path}`) }))
  check('cold list · session title: names the seat (gpt-5.6-sol) at low, the floor derived from the admitted list, not its default high', first[0] !== undefined && wireModelOf(first[0]) === 'gpt-5.6-sol' && wireEffortOf(first[0]) === 'low', j({ model: first[0] && wireModelOf(first[0]), effort: first[0] && wireEffortOf(first[0]) }))
  __resetOpenaiCatalogueForTest()
  process.env.MERCURY_MODEL = 'claude-fable-5-1'
  const hookFrom = fixture.captured.length
  fixture.script(() => ({ text: '{"note":"fine"}' }))
  const answered = await hookQuestion(new AbortController().signal, 'gpt-5.6-sol')
  const second = fixture.captured.slice(hookFrom)
  check('cold list · a hook naming gpt-5.6-sol on an Anthropic seat: one request on the responses wire, answered', second.length === 1 && second[0]?.dialect === 'responses' && (answered as { kind?: string }).kind === 'answered', j({ answered, requests: second.map(entry => `${entry.dialect} ${entry.path}`) }))
  check('cold list · the named model rides at low, the floor derived from the admitted list', second[0] !== undefined && wireModelOf(second[0]) === 'gpt-5.6-sol' && wireEffortOf(second[0]) === 'low', j({ model: second[0] && wireModelOf(second[0]), effort: second[0] && wireEffortOf(second[0]) }))
  __resetOpenaiCatalogueForTest()
  const crewFrom = fixture.captured.length
  fixture.script(() => ({ text: 'looked, nothing to say' }))
  const crewEnd = await runCrewmateHook({ text: 'Check the parser.', name: 'fixture-crewmate', event: 'turn.answer', payloadJson: '{}', answerSchema: hookAnswerSchema('turn.answer'), timeoutMs: 30_000, signal: new AbortController().signal, model: 'gpt-5.6-sol', toolUseContext: crewmateContext() as never })
  const crew = fixture.captured.slice(crewFrom)
  check('cold list · a crewmate hook naming gpt-5.6-sol on an Anthropic seat: its first request is on the responses wire', crew.length >= 1 && crew[0]?.dialect === 'responses', j({ end: crewEnd, requests: crew.map(entry => `${entry.dialect} ${entry.path}`) }))
  check('cold list · the crewmate hook rides the named model at low (the list read before the floor was noted as the child\'s own word)', crew[0] !== undefined && wireModelOf(crew[0]) === 'gpt-5.6-sol' && wireEffortOf(crew[0]) === 'low', j({ model: crew[0] && wireModelOf(crew[0]), effort: crew[0] && wireEffortOf(crew[0]) }))
}

section('the cold compat list: a question hook naming a list-only Melious model on an Anthropic seat rides low, not the row\'s default')
{
  process.env.MERCURY_MODEL = 'claude-fable-5-1'
  const before = meliousLane.requests.length
  const answered = await hookQuestion(new AbortController().signal, 'melious/orion-2')
  const request = meliousLane.requests[before]
  check('cold compat · the hook answered through one request on the Melious chat wire', (answered as { kind?: string }).kind === 'answered' && meliousLane.requests.length === before + 1, j({ answered, requests: meliousLane.requests.length - before }))
  check('cold compat · the request names orion-2 at reasoning_effort low (the floor; the admitted row serves none too, and its default is medium)', request?.model === 'orion-2' && request.reasoning_effort === 'low', j({ model: request?.model, reasoning_effort: request?.reasoning_effort }))
}

section('the cold OpenRouter list: a question hook naming an openrouter/ reasoning model on an Anthropic seat reads the list first and rides low (the row default is medium)')
{
  process.env.MERCURY_MODEL = 'claude-fable-5-1'
  const before = openrouterLane.requests.length
  const answered = await hookQuestion(new AbortController().signal, 'openrouter/fixture/thinker')
  const request = openrouterLane.requests[before] as { model?: string; reasoning?: { effort?: string } } | undefined
  check('cold openrouter · the hook answered through one request on the OpenRouter chat wire', (answered as { kind?: string }).kind === 'answered' && openrouterLane.requests.length === before + 1, j({ answered, requests: openrouterLane.requests.length - before }))
  check('cold openrouter · the request names fixture/thinker at reasoning.effort low (the lowest word the listed row serves, read before the floor was computed)', request?.model === 'fixture/thinker' && request.reasoning?.effort === 'low', j({ model: request?.model, reasoning: request?.reasoning }))
}

for (const { road, model, floor, serves } of ROADS) {
  section(`${road}: the main seat is ${model}; every utility call rides it ${floor === undefined ? 'with no effort word' : `at the floor, ${floor}`} (${serves})`)
  process.env.MERCURY_MODEL = model
  check(`${road}: the engine model is ${model}`, getEngineModel() === model, getEngineModel())
  const referenceAt = fixture.captured.length
  fixture.script(() => ({ text: 'the turn' }))
  const control = new AbortController()
  const turn = routedCallModel({
    messages: [createUserMessage({ content: 'the turn' })] as never,
    systemPrompt: asSystemPrompt(['fixture system prompt']),
    thinkingConfig: { type: 'disabled' },
    tools: [] as never,
    signal: control.signal,
    options: { model, querySource: 'sdk', agents: [], isNonInteractiveSession: true, hasAppendSystemPrompt: false, mcpTools: [], enablePromptCaching: false, async getToolPermissionContext() { return getEmptyToolPermissionContext() } } as never,
  })
  for await (const _ of turn) {}
  const reference = fixture.captured[referenceAt]
  check(`${road}: the main seat's own turn reached its wire`, reference !== undefined && fixture.captured.length === referenceAt + 1, j(fixture.captured.slice(referenceAt).map(entry => entry.path)))
  if (reference === undefined) continue
  const seatModel = wireModelOf(reference)
  const seatEffort = wireEffortOf(reference)
  const lowest: string | undefined = floor
  console.log(`  the seat's wire: ${reference.dialect} ${reference.path} model=${seatModel} effort=${seatEffort ?? 'none'}; the floor: ${lowest ?? 'none (no effort control)'}; the ladder words the road selects from: ${j(resolveEffortTruth(model, undefined).selectable)}`)
  check(`${road}: the seat's wire names its model`, typeof seatModel === 'string' && seatModel !== '', j(reference.body))
  if (lowest !== undefined) check(`${road}: the session dial (max) rides the turn above the floor, so a utility call at the floor is told apart`, seatEffort !== undefined && seatEffort !== lowest, j({ seatEffort, lowest }))
  const caps = new Map<string, unknown>()
  for (const site of SITES) {
    const from = fixture.captured.length
    fixture.script(() => ({ text: site.reply }))
    let result: unknown
    let thrown: unknown
    try {
      result = await site.run(new AbortController().signal)
    } catch (error) {
      thrown = error
    }
    const requests = fixture.captured.slice(from)
    const request = requests[0]
    check(`${road} · ${site.name}: one request on the seat's wire`, requests.length === 1 && request?.dialect === reference.dialect, j({ thrown: thrown === undefined ? undefined : String(thrown), requests: requests.map(entry => `${entry.dialect} ${entry.path}`) }))
    check(`${road} · ${site.name}: the answer landed`, site.landed(result), j({ result, thrown: thrown === undefined ? undefined : String(thrown) }))
    if (request === undefined) continue
    check(`${road} · ${site.name}: requests the main seat's model (${seatModel})`, wireModelOf(request) === seatModel, j({ requested: wireModelOf(request), seat: seatModel }))
    if (site.name === 'hook question') check(`${road} · ${site.name}: the answer shape rides the wire without a $schema meta-reference`, !JSON.stringify(request.body).includes('"$schema"'), JSON.stringify(request.body).slice(0, 300))
    check(`${road} · ${site.name}: at the floor (${lowest ?? 'none'})`, wireEffortOf(request) === lowest, j({ requested: wireEffortOf(request) ?? null, lowest: lowest ?? null, seat: seatEffort ?? null }))
    caps.set(site.name, wireCapOf(request))
  }
  const titleCap = caps.get('session title')
  const renameCap = caps.get('session rename')
  const dateCap = caps.get('date parser')
  if (road === 'local') check('local · the session title and the session rename each carry max_tokens 1024; the seat\'s own turn and the date parser carry no cap', titleCap === 1024 && renameCap === 1024 && wireCapOf(reference) === undefined && dateCap === undefined, j({ title: titleCap, rename: renameCap, turn: wireCapOf(reference), date: dateCap }), LABEL_FIX)
  else check(`${road} · the session title and the session rename carry the cap the date parser carries, none of their own`, titleCap === dateCap && renameCap === dateCap, j({ title: titleCap, rename: renameCap, date: dateCap }), LABEL_FIX)
}

section('the two Anthropic-wire probes: the seat\'s model at its floor on an Anthropic seat, the Sonnet family default at its floor elsewhere, the count endpoint off-road null')
{
  type ProbeBody = { model?: string; max_tokens?: number; thinking?: { type?: string }; output_config?: { effort?: string }; stream?: boolean }
  const probeOf = (from: number): ProbeBody | undefined => fixture.captured.slice(from).find(entry => entry.dialect === 'anthropic')?.body as ProbeBody | undefined
  const thinkingOff = (probe: ProbeBody | undefined): boolean => probe !== undefined && typeof probe.model === 'string' && (probe.thinking === undefined ? modelThinkingAlwaysOn(probe.model) : probe.thinking.type === 'disabled')
  process.env.MERCURY_MODEL = 'claude-fable-5-1'
  let from = fixture.captured.length
  const keyVerdict = await verifyApiKey('fixture-key-not-real', false).catch((error: unknown) => `threw ${String(error)}`)
  let probe = probeOf(from)
  check('anthropic seat · the key probe names the seat at max_tokens 1, thinking off (or absent on an always-on family), effort low', keyVerdict === true && probe?.model === 'claude-fable-5-1' && probe.max_tokens === 1 && thinkingOff(probe) && probe.output_config?.effort === 'low', j({ keyVerdict, probe }))
  from = fixture.captured.length
  const counted = await countTokensViaHaikuFallback([{ role: 'user', content: 'hello there' }] as never, [])
  probe = probeOf(from)
  check('anthropic seat · the count create probe names the seat at max_tokens 1, thinking off (or absent on an always-on family), effort low, and counts', counted === 7 && probe?.model === 'claude-fable-5-1' && probe.max_tokens === 1 && thinkingOff(probe) && probe.output_config?.effort === 'low', j({ counted, probe }))
  from = fixture.captured.length
  const history = [{ role: 'user', content: 'Say OK.' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'A short plan.', signature: 'fixture-signature' }, { type: 'text', text: 'OK' }] }, { role: 'user', content: 'Continue.' }]
  await countTokensViaHaikuFallback(history as never, [])
  probe = probeOf(from)
  check('anthropic seat · a history with thinking keeps the thinking requirement and the floor', probe?.model === 'claude-fable-5-1' && probe.thinking?.type !== 'disabled' && probe.output_config?.effort === 'low', j(probe))
  process.env.MERCURY_MODEL = 'gpt-5.6-sol'
  from = fixture.captured.length
  const sonnet = normalizeModelStringForAPI(getDefaultSonnetModel())
  const offRoadKey = await verifyApiKey('fixture-key-not-real', false).catch((error: unknown) => `threw ${String(error)}`)
  probe = probeOf(from)
  check(`openai seat · the key probe names the Sonnet family default (${sonnet}) at its floor`, offRoadKey === true && probe?.model === sonnet && probe.max_tokens === 1 && thinkingOff(probe) && probe.output_config?.effort === 'low', j({ offRoadKey, probe }))
  from = fixture.captured.length
  const offRoad = await countTokensViaHaikuFallback([{ role: 'user', content: 'hello there' }] as never, [])
  check('openai seat · the count create probe answers null off its road and sends nothing', offRoad === null && fixture.captured.length === from, j({ offRoad, sent: fixture.captured.length - from }))
}

section('the helper: the main seat\'s model at low, read directly')
{
  const helper = await import('../../src/models/catalogue/utilityModel.ts').catch((error: unknown) => ({ error }))
  check('src/models/facts/utilityModel.ts exists and loads', !('error' in helper), 'error' in helper ? String(helper.error) : '')
  if (!('error' in helper)) {
    const exported = helper as Record<string, unknown>
    const names = Object.keys(exported).filter(name => typeof exported[name] === 'function')
    check('the helper exports a function', names.length > 0, j(Object.keys(exported)))
    console.log(`  exports: ${names.join(', ')}`)
  }
}

section('a label on a llama.cpp seat: the title and the name /rename makes go with thinking off under 1,024 tokens; the checks that judge and the date parser still go at low')
{
  const { refreshLocalDiscovery } = await import('../../src/models/roads/local/localDiscovery.ts')
  const { judgeWithModel } = await import('../../src/sessions/mission/goalJudge.ts')
  const { compileGoal } = await import('../../src/sessions/mission/goal.ts')
  let reply = ''
  const llama = await laneServer({ object: 'list', data: [{ id: 'fixture-thinker', object: 'model', owned_by: 'llamacpp', meta: { n_ctx_train: 32_768 } }] }, 'fixture-thinker', () => reply)
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `llamacpp=${llama.base}`
  await refreshLocalDiscovery({ force: true })
  process.env.MERCURY_MODEL = 'local/fixture-thinker'
  const sent = async (answer: string, run: (signal: AbortSignal) => Promise<unknown>): Promise<{ result: unknown; wire: string }> => {
    const from = llama.requests.length
    reply = answer
    const result = await run(new AbortController().signal).catch((error: unknown) => `threw ${String(error)}`)
    return { result, wire: j(llama.requests.slice(from).map(body => ({ model: body.model, reasoning_effort: body.reasoning_effort, max_tokens: body.max_tokens }))) }
  }
  const QUIET = j([{ model: 'fixture-thinker', reasoning_effort: 'none', max_tokens: 1024 }])
  const LOW = j([{ model: 'fixture-thinker', reasoning_effort: 'low' }])
  const title = await sent('{"title":"Fix the parser"}', signal => generateSessionTitle('The parser drops quoted commas; fix it.', signal))
  check('label · llama.cpp seat · session title: one request, reasoning_effort none under max_tokens 1024, and the title landed', title.wire === QUIET && title.result === 'Fix the parser', j(title), LABEL_FIX)
  const rename = await sent('{"name":"fix-parser-commas"}', signal => generateSessionName([createUserMessage({ content: 'Fix the parser commas' })] as never, signal))
  check('label · llama.cpp seat · session rename: the same quiet and the same cap, and the name landed', rename.wire === QUIET && rename.result === 'fix-parser-commas', j(rename), LABEL_FIX)
  const needsYou = await sent('{"state":"working","detail":"editing the parser"}', signal => classifyAgentState([], 'Editing the parser now and running the checks again', signal))
  check('label · llama.cpp seat · the needs-you check is no label: reasoning_effort low, no cap, the verdict the model\'s', needsYou.wire === LOW && (needsYou.result as { source?: string } | null)?.source === 'llm', j(needsYou), LABEL_FIX)
  const judged = await sent('{"verdict":"not yet","reason":"the suite is red"}', signal => judgeWithModel(compileGoal('the parser suite is green'), { closing: 'still red', claimedMet: false, asksOperator: false, toolCalls: 0, toolNames: [], verification: null, checks: 0 }, signal))
  check('label · llama.cpp seat · the goal judge is no label: reasoning_effort low, no cap, the verdict the model\'s', judged.wire === LOW && (judged.result as { reason?: string } | null)?.reason === 'the suite is red', j(judged), LABEL_FIX)
  const dated = await sent('2026-11-07', signal => parseNaturalLanguageDateTime('tomorrow', 'date', signal))
  check('label · llama.cpp seat · the date parser is no label: reasoning_effort low, no cap, the date parsed', dated.wire === LOW && (dated.result as { success?: boolean }).success === true, j(dated), LABEL_FIX)
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  await refreshLocalDiscovery({ force: true })
  await llama.close()
}

section('the title mint: a local seat\'s ask gives its server to the turn, is asked again at the turn\'s end and is closed by /exit; a hosted seat\'s ask is left alone')
{
  const MINT_FIX = 'fix startSessionTitleMintWatch in src/screen/concourse-model/sessionTitleMint.ts (the gate on the turn, the close at a turn\'s start, the ask again at its end) or the close leaveNoteAtExit makes in src/commands/exit/ExitHandoff.tsx'
  const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
  const { releaseFocusedSessionConnector, setFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
  const { workerTranscriptPath } = await import('../../src/screen/concourse-model/workerTranscript.ts')
  const { startSessionTitleMintWatch } = await import('../../src/screen/concourse-model/sessionTitleMint.ts')
  const { leaveNoteAtExit } = await import('../../src/commands/exit/ExitHandoff.tsx')
  const { encodeSeedTranscript } = await import('../lib/seedTranscript.ts')
  const { untilAsync } = await import('../lib/untilAsync.ts')
  const TICK_MS = 20
  const work = mkdtempSync(join(tmpdir(), 'utility-model-road-mint-'))
  HOMES.push(work)
  let inFlight = true
  let turnReads = 0
  const hearers = new Set<() => void>()
  const turn = (on: boolean): void => {
    inFlight = on
    for (const hear of [...hearers]) hear()
  }
  setFocusedSessionConnector({
    ...noSessionConnector(),
    turnActive: () => {
      turnReads++
      return inFlight
    },
    subscribeLive: (hear: () => void) => {
      hearers.add(hear)
      return () => hearers.delete(hear)
    },
    live: () => undefined,
    status: () => undefined,
    tail: () => undefined,
    leave: async () => ({ note: 'skipped' }),
  } as never)
  const watch = (model: string, name: string): ReturnType<typeof startSessionTitleMintWatch> => {
    process.env.MERCURY_MODEL = model
    heldTitles.length = 0
    turnReads = 0
    const sessionId = `00000000-cccc-4000-8000-${name.padStart(12, '0')}`
    const recordsDir = join(work, name)
    mkdirSync(recordsDir)
    writeFileSync(join(recordsDir, 'concourse-workers.json'), `${JSON.stringify({ version: 1, workers: { 'concourse-w1': { schema: 1, runnerId: 'concourse-w1', sessionId, workspaceId: work, isolation: 'exclusive', modelKey: 'fable', spawnedAt: Date.now(), lastLiveAt: Date.now(), pid: process.pid } } })}\n`)
    const row = (n: number, type: 'user' | 'assistant', text: string): Record<string, unknown> => ({
      isSidechain: false,
      entrypoint: 'cli',
      cwd: work,
      sessionId,
      version: '1.0.0',
      gitBranch: 'main',
      parentUuid: null,
      uuid: `00000000-0000-4000-8000-00000000000${n}`,
      timestamp: new Date().toISOString(),
      type,
      message: type === 'user' ? { role: 'user', content: text } : { id: `msg_${n}`, type: 'message', role: 'assistant', model: 'fixture', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
    })
    const transcript = workerTranscriptPath({ sessionId, workspaceId: work })
    mkdirSync(dirname(transcript), { recursive: true })
    writeFileSync(transcript, encodeSeedTranscript([row(1, 'user', 'mend the parser'), row(2, 'assistant', 'Reading it.'), row(3, 'assistant', 'Mended.')] as never, sessionId))
    return startSessionTitleMintWatch({ recordsDir, tickMs: TICK_MS })
  }
  const arrives = (count: number): Promise<boolean> => untilAsync(() => heldTitles.length >= count, 10_000, TICK_MS)
  const closes = (at: number, ms = 10_000): Promise<boolean> => untilAsync(() => heldTitles[at]?.closed === true, ms, TICK_MS)
  holdTitles = true

  const hosted = watch('glm-5.2', 'hosted')
  check('title mint · a hosted seat: the title is asked on the seat\'s own road while a turn is in flight', (await arrives(1)) && heldTitles[0]!.path.startsWith('/zai/'), j(heldTitles), MINT_FIX)
  turn(true)
  check('title mint · a hosted seat: a turn\'s start leaves that ask open', !(await closes(0, 20 * TICK_MS)), j(heldTitles), MINT_FIX)
  hosted.dispose()
  await closes(0)

  const local = watch('local/fixture-local', 'local')
  check('title mint · a local seat: no title is asked while a turn is in flight, through four sweeps', (await untilAsync(() => turnReads >= 4, 10_000, TICK_MS)) && heldTitles.length === 0, j({ turnReads, asks: heldTitles }), MINT_FIX)
  turn(false)
  check('title mint · a local seat: the turn ends and the title is asked of the seat\'s own server', (await arrives(1)) && heldTitles[0]!.path === '/v1/chat/completions', j(heldTitles), MINT_FIX)
  const before = turnReads
  turn(true)
  check('title mint · a local seat: a turn starts and the ask is closed at the server', await closes(0), j(heldTitles), MINT_FIX)
  check('title mint · a local seat: the closed ask is held back like one not yet sent (the next sweep reads the turn again and asks nothing)', (await untilAsync(() => turnReads >= before + 3, 10_000, TICK_MS)) && heldTitles.length === 1, j({ readsSinceTheTurnStarted: turnReads - before, asks: heldTitles.length }), MINT_FIX)
  turn(false)
  check('title mint · a local seat: that turn ends and the title is asked again, not 15 minutes later', await arrives(2), j(heldTitles), MINT_FIX)
  await leaveNoteAtExit(new AbortController().signal)
  check('title mint · a local seat: /exit closes the ask before the handoff note', await closes(1), j(heldTitles), MINT_FIX)
  check('title mint · a local seat: after /exit\'s close the title is not asked again', !(await untilAsync(() => heldTitles.length > 2, 20 * TICK_MS, TICK_MS)), j(heldTitles), MINT_FIX)
  local.dispose()
  holdTitles = false
  releaseFocusedSessionConnector()
}
await fixture.close()
await meliousLane.close()
await openrouterLane.close()
for (const home of HOMES) rmSync(home, { recursive: true, force: true })
console.log(`\nprove-utility-model-road: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)

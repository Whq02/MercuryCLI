import { proofHome } from '../lib/hermetic.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { createServer } from 'node:http'
import { renderTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import type { Message } from '../../src/engine/message-shapes/message.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const arm = process.argv.at(-1)!
for (const name of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|MERCURY_)/.test(name) && !['MERCURY_CONFIG_DIR', 'MERCURY_CREDENTIAL_STORE'].includes(name)) delete process.env[name]
}
process.env.MERCURY_CONFIG_DIR = proofHome
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.BROWSER = '/usr/bin/true'
if (arm === 'subscription') {
  writeFileSync(join(proofHome, '.credentials.json'), JSON.stringify({ claudeAiOauth: {
    accessToken: 'fixture-subscriber', refreshToken: null, expiresAt: Date.now() + 3_600_000,
    scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x',
  } }))
} else {
  process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
}

const SUMMARY_ONE = '  Use Euclid.\n1071 = 2*462 + 147\r\n\tGCD → 21 ✓ é "quoted" \\ back  '
const SUMMARY_TWO = 'The lookup agrees: 21.'
const INTERRUPTED = 'This part of the response was interrupted before it finished.'
const SIGNED = ['EosnCkYICxIMMb3LzNrMu-one==', 'Es8CCkYICxIM-two==', 'EqMBCkYICxIM-three==', 'EpQBCkYICxIM-four==', 'ErUBCkYICxIM-five==']
const REFUSAL = 'thinking.adaptive.display: Extra inputs are not permitted'
const OPUS = 'claude-opus-5-5'
const RIDERS = ['side_question', 'prompt_suggestion', 'compact', 'session_memory', 'web_search_tool', 'eval_completion', 'hook_agent', 'verification_agent']

type Step = { turn: ScriptedTurn; summary: string; signature: string }
const STEPS: Record<'lookup' | 'answer' | 'again' | 'more' | 'other', Step> = {
  lookup: { turn: { kind: 'tool_use', name: 'Lookup', id: 'toolu_lookup', input: { value: 'gcd' } }, summary: SUMMARY_ONE, signature: SIGNED[0]! },
  answer: { turn: { kind: 'text', text: 'The answer is 21.' }, summary: SUMMARY_TWO, signature: SIGNED[1]! },
  again: { turn: { kind: 'text', text: 'Still 21.' }, summary: INTERRUPTED, signature: SIGNED[2]! },
  more: { turn: { kind: 'text', text: 'And 21 again.' }, summary: SUMMARY_TWO, signature: SIGNED[3]! },
  other: { turn: { kind: 'text', text: 'OK' }, summary: SUMMARY_TWO, signature: SIGNED[4]! },
}
function stepOf(messages: Array<{ role?: string; content?: unknown }>): Step {
  const last = JSON.stringify(messages.findLast(message => message.role === 'user')?.content ?? '')
  if (last.includes('"tool_result"')) return STEPS.answer
  if (last.includes('Use Lookup')) return STEPS.lookup
  if (last.includes('Say it again')) return STEPS.again
  if (last.includes('once more')) return STEPS.more
  return STEPS.other
}
let served = 0
const owed = arm === 'other-400' ? ['messages.0.content: Input should be a valid list'] : arm === 'refused-twice' ? [REFUSAL, REFUSAL] : []
const standIn = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    if (req.url?.startsWith('/v1/messages/count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
    if (!req.url?.startsWith('/v1/messages')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string; thinking?: Thinking; messages?: Array<{ role?: string; content?: unknown }> }
    const summarized = body.thinking?.display === 'summarized'
    const refusal = owed.length > 0 ? owed.shift() : (arm === 'refused' || arm === 'refused-rider') && summarized ? REFUSAL : undefined
    if (refusal !== undefined) {
      return void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: refusal } }))
    }
    const step = stepOf(body.messages ?? [])
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(renderTurn({ ...step.turn, thinking: summarized ? step.summary : '', signature: step.signature, model: body.model } as ScriptedTurn, ++served))
  })
})
await new Promise<void>(resolve => standIn.listen(0, '127.0.0.1', resolve))
const STAND_IN = `http://127.0.0.1:${(standIn.address() as { port: number }).port}`

type Thinking = { type?: string; display?: string; block_binding?: unknown; budget_tokens?: number }
type Sent = { firstParty: boolean; auth: 'x-api-key' | 'bearer' | 'none'; betas: string[]; model: string; thinking: Thinking | null; rest: string; blocks: string[] }
const sent: Sent[] = []
const leftTheMachine: string[] = []
const nativeFetch = globalThis.fetch
const BLOCK = /\{"type":"thinking","thinking":"(?:[^"\\]|\\.)*","signature":"[^"]*"[^{}]*\}/g
const standInFetch: typeof fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  const firstParty = url.host === 'api.anthropic.com'
  if (!firstParty && url.origin !== STAND_IN) {
    leftTheMachine.push(url.host)
    return Promise.reject(new Error(`the proof lets no request leave the machine: ${url.host}`))
  }
  if (url.pathname === '/v1/messages' && typeof init?.body === 'string') {
    const raw = init.body
    const body = JSON.parse(raw) as { model?: string; thinking?: Thinking }
    const headers = new Headers(init.headers)
    const { thinking, ...rest } = body
    sent.push({
      firstParty,
      auth: headers.has('x-api-key') ? 'x-api-key' : (headers.get('authorization') ?? '').startsWith('Bearer ') ? 'bearer' : 'none',
      betas: (headers.get('anthropic-beta') ?? '').split(',').filter(Boolean),
      model: body.model ?? '',
      thinking: thinking ?? null,
      rest: JSON.stringify({ ...rest, thinking: thinking === undefined ? undefined : { ...thinking, display: undefined } }),
      blocks: raw.match(BLOCK) ?? [],
    })
  }
  return nativeFetch(new URL(`${url.pathname}${url.search}`, STAND_IN), init)
}
globalThis.fetch = standInFetch
process.env.MERCURY_ANTHROPIC_OAUTH_BASE = STAND_IN

let failed = ''
const out: Record<string, unknown> = { arm }
try {
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  enableConfigs()
  const state = await import('../../src/boot/process-state/processState.ts')
  state.setIsInteractive(false)
  const { asSessionId } = await import('../../src/sessions/transcripts/ids.ts')
  state.switchSession(asSessionId('33333333-3333-4333-8333-333333333333'))
  const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
  const { turnDoor } = await import('../../src/engine/turnDoor.ts')
  const { productionDeps } = await import('../../src/engine/turn-entry/turnLoopDeps.ts')
  const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
  const { createContentReplacementState } = await import('../../src/engine/tool-dispatch/toolResultStorage.ts')
  const { buildTool, getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { isClaudeAISubscriber } = await import('../../src/models/sign-in/credentials/auth.ts')
  const caps = (await import('../../src/models/facts/capabilities.ts')) as unknown as { modelThinkingDisplayDefaultsOmitted?: (model: string) => boolean }
  const { tokenCountWithEstimation } = await import('../../src/engine/context-window/contextTokenCount.ts')
  const { roughTokenCountEstimationForMessages } = await import('../../src/engine/context-window/roughTokenEstimation.ts')
  const React = (await import('react')).default
  const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.tsx')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { AssistantThinkingMessage } = await import('../../src/screen/messages/AssistantThinkingMessage.tsx')
  const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '')
  const paint = async (param: unknown, props: Record<string, unknown> = {}): Promise<string> =>
    stripAnsi(await renderToAnsiString(React.createElement(AppStateProvider as never, { initialState: getDefaultAppState() } as never, React.createElement(AssistantThinkingMessage, { param, ...props } as never)), 100)).trim()

  out.subscriber = isClaudeAISubscriber()
  const setSwitch = (value: string | undefined): void => {
    if (value === undefined) delete process.env.MERCURY_THINKING_DISPLAY
    else process.env.MERCURY_THINKING_DISPLAY = value
  }
  const ask = async (model: string, reads: { thinking?: 'adaptive' | 'disabled' | 'enabled'; source?: string; display?: string; base?: string } = {}): Promise<Sent & { failed: string | null }> => {
    const from = sent.length
    setSwitch(reads.display)
    if (reads.base !== undefined) process.env.ANTHROPIC_BASE_URL = reads.base
    let refused: string | null = null
    try {
      for await (const event of routedCallModel({
        messages: [createUserMessage({ content: 'Say OK.' })],
        systemPrompt: asSystemPrompt(['You answer in one word.']),
        thinkingConfig: reads.thinking === 'enabled' ? { type: 'enabled', budgetTokens: 2048 } : { type: reads.thinking ?? 'adaptive' },
        tools: [], signal: new AbortController().signal,
        options: {
          model, querySource: reads.source ?? 'sdk', isNonInteractiveSession: true,
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          agents: [], mcpTools: [], hasAppendSystemPrompt: false, enablePromptCaching: true,
          effortValue: 'high', fetchOverride: standInFetch,
        },
      } as never)) {
        if (event.type === 'assistant' && event.isApiErrorMessage) refused = JSON.stringify(event.message.content).slice(0, 300)
      }
    } finally {
      setSwitch(undefined)
      if (reads.base !== undefined) delete process.env.ANTHROPIC_BASE_URL
    }
    const request = sent[from]
    return { ...(request ?? { firstParty: false, auth: 'none', betas: [], model: '', thinking: null, rest: '', blocks: [] }), failed: request === undefined ? 'no request reached the stand-in' : refused }
  }

  const lookup = buildTool({
    name: 'Lookup',
    inputSchema: z.object({ value: z.string() }),
    description: async () => 'Lookup: a fixture tool',
    prompt: async () => 'Lookup: a fixture tool taking value',
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    call: async () => ({ data: 'gcd(1071, 462) = 21' }),
    mapToolResultToToolResultBlockParam: (output: string, toolUseID: string) => ({ tool_use_id: toolUseID, type: 'tool_result' as const, content: output }),
  } as never)
  let appState: Record<string, unknown> = { ...(getDefaultAppState() as unknown as Record<string, unknown>), effortValue: 'high' }
  const ctx: Record<string, unknown> = {
    abortController: new AbortController(),
    options: {
      commands: [], tools: [lookup], engineModel: OPUS, thinkingConfig: { type: 'adaptive' }, mcpClients: [], mcpResources: {},
      isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    getAppState: () => appState,
    setAppState: (f: (prev: never) => never): void => { appState = f(appState as never) as unknown as Record<string, unknown> },
    messages: [],
    readFileState: createFileStateCacheWithSizeLimit(100),
    contentReplacementState: createContentReplacementState(),
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    agentId: undefined,
  }
  type Row = Record<string, unknown> & { type?: string }
  type Turn = { requests: Sent[]; threw: string | null; thinking: Array<{ thinking: string; signature: string }>; said: string[]; notes: string[]; errors: string[]; gauge: number; estimate: number }
  const allow = async (_tool: unknown, input: Record<string, unknown>) => ({ behavior: 'allow', updatedInput: input, decisionReason: { type: 'other', reason: 'rig' } }) as never
  let history: Message[] = []
  const turn = async (words: string, display?: string, source = 'sdk'): Promise<Turn> => {
    const from = sent.length
    setSwitch(display)
    history = [...history, createUserMessage({ content: words }) as Message]
    ctx.abortController = new AbortController()
    ctx.messages = history
    const rows: Row[] = []
    let threw: string | null = null
    try {
      const run = turnDoor({
        messages: history as never, systemPrompt: ['fixture system prompt'] as never, userContext: {}, systemContext: {},
        canUseTool: allow as never, toolUseContext: ctx as never, querySource: source as never, deps: productionDeps(),
      })
      for (let step = await run.next(); !step.done; step = await run.next()) rows.push(step.value as Row)
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error)
    } finally {
      setSwitch(undefined)
    }
    await new Promise(resolve => setTimeout(resolve, 5))
    history = source === 'sdk' ? [...history, ...(rows.filter(row => row.type === 'user' || row.type === 'assistant' || row.type === 'attachment' || row.type === 'system') as unknown as Message[])] : history.slice(0, -1)
    const blocks = rows.filter(row => row.type === 'assistant' && row.isApiErrorMessage !== true).flatMap(row => ((row.message as { content?: Array<Record<string, unknown>> }).content ?? []))
    return {
      requests: sent.slice(from),
      threw,
      thinking: blocks.filter(block => block.type === 'thinking').map(block => ({ thinking: String(block.thinking), signature: String(block.signature) })),
      said: blocks.filter(block => block.type === 'text').map(block => String(block.text)),
      notes: rows.filter(row => row.type === 'system').map(row => `${String(row.subtype)}/${String(row.level)}: ${String(row.content)}`),
      errors: rows.filter(row => row.type === 'assistant' && row.isApiErrorMessage === true).map(row => JSON.stringify((row.message as { content?: unknown }).content).slice(0, 300)),
      gauge: tokenCountWithEstimation(history, OPUS),
      estimate: roughTokenCountEstimationForMessages(history, OPUS),
    }
  }

  if (arm === 'key' || arm === 'subscription') {
    const models = ['claude-fable-5-2', 'claude-mythos-5-2', 'claude-fable-5-1', 'claude-mythos-5-1', 'claude-fable-5', 'claude-mythos-5', OPUS, 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-haiku-5-5']
    const shapes: Record<string, unknown> = {}
    for (const model of arm === 'key' ? models : [OPUS, 'claude-fable-5-2']) shapes[model] = await ask(model)
    out.shapes = shapes
  }
  if (arm === 'key') {
    out.older = { 'claude-opus-4-6': await ask('claude-opus-4-6'), 'claude-sonnet-4-6': await ask('claude-sonnet-4-6'), 'claude-haiku-4-5': await ask('claude-haiku-4-5', { thinking: 'enabled' }) }
    out.predicate = ['claude-opus-5-5[1m]', 'claude-opus-4-6', 'claude-opus-5-7', 'openrouter/anthropic/claude-opus-5-5'].map(model => [model, caps.modelThinkingDisplayDefaultsOmitted?.(model) ?? null])
    out.off = await ask(OPUS, { display: 'off' })
    out.updates = await ask(OPUS, { display: 'updates' })
    out.updatesOnOpus5 = await ask('claude-opus-5', { display: 'updates' })
    out.unknownValue = await ask(OPUS, { display: 'summarised' })
    out.thinkingOff = await ask(OPUS, { thinking: 'disabled' })
    out.betweenTools = await ask('claude-sonnet-5-5', { thinking: 'disabled' })
    out.crewmate = await ask(OPUS, { source: 'agent:custom' })
    const riders: Record<string, { asked: unknown; off: unknown }> = {}
    for (const source of RIDERS) riders[source] = { asked: (await ask(OPUS, { source })).thinking, off: (await ask(OPUS, { source, display: 'off' })).thinking }
    out.riders = riders
    out.gateway = await ask(OPUS, { base: STAND_IN })
    out.gatewayAsked = await ask(OPUS, { base: STAND_IN, display: 'summarized' })
    out.gatewayUpdates = await ask(OPUS, { base: STAND_IN, display: 'updates' })
  }
  if (arm === 'key') {
    const wrote = (model: string, thinking: string): Message[] => [{ type: 'assistant', uuid: '00000000-0000-4000-a000-000000000001', timestamp: '2026-12-05T00:00:00.000Z', message: { id: 'msg_wrote', type: 'message', role: 'assistant', model, content: [{ type: 'thinking', thinking, signature: SIGNED[0] }, { type: 'text', text: 'done', citations: [] }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } } as unknown as Message]
    out.weights = {
      shown: roughTokenCountEstimationForMessages(wrote(OPUS, SUMMARY_ONE), OPUS),
      hidden: roughTokenCountEstimationForMessages(wrote(OPUS, ''), OPUS),
      older: roughTokenCountEstimationForMessages(wrote('claude-opus-4-6', SUMMARY_ONE), 'claude-opus-4-6'),
      olderEmpty: roughTokenCountEstimationForMessages(wrote('claude-opus-4-6', ''), 'claude-opus-4-6'),
    }
    const first = await turn('What is the greatest common divisor of 1071 and 462? Use Lookup.')
    const block = first.thinking[0] ?? { thinking: '', signature: '' }
    out.first = first
    out.painted = {
      folded: await paint({ type: 'thinking', ...block }),
      open: await paint({ type: 'thinking', ...block }, { isTranscriptMode: true }),
      interrupted: await paint({ type: 'thinking', thinking: INTERRUPTED, signature: SIGNED[2] }, { isTranscriptMode: true }),
      empty: await paint({ type: 'thinking', thinking: '', signature: SIGNED[4] }),
    }
    out.hiddenTurn = await turn('Say it again.', 'off')
    out.shownAgain = await turn('And once more.')
  }
  if (arm === 'hidden') {
    out.first = await turn('What is the greatest common divisor of 1071 and 462? Use Lookup.', 'off')
    out.hiddenTurn = await turn('Say it again.', 'off')
    out.shownAgain = await turn('And once more.', 'off')
  }
  if (arm === 'subscription') out.first = await turn('What is the greatest common divisor of 1071 and 462? Use Lookup.')
  if (arm === 'refused-rider') {
    out.first = await turn('Say it again.', undefined, 'side_question')
    out.second = await turn('And once more.')
  }
  if (arm === 'refused' || arm === 'refused-twice' || arm === 'other-400') {
    out.first = await turn('What is the greatest common divisor of 1071 and 462? Use Lookup.')
    out.second = await turn('Say it again.')
  }
} catch (error) {
  failed = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
}
standIn.closeAllConnections()
await new Promise<void>(resolve => standIn.close(() => resolve()))
removeScratch(proofHome)
console.log(`CAPTURE ${JSON.stringify({ ...out, leftTheMachine, failed, summaries: [SUMMARY_ONE, SUMMARY_TWO, INTERRUPTED], signed: SIGNED, refusal: REFUSAL })}`)
process.exit(failed === '' ? 0 : 1)

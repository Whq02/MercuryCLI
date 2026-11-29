#!/usr/bin/env bun
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'openai-system-text-slot-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
process.env.OPENAI_API_KEY = 'fixture-openai-key'
for (const key of ['MERCURY_HOME', 'MERCURY_AUTH_SCOPE_DIR', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE', 'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_WIRE_DUMP', 'MERCURY_MODEL']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let failures = 0
let checks = 0
const HINT = 'the slot is chosen by openaiSystemText in src/models/roads/openai/openaiSystemText.ts (its table: account kind and the first GPT release that takes a developer message), the two texts are split by renderOpenaiSystemText in src/engine/system-prompt/behaviourContract.ts, and the message is placed by buildOpenaiResponsesRequest in src/models/roads/openai/responsesBridge.ts'
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail ? `${detail} — ` : ''}${HINT}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)

type Body = { model?: string; instructions?: string; input?: Array<Record<string, unknown>>; tools?: unknown[]; prompt_cache_key?: string; previous_response_id?: string }
type Sent = { url: string; raw: string; body: Body }
const sent: Sent[] = []
const MODEL_IDS = ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.2-astra-2026-11-05', 'gpt-7', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-astra-2026-05-01', 'gpt-5.5', 'gpt-5.4', 'chatgpt-6.2-latest']
const MODELS_BODY = { models: MODEL_IDS.map((slug, index) => ({ slug, display_name: slug, supported_reasoning_levels: ['low', 'medium', 'high'], default_reasoning_level: 'medium', visibility: 'list', supported_in_api: true, priority: index + 1, context_window: 400_000, input_modalities: ['text', 'image'] })) }
const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`
let replies = 0
const replyEvents = (): unknown[] => {
  replies += 1
  return [
    { type: 'response.created', response: { id: `resp_${replies}` } },
    { type: 'response.output_text.delta', delta: `answer ${replies}` },
    { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${replies}` }] } },
    { type: 'response.completed', response: { id: `resp_${replies}`, usage: { input_tokens: 100, output_tokens: 3, input_tokens_details: { cached_tokens: 0 } } } },
  ]
}
globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
  const address = String(url)
  if (address.includes('/models')) return new Response(JSON.stringify(MODELS_BODY), { status: 200, headers: { 'content-type': 'application/json' } })
  if (address.endsWith('/responses')) {
    const raw = typeof init?.body === 'string' ? init.body : ''
    sent.push({ url: address, raw, body: JSON.parse(raw) as Body })
    return new Response(replyEvents().map(sse).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  throw new Error(`the fixture serves no ${address}`)
}) as unknown as typeof fetch

const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
setIsInteractive(false)
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { openaiCallModel } = await import('../../src/models/roads/openai/openaiCallModel.ts')
const { __resetOpenaiCatalogueForTest } = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const { _resetOpenaiSocketRoadForTest } = await import('../../src/models/roads/openai/openaiSocketTransport.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { composeSystemPrompt } = await import('../../src/engine/system-prompt/composer.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { estimateRequestTokens } = await import('../../src/engine/context-window/roughTokenEstimation.ts')
type Message = import('../../src/engine/message-shapes/message.ts').Message

const HEAD = 'Working directory: /fixture'
const LAW = 'THE CONSTITUTION. Stable law for every session of the fixture.'
const MEMORY = '# Memory\nA session-class section.'
const HARNESS = '# Harness map\nAnother session-class section.'
const CONTRACT = 'The closing contract.'
const TAIL = 'gitStatus: (clean)\ngitRules: commit only when asked.'
const mcp = (words: string): string => `# MCP server instructions\n${words}`
function systemPrompt(opts: { memory?: string; mcp?: string | null; tail?: string | null } = {}): string[] {
  const composed = composeSystemPrompt({
    staticSections: [HEAD, LAW],
    dynamicBoundary: [],
    dynamicSpecs: [{ name: 'memory', cacheBreak: false }, { name: 'mcp_instructions', cacheBreak: true }, { name: 'harness_map', cacheBreak: false }],
    dynamicResolved: [opts.memory ?? MEMORY, opts.mcp === undefined ? mcp('one server') : opts.mcp, HARNESS],
    wrapperSections: [{ name: 'mercury-contract', text: CONTRACT }],
    modeSections: [],
    antiSycSections: [],
  })
  return opts.tail === null ? composed : [...composed, opts.tail ?? TAIL]
}
const reusable = (memory = MEMORY): string => [HEAD, LAW, memory, HARNESS, CONTRACT].join('\n\n')
const whole = (mcpWords = 'one server'): string => [HEAD, LAW, MEMORY, mcp(mcpWords), HARNESS, CONTRACT, TAIL].join('\n\n')
const developerItem = (text: string): string => JSON.stringify({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] })

async function send(model: string, messages: Message[], prompt: string[], ownerKey: string): Promise<{ request: Sent | undefined; minted: Message[]; errors: string[]; count: number }> {
  const before = sent.length
  const minted: Message[] = []
  const errors: string[] = []
  for await (const item of openaiCallModel({
    messages,
    systemPrompt: prompt,
    thinkingConfig: { type: 'adaptive' },
    tools: [],
    signal: new AbortController().signal,
    options: { getToolPermissionContext: async () => getEmptyToolPermissionContext(), model, isNonInteractiveSession: true, querySource: 'main_thread', agents: [], hasAppendSystemPrompt: false, mcpTools: [], hasPendingMcpServers: false, effortValue: 'medium', ownerKey },
  } as never)) {
    const row = item as { type?: string; isApiErrorMessage?: boolean; message?: { content?: unknown } }
    if (row.type !== 'assistant') continue
    if (row.isApiErrorMessage) errors.push(JSON.stringify(row.message?.content).slice(0, 240))
    else minted.push(item as Message)
  }
  return { request: sent[before], minted, errors, count: sent.length - before }
}
async function chain(model: string, prompts: string[][], ownerKey: string): Promise<{ requests: Sent[]; errors: string[] }> {
  __resetOpenaiCatalogueForTest()
  const requests: Sent[] = []
  const errors: string[] = []
  let messages: Message[] = [createUserMessage({ content: 'turn 1' }) as Message]
  for (const [index, prompt] of prompts.entries()) {
    const step = await send(model, messages, prompt, ownerKey)
    errors.push(...step.errors)
    if (step.count !== 1) errors.push(`${step.count} requests for one turn`)
    if (step.request !== undefined) requests.push(step.request)
    messages = [...messages, ...step.minted, createUserMessage({ content: `turn ${index + 2}` }) as Message]
  }
  return { requests, errors }
}
const firstItem = (request: Sent | undefined): string => JSON.stringify(request?.body.input?.[0] ?? null)
const classic = (request: Sent | undefined, text: string): boolean => request?.body.instructions === text && request.body.input?.[0]?.role === 'user' && !request.raw.includes('"role":"developer"')
const throughInput = (request: Sent): string => `${request.raw.slice(0, request.raw.indexOf('"input":['))}"input":[${JSON.stringify(request.body.input ?? []).slice(1, -1)}`
const setTransport = (value: 'websocket' | undefined): void => {
  writeFileSync(join(home, 'settings.json'), JSON.stringify(value === undefined ? {} : { routing: { openai: { transport: value } } }))
  resetSettingsCache()
}

try {
  setTransport(undefined)

  section('1 · gpt-6.2-astra, an API key, api.openai.com: the reusable text is the first input item and instructions holds the turn text alone')
  {
    const steady = systemPrompt()
    const { requests, errors } = await chain('gpt-6.2-astra', [steady, steady, systemPrompt({ mcp: mcp('two servers') })], 'slot-http')
    const [first, second, third] = requests
    check('three turns, three requests, each to api.openai.com, none refused', requests.length === 3 && errors.length === 0 && requests.every(r => r.url === 'https://api.openai.com/v1/responses'), `${requests.length} requests; ${errors.join(' | ')}`)
    check('request 1: the first input item is a developer message holding the stable and session sections, in their order, and nothing else', firstItem(first) === developerItem(reusable()), firstItem(first).slice(0, 200))
    check('request 1: instructions holds the turn sections alone (the MCP section, then the context tail) and no copy of the reusable text', first?.body.instructions === [mcp('one server'), TAIL].join('\n\n'), JSON.stringify(first?.body.instructions)?.slice(0, 200))
    check('request 1: every section the model read on the old shape is still sent, once', first !== undefined && [HEAD, LAW, MEMORY, mcp('one server'), HARNESS, CONTRACT, TAIL].every(text => first.raw.split(JSON.stringify(text).slice(1, -1)).length === 2))
    check('request 1: the user turn follows the developer message', first?.body.input?.length === 2 && first.body.input[1]?.role === 'user')
    check('request 2: the body through the last input item of request 1 is unchanged byte for byte', first !== undefined && second !== undefined && second.raw.startsWith(throughInput(first)), second?.raw.slice(0, 160))
    check('request 3 (its MCP section changed): the body through the last input item of request 2 is still unchanged byte for byte', second !== undefined && third !== undefined && third.raw.startsWith(throughInput(second).replace(JSON.stringify(second.body.instructions), JSON.stringify(third.body.instructions))) && firstItem(third) === firstItem(first))
    check('request 3: the changed turn text is what instructions carries, and nothing in input moved for it', third?.body.instructions === [mcp('two servers'), TAIL].join('\n\n') && JSON.stringify(third.body.input?.slice(0, second?.body.input?.length)) === JSON.stringify(second?.body.input))
    check('the cache key is one value across the three requests', first?.body.prompt_cache_key !== undefined && second?.body.prompt_cache_key === first.body.prompt_cache_key && third?.body.prompt_cache_key === first.body.prompt_cache_key)
    const old = estimateRequestTokens({ instructions: whole(), input: [] }, 'gpt-6.2-astra')
    const kept = estimateRequestTokens({ instructions: first?.body.instructions ?? '', input: [] }, 'gpt-6.2-astra')
    console.log(`  [INFO] system text the provider bills uncached on every request of this fixture: ${old} tokens on the old shape, ${kept} on this one (${old - kept} moved into the cached prefix)`)
    const moved = first === undefined ? Number.NaN : estimateRequestTokens(first.body, 'gpt-6.2-astra') - estimateRequestTokens({ ...first.body, instructions: whole(), input: first.body.input?.slice(1) }, 'gpt-6.2-astra')
    check('the estimator counts the developer message: the request weighs what it weighed, less the one paragraph break that joined the two texts', moved === 0 || moved === -1, `${moved} tokens apart`)
  }

  section('2 · the shapes the function can emit')
  {
    const bare = await chain('gpt-6.2-sol', [systemPrompt({ mcp: null, tail: null })], 'slot-empty-turn')
    check('no turn text (no MCP section, no context tail): the developer message stands and the body has no instructions key', bare.errors.length === 0 && firstItem(bare.requests[0]) === developerItem(reusable()) && bare.requests[0] !== undefined && !('instructions' in bare.requests[0].body), JSON.stringify(Object.keys(bare.requests[0]?.body ?? {})))
    const rewritten = await chain('gpt-6.2-sol', [systemPrompt({ memory: '# Memory\nRewritten by a compaction.' })], 'slot-rewritten')
    check('a system text a compaction rewrote: the same shape with the new text in the developer message', firstItem(rewritten.requests[0]) === developerItem(reusable('# Memory\nRewritten by a compaction.')) && rewritten.requests[0]?.body.instructions === [mcp('one server'), TAIL].join('\n\n'))
    const crew = ['You are a crewmate of the fixture.', 'Environment: a scratch folder.', TAIL]
    const crewmate = await chain('gpt-6.2-sol', [crew, crew], 'slot-crewmate')
    check('a crewmate (segments the composer never registered): its whole text is the developer message, identical on its second request, and no instructions key rides', firstItem(crewmate.requests[0]) === developerItem(crew.join('\n\n')) && firstItem(crewmate.requests[1]) === firstItem(crewmate.requests[0]) && crewmate.requests.every(r => !('instructions' in r.body)), firstItem(crewmate.requests[0]).slice(0, 200))
  }

  section('3 · the reader of "GPT-6.2 or later" fails toward the old shape')
  {
    for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra[served]', 'gpt-6.2-astra-2026-11-05', 'gpt-7']) {
      const { requests, errors } = await chain(model, [systemPrompt()], `slot-reader-${model}`)
      check(`${model}: the developer message`, errors.length === 0 && firstItem(requests[0]) === developerItem(reusable()) && requests[0]?.body.instructions === [mcp('one server'), TAIL].join('\n\n'), `${errors.join(' | ')} ${firstItem(requests[0]).slice(0, 120)}`)
    }
    for (const model of ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-astra-2026-05-01', 'gpt-5.5', 'gpt-5.4', 'chatgpt-6.2-latest']) {
      const { requests, errors } = await chain(model, [systemPrompt()], `slot-reader-${model}`)
      check(`${model}: the old shape (the whole text in instructions, no developer message)`, errors.length === 0 && classic(requests[0], whole()), `${errors.join(' | ')} ${JSON.stringify(requests[0]?.body.instructions)?.slice(0, 120)}`)
    }
  }

  section('4 · another base keeps the old shape')
  {
    process.env.MERCURY_OPENAI_API_BASE = 'https://gateway.example.test/v1'
    const gateway = await chain('gpt-6.2-astra', [systemPrompt()], 'slot-gateway')
    delete process.env.MERCURY_OPENAI_API_BASE
    check('gpt-6.2-astra through a gateway base: the whole text in instructions, no developer message', gateway.errors.length === 0 && gateway.requests[0]?.url === 'https://gateway.example.test/v1/responses' && classic(gateway.requests[0], whole()), `${gateway.errors.join(' | ')} ${gateway.requests[0]?.url}`)
  }

  section('5 · the socket road reads the same request: the developer message is sent once and stays in the chain')
  {
    const frames: Body[] = []
    setTransport('websocket')
    _resetOpenaiSocketRoadForTest(() => {
      const handlers = new Map<string, Array<(payload?: unknown) => void>>()
      const emit = (event: string, payload?: unknown): void => { for (const handler of handlers.get(event) ?? []) handler(payload) }
      setTimeout(() => emit('open'), 0)
      return {
        readyState: 1,
        on(event: string, handler: (payload?: unknown) => void): void { handlers.set(event, [...(handlers.get(event) ?? []), handler]) },
        send(data: string): void {
          frames.push(JSON.parse(data) as Body)
          const events = replyEvents()
          setTimeout(() => { for (const event of events) emit('message', { data: JSON.stringify(event) }) }, 0)
        },
        close(): void { emit('close', { code: 1000 }) },
      }
    })
    const steady = systemPrompt()
    __resetOpenaiCatalogueForTest()
    let messages: Message[] = [createUserMessage({ content: 'turn 1' }) as Message]
    const errors: string[] = []
    const overHttp = sent.length
    for (let turn = 1; turn <= 3; turn++) {
      const step = await send('gpt-6.2-astra', messages, steady, 'slot-socket')
      errors.push(...step.errors)
      messages = [...messages, ...step.minted, createUserMessage({ content: `turn ${turn + 1}` }) as Message]
    }
    _resetOpenaiSocketRoadForTest()
    setTransport(undefined)
    check('three turns ride three frames on the socket and none falls back to HTTP', frames.length === 3 && errors.length === 0 && sent.length === overHttp, `${frames.length} frames, ${sent.length - overHttp} over HTTP; ${errors.join(' | ')}`)
    check('frame 1: the developer message leads the input and instructions holds the turn text', JSON.stringify(frames[0]?.input?.[0] ?? null) === developerItem(reusable()) && frames[0]?.instructions === [mcp('one server'), TAIL].join('\n\n') && frames[0].previous_response_id === undefined)
    check('frames 2 and 3 chain from the response before and send only the new items: no developer message again, the turn text on each', frames.slice(1).every((frame, index) => frame.previous_response_id === `resp_${replies - 2 + index}` && frame.input?.length === 1 && frame.input[0]?.role === 'user' && frame.instructions === frames[0]?.instructions), JSON.stringify(frames.slice(1).map(frame => ({ prev: frame.previous_response_id, input: frame.input?.map(item => item.role ?? item.type) }))))
  }

  section('6 · the ChatGPT subscription keeps the old shape')
  {
    delete process.env.OPENAI_API_KEY
    const now = Date.now()
    writeFileSync(join(home, '.openai-auth.json'), `${JSON.stringify({ version: 1, tokens: { idToken: 'fixture-id', accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accountId: 'fixture-account', planType: 'pro', accessTokenExpiresAtMs: now + 86_400_000 }, lastRefreshMs: now, preferredSource: 'chatgpt-subscription' })}\n`, { mode: 0o600 })
    const subscription = await chain('gpt-6.2-astra', [systemPrompt()], 'slot-subscription')
    check('gpt-6.2-astra on the subscription backend: the whole text in instructions, no developer message', subscription.errors.length === 0 && subscription.requests[0]?.url === 'https://chatgpt.com/backend-api/codex/responses' && classic(subscription.requests[0], whole()), `${subscription.errors.join(' | ')} ${subscription.requests[0]?.url}`)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} openai-system-text-slot: ${checks - failures} of ${checks}`)
process.exit(failures === 0 ? 0 : 1)

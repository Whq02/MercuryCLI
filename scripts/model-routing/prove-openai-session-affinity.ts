#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'openai-session-affinity-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
process.env.OPENAI_API_KEY = 'fixture-openai-key'
for (const key of ['MERCURY_HOME', 'MERCURY_AUTH_SCOPE_DIR', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE', 'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_WIRE_DUMP', 'MERCURY_MODEL']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let failures = 0
let checks = 0
const HINT = 'the header is made by openaiConversationHeaders in src/models/roads/openai/openaiConversation.ts (the account kind that takes it, the first-party base, the digest of the session and the seat) and laid on the request by openAttemptEvents in src/models/roads/openai/call-model/attemptEvents.ts'
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail ? `${detail} — ` : ''}${HINT}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)

type Sent = { url: string; headers: Record<string, string>; raw: string }
const sent: Sent[] = []
const MODELS_BODY = { models: ['gpt-6.2-astra', 'gpt-5.6-terra'].map((slug, index) => ({ slug, display_name: slug, supported_reasoning_levels: ['low', 'medium', 'high'], default_reasoning_level: 'medium', visibility: 'list', supported_in_api: true, priority: index + 1, context_window: 400_000, input_modalities: ['text', 'image'] })) }
const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`
let replies = 0
globalThis.fetch = (async (url: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
  const address = String(url)
  if (address.includes('/models')) return new Response(JSON.stringify(MODELS_BODY), { status: 200, headers: { 'content-type': 'application/json' } })
  if (address.endsWith('/responses')) {
    sent.push({ url: address, headers: Object.fromEntries(Object.entries(init?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value])), raw: typeof init?.body === 'string' ? init.body : '' })
    replies += 1
    return new Response([
      { type: 'response.created', response: { id: `resp_${replies}` } },
      { type: 'response.output_text.delta', delta: `answer ${replies}` },
      { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${replies}` }] } },
      { type: 'response.completed', response: { id: `resp_${replies}`, usage: { input_tokens: 100, output_tokens: 3, input_tokens_details: { cached_tokens: 0 } } } },
    ].map(sse).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  throw new Error(`the fixture serves no ${address}`)
}) as unknown as typeof fetch

const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { getSessionId, setIsInteractive, switchSession } = await import('../../src/boot/process-state/processState.ts')
setIsInteractive(false)
const { asSessionId } = await import('../../src/sessions/transcripts/ids.ts')
const { openaiCallModel } = await import('../../src/models/roads/openai/openaiCallModel.ts')
const { __resetOpenaiCatalogueForTest } = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
type Message = import('../../src/engine/message-shapes/message.ts').Message

const ACCOUNT = 'fixture-account-0042'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const TODAY = ['accept', 'authorization', 'content-type', 'user-agent']

async function chain(model: string, turns: number, seat?: string): Promise<{ requests: Sent[]; errors: string[] }> {
  __resetOpenaiCatalogueForTest()
  const requests: Sent[] = []
  const errors: string[] = []
  let messages: Message[] = [createUserMessage({ content: 'turn 1' }) as Message]
  for (let turn = 1; turn <= turns; turn++) {
    const before = sent.length
    const minted: Message[] = []
    for await (const item of openaiCallModel({
      messages,
      systemPrompt: ['You are the fixture.'],
      thinkingConfig: { type: 'adaptive' },
      tools: [],
      signal: new AbortController().signal,
      options: { getToolPermissionContext: async () => getEmptyToolPermissionContext(), model, isNonInteractiveSession: true, querySource: seat === undefined ? 'main_thread' : 'agent:custom', agents: [], hasAppendSystemPrompt: false, mcpTools: [], hasPendingMcpServers: false, effortValue: 'medium', ownerKey: `affinity-${seat ?? 'main'}`, ...(seat !== undefined ? { agentId: seat } : {}) },
    } as never)) {
      const row = item as { type?: string; isApiErrorMessage?: boolean; message?: { content?: unknown } }
      if (row.type !== 'assistant') continue
      if (row.isApiErrorMessage) errors.push(JSON.stringify(row.message?.content).slice(0, 240))
      else minted.push(item as Message)
    }
    if (sent.length - before !== 1) errors.push(`${sent.length - before} requests for one turn`)
    requests.push(...sent.slice(before))
    messages = [...messages, ...minted, createUserMessage({ content: `turn ${turn + 1}` }) as Message]
  }
  return { requests, errors }
}
const idsOf = (requests: Sent[]): Array<string | undefined> => requests.map(request => request.headers['session-id'])
const namesOf = (request: Sent | undefined): string => Object.keys(request?.headers ?? {}).sort().join(',')
const one = (requests: Sent[]): string | undefined => {
  const ids = new Set(idsOf(requests))
  const [only] = [...ids]
  return ids.size === 1 ? only : undefined
}

try {
  section('1 · an API key: the request carries the headers it carried, and no session-id')
  {
    const key = await chain('gpt-6.2-astra', 2)
    check('two requests to api.openai.com, none refused', key.errors.length === 0 && key.requests.length === 2 && key.requests.every(r => r.url === 'https://api.openai.com/v1/responses'), key.errors.join(' | '))
    check('neither carries a session-id, and the header names are today\'s four', key.requests.every(r => !('session-id' in r.headers) && namesOf(r) === TODAY.join(',')), key.requests.map(namesOf).join(' · '))
  }

  delete process.env.OPENAI_API_KEY
  const now = Date.now()
  writeFileSync(join(home, '.openai-auth.json'), `${JSON.stringify({ version: 1, tokens: { idToken: 'fixture-id', accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accountId: ACCOUNT, planType: 'pro', accessTokenExpiresAtMs: now + 86_400_000 }, lastRefreshMs: now, preferredSource: 'chatgpt-subscription' })}\n`, { mode: 0o600 })

  section('2 · a ChatGPT sign-in, chatgpt.com: every request of a conversation carries one session-id')
  const firstSession = getSessionId()
  const main = await chain('gpt-5.6-terra', 3)
  const mainId = one(main.requests)
  {
    check('three requests to the subscription backend, none refused', main.errors.length === 0 && main.requests.length === 3 && main.requests.every(r => r.url === 'https://chatgpt.com/backend-api/codex/responses'), `${main.errors.join(' | ')} ${main.requests[0]?.url}`)
    check('each carries a session-id and the three are one value', mainId !== undefined, JSON.stringify(idsOf(main.requests)))
    check('the value is shaped as a UUID', mainId !== undefined && UUID.test(mainId), String(mainId))
    check('it is not the session\'s own id and holds nothing of the account, the folder or the home', mainId !== undefined && mainId !== firstSession && [firstSession, ACCOUNT, process.cwd(), home].every(word => !mainId.includes(word)))
    check('the header names are today\'s for that road and session-id, nothing else', main.requests.every(r => namesOf(r) === [...TODAY, 'chatgpt-account-id', 'session-id'].sort().join(',')), namesOf(main.requests[0]))
    check('nothing of it stands in the request body', main.requests.every(r => mainId !== undefined && !r.raw.includes(mainId) && !r.raw.includes('session-id')))
  }

  section('3 · another conversation has its own; the first, resumed, has its own again')
  {
    switchSession(asSessionId(randomUUID()))
    const other = await chain('gpt-5.6-terra', 2)
    const otherId = one(other.requests)
    check('a second session\'s requests carry one value, another than the first\'s', other.errors.length === 0 && otherId !== undefined && UUID.test(otherId) && otherId !== mainId, `${otherId} against ${mainId}`)
    switchSession(firstSession)
    const resumed = await chain('gpt-5.6-terra', 1)
    check('the first session, taken up again, carries the value it carried', resumed.errors.length === 0 && mainId !== undefined && one(resumed.requests) === mainId, `${one(resumed.requests)} against ${mainId}`)
  }

  section('4 · a crewmate has its own')
  {
    const crew = await chain('gpt-5.6-terra', 2, 'a13fixture')
    const crewId = one(crew.requests)
    check('a crewmate\'s two requests carry one value, another than its session\'s', crew.errors.length === 0 && crewId !== undefined && UUID.test(crewId) && crewId !== mainId, `${crewId} against ${mainId}`)
    check('the seat\'s name is not in it', crewId !== undefined && !crewId.includes('a13fixture'))
    const second = await chain('gpt-5.6-terra', 1, 'a7fixture')
    check('a second crewmate has another', one(second.requests) !== undefined && one(second.requests) !== crewId && one(second.requests) !== mainId, String(one(second.requests)))
  }

  section('5 · a sign-in pointed at another base keeps the request it had')
  {
    process.env.MERCURY_OPENAI_CHATGPT_BASE = 'https://gateway.example.test/codex'
    const gateway = await chain('gpt-5.6-terra', 1)
    delete process.env.MERCURY_OPENAI_CHATGPT_BASE
    check('no session-id goes to a base that is not the provider\'s own', gateway.errors.length === 0 && gateway.requests[0]?.url === 'https://gateway.example.test/codex/responses' && !('session-id' in gateway.requests[0].headers) && namesOf(gateway.requests[0]) === [...TODAY, 'chatgpt-account-id'].sort().join(','), `${gateway.errors.join(' | ')} ${namesOf(gateway.requests[0])}`)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} openai-session-affinity: ${checks - failures} of ${checks}`)
process.exit(failures === 0 ? 0 : 1)

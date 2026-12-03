#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
process.env.MERCURY_BUSY_RETRY_SCALE = '0.005'
process.env.MERCURY_GEMINI_API_BASE = 'https://gemini.fixture.invalid/v1beta'
process.env.MERCURY_GEMINI_OAUTH_TOKEN_BASE = 'https://gemini.fixture.invalid/token'
process.env.MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE = 'https://assist.fixture.invalid'
process.env.MERCURY_ANTIGRAVITY_MANIFEST_BASE = 'https://manifest.fixture.invalid'
process.env.MERCURY_OPENROUTER_API_BASE = 'https://openrouter.fixture.invalid/api/v1'
process.env.MERCURY_HUGGINGFACE_API_BASE = 'https://hfrouter.fixture.invalid/v1'
process.env.MERCURY_HUGGINGFACE_HUB_BASE = 'https://hfhub.fixture.invalid'
for (const name of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_GEMINI_OAUTH_CLIENT_SECRET', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'MERCURY_EFFORT_LEVEL', 'MERCURY_GEMINI_WIRE_DUMP']) delete process.env[name]
process.env.OPENROUTER_API_KEY = 'proof-openrouter-fixture-key'
process.env.HF_TOKEN = 'hf_proofFixtureToken0000000000000000'
writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'plan', plan: { tokens: { accessToken: 'ya29.plan-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'project-fixture-123', tier: { paid: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } }, tierReadAtMs: Date.now() } }))
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credentials: { googleSignInAtOwnRisk: true } }))
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { geminiCallModel } = await import('../../src/models/roads/gemini/geminiCallModel.ts')
const { openrouterCallModel } = await import('../../src/models/roads/openrouter/openrouterCallModel.ts')
const { huggingfaceCallModel } = await import('../../src/models/roads/huggingface/huggingfaceCallModel.ts')
const catalogue = await import('../../src/models/roads/gemini/geminiCatalogue.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'

let passes = 0
let failures = 0
let hint = ''
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) passes++
  else failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${detail ? `${detail.slice(0, 900)} | ` : ''}${hint}` : ''}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const model = 'gemini-4-carbon-high'
const row = (displayName: string) => ({ displayName, supportsThinking: true, supportsImages: true, maxTokens: 1_048_576, maxOutputTokens: 65_536 })
let roster: Record<string, unknown> = { [model]: row('Gemini 4 Carbon (High)') }
let rosterDelayMs = 0
let notFoundDelayMs = 0
let usageDelayMs = 0
let refusals = 0
let notFoundOnce = 0
const log: Array<{ what: 'roster asked' | 'roster answered' | 'usage asked' | 'usage answered' | 'model request'; at: number }> = []
type Sent = { model: string; sessionId: string; requestId: string; trajectory: string; step: string }
const sent: Sent[] = []
const answer = { candidates: [{ content: { role: 'model', parts: [{ text: 'ok', thoughtSignature: 'sig-answer' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 } }
const chatChunks = [
  { id: 'c1', object: 'chat.completion.chunk', model: 'fixture/model', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] },
  { id: 'c1', object: 'chat.completion.chunk', model: 'fixture/model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } },
]
async function otherLane(url: URL, init: RequestInit | undefined): Promise<Response> {
  if (url.pathname.endsWith('/key') || url.pathname.endsWith('/api/whoami-v2')) {
    log.push({ what: 'usage asked', at: performance.now() })
    await wait(usageDelayMs)
    log.push({ what: 'usage answered', at: performance.now() })
    return url.pathname.endsWith('/key')
      ? Response.json({ data: { label: 'fixture credits', usage: 12.5, limit: 50, limit_remaining: 37.5 } })
      : Response.json({ name: 'fixture', type: 'user', isPro: true, canPay: true, auth: { accessToken: { displayName: 'fixture', role: 'fineGrained' } } })
  }
  if (!url.pathname.endsWith('/chat/completions') || init?.method !== 'POST') return Response.json({ data: [] })
  log.push({ what: 'model request', at: performance.now() })
  if (refusals > 0) {
    refusals -= 1
    return Response.json({ error: { message: 'Internal error', code: 500 } }, { status: 500 })
  }
  return new Response(`${chatChunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(typeof input === 'string' || input instanceof URL ? input : (input as Request).url))
  if (!url.hostname.endsWith('.fixture.invalid')) throw new Error(`unpinned request ${url.href}`)
  if (['openrouter.fixture.invalid', 'hfrouter.fixture.invalid', 'hfhub.fixture.invalid'].includes(url.hostname)) return otherLane(url, init)
  if (url.pathname.endsWith('/token')) return Response.json({ access_token: 'ya29.plan-fixture', expires_in: 3600 })
  if (url.hostname === 'manifest.fixture.invalid') return new Response('version: 2.36.0\n')
  if (url.pathname.endsWith('/v1internal:fetchAvailableModels')) {
    log.push({ what: 'roster asked', at: performance.now() })
    const answered = roster
    await wait(rosterDelayMs)
    log.push({ what: 'roster answered', at: performance.now() })
    return Response.json({ models: answered, imageGenerationModelIds: [], agentModelSorts: [] })
  }
  if (!url.pathname.includes(':streamGenerateContent')) return Response.json({})
  const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string; requestId?: string; request?: { sessionId?: string; labels?: Record<string, string> } }
  log.push({ what: 'model request', at: performance.now() })
  sent.push({ model: String(body.model), sessionId: String(body.request?.sessionId), requestId: String(body.requestId), trajectory: String(body.request?.labels?.trajectory_id), step: String(body.request?.labels?.last_step_index) })
  if (!(String(body.model) in roster) || notFoundOnce > 0) {
    notFoundOnce = Math.max(0, notFoundOnce - 1)
    await wait(notFoundDelayMs)
    return Response.json({ error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } }, { status: 404 })
  }
  if (refusals > 0) {
    refusals -= 1
    return Response.json({ error: { code: 500, message: 'Internal error encountered.', status: 'INTERNAL' } }, { status: 500 })
  }
  return new Response(`data: ${JSON.stringify({ response: answer })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}) as typeof fetch

const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
type Asked = { agentId?: string; ownerKey?: string; model?: string }
type Road = (params: never) => AsyncGenerator<{ type: string }>
async function drive(road: Road, messages: Message[], options: Record<string, unknown>): Promise<AssistantMessage[]> {
  const minted: AssistantMessage[] = []
  const params = {
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'adaptive' }, tools: [], signal: new AbortController().signal,
    options: { querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], ...options },
  }
  for await (const item of road(params as never)) if (item.type === 'assistant') minted.push(item as AssistantMessage)
  return minted
}
async function send(messages: Message[], asked: Asked = {}): Promise<{ wire: Sent; wires: Sent[]; minted: AssistantMessage[] }> {
  const before = sent.length
  const minted = await drive(geminiCallModel as Road, messages, { model: asked.model ?? model, effortValue: 'high', ...(asked.agentId !== undefined ? { agentId: asked.agentId } : {}), ...(asked.ownerKey !== undefined ? { ownerKey: asked.ownerKey } : {}) })
  const wire = sent[before]
  if (wire === undefined) throw new Error(`no model request reached the stand-in: ${j(minted.map(message => message.message.content))}`)
  return { wire, wires: sent.slice(before), minted }
}
const agentOf = (requestId: string): string => requestId.split('/')[1] ?? ''
const stepOf = (requestId: string): string => requestId.split('/')[4] ?? ''
const order = (): string => log.map(entry => entry.what).join(' → ')
const answeredOk = (minted: AssistantMessage[]): boolean => minted.some(message => message.message.content.some(block => block.type === 'text' && block.text === 'ok')) && !minted.some(message => message.isApiErrorMessage)
const without = (rows: Record<string, unknown>, id: string): Record<string, unknown> => Object.fromEntries(Object.entries(rows).filter(([name]) => name !== id))
const realNow = Date.now
let skewMs = 0

try {
  await catalogue.refreshGeminiCatalogue('plan', { force: true })

  console.log('── (a) one plan session per conversation: the ids and the step count are the conversation\'s own ──')
  hint = 'to fix, change how the sign-in road names a conversation to Google: geminiPlanEnvelope and its caller in src/models/roads/gemini/geminiCallModel.ts (the session id, the trajectory id, the agent id of the request id and the step)'
  const first: Message[] = [user('Conversation one, turn one.')]
  const one = await send(first)
  const otherOwner = await send(first, { ownerKey: 'another-session-with-the-same-first-row' })
  const second: Message[] = [user('Conversation two, turn one.')]
  const two = await send(second)
  first.push(...one.minted, user('Conversation one, turn two.'))
  const oneAgain = await send(first)
  const crew = await send([user('A crewmate\'s own conversation.')], { agentId: 'agent-proof-seat' })
  const sameWords = await send([user('Conversation one, turn one.')])
  check('the request id keeps its shape (agent/<uuid>/<ms>/<uuid>/<step>) and the session id is still a minus sign and digits', [one, two, oneAgain, crew].every(sentRow => /^agent\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/\d+$/.test(sentRow.wire.requestId) && /^-\d{1,19}$/.test(sentRow.wire.sessionId) && sentRow.wire.requestId.split('/')[3] === sentRow.wire.trajectory), j([one.wire, two.wire]))
  check('two conversations in one process go out under two session ids, two trajectory ids and two agent ids', one.wire.sessionId !== two.wire.sessionId && one.wire.trajectory !== two.wire.trajectory && agentOf(one.wire.requestId) !== agentOf(two.wire.requestId), j([one.wire, two.wire]))
  check('a conversation keeps its ids from one turn to the next', oneAgain.wire.sessionId === one.wire.sessionId && oneAgain.wire.trajectory === one.wire.trajectory && agentOf(oneAgain.wire.requestId) === agentOf(one.wire.requestId), j([one.wire, oneAgain.wire]))
  check('the step counts the conversation\'s own model turns: each conversation opens at step 2 after step 1, and its second turn is step 3 after step 2, whatever other conversations sent in between', j([one, two, oneAgain].map(sentRow => [sentRow.wire.step, stepOf(sentRow.wire.requestId)])) === j([['1', '2'], ['1', '2'], ['2', '3']]), j([one.wire, two.wire, oneAgain.wire]))
  check('a crewmate\'s conversation has ids of its own and opens at its own first step', crew.wire.sessionId !== one.wire.sessionId && crew.wire.sessionId !== two.wire.sessionId && crew.wire.trajectory !== one.wire.trajectory && crew.wire.step === '1', j(crew.wire))
  check('the ids come from the conversation, not from its words: the same first sentence in a new conversation is a new session', sameWords.wire.sessionId !== one.wire.sessionId && sameWords.wire.step === '1', j([one.wire, sameWords.wire]))
  check('the same first row under another owner is another session: the owner is half of the key', otherOwner.wire.sessionId !== one.wire.sessionId && otherOwner.wire.trajectory !== one.wire.trajectory && agentOf(otherOwner.wire.requestId) !== agentOf(one.wire.requestId), j([one.wire, otherOwner.wire]))
  check('an envelope\'s agent id and trajectory id are two ids', [one, two, crew, otherOwner].every(sentRow => agentOf(sentRow.wire.requestId) !== sentRow.wire.trajectory), j([one.wire, two.wire]))

  console.log('── (b) a turn that already holds a roster does not wait for the next read of it ──')
  hint = 'to fix, change what geminiPlanCallModel waits for before a call (the roster read at its head, src/models/roads/gemini/geminiCallModel.ts) or when a held roster counts as held (getCachedGeminiCatalogue, src/models/roads/gemini/geminiCatalogue.ts)'
  Date.now = () => realNow() + skewMs
  skewMs += 6 * 60_000
  roster = { ...roster, 'gemini-4-argon-high': row('Gemini 4 Argon (High)') }
  rosterDelayMs = 800
  log.length = 0
  const asked = performance.now()
  await send([user('A turn six minutes after the roster was read.')])
  const requestAfterMs = Math.round((log.find(entry => entry.what === 'model request')?.at ?? Infinity) - asked)
  console.log(`   the roster held is six minutes old and Google takes ${rosterDelayMs} ms to answer the read: ${order()} · the model request left ${requestAfterMs} ms after the call began`)
  check('the model request leaves while the roster read is still out', order() === 'roster asked → model request' || order() === 'roster asked → model request → roster answered', order())
  await catalogue.refreshGeminiCatalogue('plan')
  check('the read still lands: the roster the next turn reads is the one Google answered with', log.some(entry => entry.what === 'roster answered') && catalogue.getCachedGeminiCatalogue('plan')?.models.some(listed => listed.id === 'gemini-4-argon-high') === true, `${order()} · held: ${j(catalogue.getCachedGeminiCatalogue('plan')?.models.map(listed => listed.id))}`)
  catalogue.__resetGeminiCatalogueForTest()
  rosterDelayMs = 300
  log.length = 0
  await send([user('The first turn of a process that holds no roster.')])
  check('with no roster held the turn waits for the read, as before: the wire id it sends comes from Google\'s roster', order() === 'roster asked → roster answered → model request', order())
  rosterDelayMs = 0

  console.log('── (c) a retry does not wait for the usage read it starts ──')
  hint = 'to fix, change what a retry waits for in compatChatCallModel (the usage read at the head of the retry loop, src/models/roads/openaicompat/compatChatCallModel.ts) or what that read fetches (refreshProviderUsage, src/models/roads/providerUsage.ts)'
  roster = { ...roster, 'gemini-4-hydrogen-high': row('Gemini 4 Hydrogen (High)') }
  rosterDelayMs = 1_500
  refusals = 1
  log.length = 0
  const retried = await send([user('A turn Google refuses once.')])
  const requests = log.filter(entry => entry.what === 'model request')
  const retryAfterMs = Math.round((requests[1]?.at ?? Infinity) - (requests[0]?.at ?? 0))
  console.log(`   Google answers the first request HTTP 500 and takes ${rosterDelayMs} ms over the usage read the retry starts: ${order()} · the retry left ${retryAfterMs} ms after the refused request`)
  check('the turn is retried once and answered', requests.length === 2 && answeredOk(retried.minted), j(retried.minted.map(message => message.message.content)))
  const retryOrder = order()
  check('the retry leaves while the usage read is still out', retryOrder === 'model request → roster asked → model request' || retryOrder === 'model request → roster asked → model request → roster answered', retryOrder)
  await catalogue.refreshGeminiCatalogue('plan', { force: true })
  check('the usage read still lands: the roster and quota the usage card reads are the ones Google answered with', log.some(entry => entry.what === 'roster answered') && catalogue.getCachedGeminiCatalogue('plan')?.models.some(listed => listed.id === 'gemini-4-hydrogen-high') === true, `${order()} · held: ${j(catalogue.getCachedGeminiCatalogue('plan')?.models.map(listed => listed.id))}`)
  rosterDelayMs = 0
  usageDelayMs = 300
  for (const [lane, road] of [['openrouter', openrouterCallModel], ['huggingface', huggingfaceCallModel]] as const) {
    refusals = 1
    log.length = 0
    const minted = await drive(road as Road, [user('A turn the provider refuses once.')], { model: `${lane}/fixture/model` })
    const laneRequests = log.filter(entry => entry.what === 'model request')
    const retryAt = laneRequests[1]?.at ?? 0
    const lastAsked = log.findLast(entry => entry.what === 'usage asked' && entry.at < retryAt)
    const waited = lastAsked !== undefined && log.some(entry => entry.what === 'usage answered' && entry.at > lastAsked.at && entry.at < retryAt)
    console.log(`   ${lane}, its usage read taking ${usageDelayMs} ms: ${order()} · the retry left ${Math.round(retryAt - (laneRequests[0]?.at ?? 0))} ms after the refused request`)
    check(`${lane} is as it was: its retry waits for the usage read it starts (the read asked last before the retry is answered before the retry leaves)`, laneRequests.length === 2 && answeredOk(minted) && waited, `${order()} · ${j(minted.map(message => message.message.content))}`)
    await wait(usageDelayMs + 100)
  }

  console.log('── (d) Google drops the roster row a bare model id rides: the turn lands on the row Google names now ──')
  hint = 'to fix, change what geminiPlanCallModel takes a 404 for and what decides its re-run (the stream observer and the 404 branch of src/models/roads/gemini/geminiCallModel.ts: the wire id that was sent against the row the re-read roster names)'
  const bare = 'gemini-4-neon'
  const wiresOf = (turn: { wires: Sent[] }): string => turn.wires.map(wire => wire.model).join(' → ')
  const landsOn = (turn: { wires: Sent[]; minted: AssistantMessage[] }, dropped: string, named: string): boolean => answeredOk(turn.minted) && turn.wires.at(-1)?.model === named && turn.wires.length <= 2 && turn.wires.slice(0, -1).every(wire => wire.model === dropped)
  roster = { ...roster, 'gemini-4-neon-high': row('Gemini 4 Neon (High)'), 'gemini-4-neon-medium': row('Gemini 4 Neon (Medium)') }
  await catalogue.refreshGeminiCatalogue('plan', { force: true })
  rosterDelayMs = 100
  notFoundDelayMs = 400
  skewMs += 6 * 60_000
  roster = without(roster, 'gemini-4-neon-high')
  const neverAnswered = await send([user('Six idle minutes on; the row is gone; this model has not answered yet.')], { model: bare })
  console.log(`   ${bare} at effort high, never answered, roster six minutes old, its row dropped: ${wiresOf(neverAnswered)}`)
  check('a model that has not answered yet: the turn is answered under the row Google names now, after at most one request under the dropped row', landsOn(neverAnswered, 'gemini-4-neon-high', 'gemini-4-neon-medium'), `${wiresOf(neverAnswered)} · ${j(neverAnswered.minted.map(message => message.message.content))}`)
  const ordinary = await send([user('An ordinary turn under the same id, on the roster as it now stands.')], { model: bare })
  check('an ordinary turn under that id is answered on the row the roster names: from here the model has answered in this session', wiresOf(ordinary) === 'gemini-4-neon-medium' && answeredOk(ordinary.minted), `${wiresOf(ordinary)} · ${j(ordinary.minted.map(message => message.message.content))}`)
  skewMs += 6 * 60_000
  roster = { ...without(roster, 'gemini-4-neon-medium'), 'gemini-4-neon-low': row('Gemini 4 Neon (Low)') }
  const answeredBefore = await send([user('Six more idle minutes; the row is gone again; this model has answered before.')], { model: bare })
  console.log(`   the same id once it has answered, roster six minutes old, its row dropped: ${wiresOf(answeredBefore)}`)
  check('a model that has answered before: the dropped row is not taken for a busy server; the turn is answered under the row Google names now, after at most one request under the dropped row', landsOn(answeredBefore, 'gemini-4-neon-medium', 'gemini-4-neon-low'), `${wiresOf(answeredBefore)} · ${j(answeredBefore.minted.map(message => message.message.content))}`)
  roster = { ...without(roster, 'gemini-4-neon-low'), 'gemini-4-neon-high': row('Gemini 4 Neon (High)') }
  const insideFiveMinutes = await send([user('The roster was read a moment ago and the row is gone already.')], { model: bare })
  console.log(`   the same id, the roster held just read, its row dropped: ${wiresOf(insideFiveMinutes)}`)
  check('inside the roster\'s five minutes too: answered under the row Google names now, after at most one request under the dropped row', landsOn(insideFiveMinutes, 'gemini-4-neon-low', 'gemini-4-neon-high'), `${wiresOf(insideFiveMinutes)} · ${j(insideFiveMinutes.minted.map(message => message.message.content))}`)
  notFoundOnce = 1
  const stillNamed = await send([user('Google answers 404 once for a row its roster still names.')], { model: bare })
  check('a 404 for a row the roster still names, from a model that has answered: retried as a busy server under the same row, as before', wiresOf(stillNamed) === 'gemini-4-neon-high → gemini-4-neon-high' && answeredOk(stillNamed.minted), `${wiresOf(stillNamed)} · ${j(stillNamed.minted.map(message => message.message.content))}`)
} finally {
  Date.now = realNow
  globalThis.fetch = realFetch
}
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)

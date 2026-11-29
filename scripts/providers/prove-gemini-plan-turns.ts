#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
process.env.MERCURY_GEMINI_API_BASE = 'https://gemini.fixture.invalid/v1beta'
process.env.MERCURY_GEMINI_OAUTH_TOKEN_BASE = 'https://gemini.fixture.invalid/token'
process.env.MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE = 'https://assist.fixture.invalid'
process.env.MERCURY_ANTIGRAVITY_MANIFEST_BASE = 'https://manifest.fixture.invalid'
for (const name of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_GEMINI_OAUTH_CLIENT_SECRET', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'MERCURY_EFFORT_LEVEL', 'MERCURY_GEMINI_WIRE_DUMP']) delete process.env[name]
writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'plan', plan: { tokens: { accessToken: 'ya29.plan-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'project-fixture-123', tier: { paid: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } }, tierReadAtMs: Date.now() } }))

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { geminiCallModel } = await import('../../src/models/roads/gemini/geminiCallModel.ts')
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

const model = 'gemini-4-neon-high'
const row = (displayName: string) => ({ displayName, supportsThinking: true, supportsImages: true, maxTokens: 1_048_576, maxOutputTokens: 65_536 })
let roster: Record<string, unknown> = { [model]: row('Gemini 4 Neon (High)') }
let rosterDelayMs = 0
let refusals = 0
const log: Array<{ what: 'roster asked' | 'roster answered' | 'model request'; at: number }> = []
type Sent = { sessionId: string; requestId: string; trajectory: string; step: string; contents: number }
const sent: Sent[] = []
const answer = { candidates: [{ content: { role: 'model', parts: [{ text: 'ok', thoughtSignature: 'sig-answer' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 } }
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input)
  if (!/^https:\/\/(?:gemini|assist|manifest)\.fixture\.invalid\//.test(url)) throw new Error(`unpinned request ${url}`)
  if (url.endsWith('/token')) return Response.json({ access_token: 'ya29.plan-fixture', expires_in: 3600 })
  if (url.startsWith('https://manifest.fixture.invalid/')) return new Response('version: 2.36.0\n')
  if (url.endsWith('/v1internal:fetchAvailableModels')) {
    log.push({ what: 'roster asked', at: performance.now() })
    const answered = roster
    if (rosterDelayMs > 0) await new Promise(resolve => setTimeout(resolve, rosterDelayMs))
    log.push({ what: 'roster answered', at: performance.now() })
    return Response.json({ models: answered, imageGenerationModelIds: [], agentModelSorts: [] })
  }
  if (!url.includes(':streamGenerateContent')) return Response.json({})
  const body = JSON.parse(String(init?.body ?? '{}')) as { requestId?: string; request?: { sessionId?: string; labels?: Record<string, string>; contents?: unknown[] } }
  log.push({ what: 'model request', at: performance.now() })
  sent.push({ sessionId: String(body.request?.sessionId), requestId: String(body.requestId), trajectory: String(body.request?.labels?.trajectory_id), step: String(body.request?.labels?.last_step_index), contents: body.request?.contents?.length ?? 0 })
  if (refusals > 0) {
    refusals -= 1
    return Response.json({ error: { code: 500, message: 'Internal error encountered.', status: 'INTERNAL' } }, { status: 500 })
  }
  return new Response(`data: ${JSON.stringify({ response: answer })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}) as typeof fetch

const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
async function send(messages: Message[], agentId?: string): Promise<{ wire: Sent; minted: AssistantMessage[] }> {
  const before = sent.length
  const minted: AssistantMessage[] = []
  const params = {
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'adaptive' }, tools: [], signal: new AbortController().signal,
    options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: 'high', ...(agentId !== undefined ? { agentId } : {}) },
  }
  for await (const item of geminiCallModel(params as never)) if (item.type === 'assistant') minted.push(item)
  const wire = sent[before]
  if (wire === undefined) throw new Error(`no model request reached the stand-in: ${j(minted.map(row => row.message.content))}`)
  return { wire, minted }
}
const agentOf = (requestId: string): string => requestId.split('/')[1] ?? ''
const stepOf = (requestId: string): string => requestId.split('/')[4] ?? ''
const order = (): string => log.map(entry => entry.what).join(' → ')
const realNow = Date.now

try {
  await catalogue.refreshGeminiCatalogue('plan', { force: true })

  console.log('── (a) one plan session per conversation: the ids and the step count are the conversation\'s own ──')
  hint = 'to fix, change how the sign-in road names a conversation to Google: geminiPlanEnvelope and its caller in src/models/roads/gemini/geminiCallModel.ts (the session id, the trajectory id, the agent id of the request id and the step)'
  const first: Message[] = [user('Conversation one, turn one.')]
  const one = await send(first)
  const second: Message[] = [user('Conversation two, turn one.')]
  const two = await send(second)
  first.push(...one.minted, user('Conversation one, turn two.'))
  const oneAgain = await send(first)
  const crew = await send([user('A crewmate\'s own conversation.')], 'agent-proof-seat')
  const sameWords = await send([user('Conversation one, turn one.')])
  check('the request id keeps its shape (agent/<uuid>/<ms>/<uuid>/<step>) and the session id is still a minus sign and digits', [one, two, oneAgain, crew].every(row => /^agent\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/\d+$/.test(row.wire.requestId) && /^-\d{1,19}$/.test(row.wire.sessionId) && row.wire.requestId.split('/')[3] === row.wire.trajectory), j([one.wire, two.wire]))
  check('two conversations in one process go out under two session ids, two trajectory ids and two agent ids', one.wire.sessionId !== two.wire.sessionId && one.wire.trajectory !== two.wire.trajectory && agentOf(one.wire.requestId) !== agentOf(two.wire.requestId), j([one.wire, two.wire]))
  check('a conversation keeps its ids from one turn to the next', oneAgain.wire.sessionId === one.wire.sessionId && oneAgain.wire.trajectory === one.wire.trajectory && agentOf(oneAgain.wire.requestId) === agentOf(one.wire.requestId), j([one.wire, oneAgain.wire]))
  check('the step counts the conversation\'s own model turns: each conversation opens at step 2 after step 1, and its second turn is step 3 after step 2, whatever other conversations sent in between', j([one, two, oneAgain].map(row => [row.wire.step, stepOf(row.wire.requestId)])) === j([['1', '2'], ['1', '2'], ['2', '3']]), j([one.wire, two.wire, oneAgain.wire]))
  check('a crewmate\'s conversation has ids of its own and opens at its own first step', crew.wire.sessionId !== one.wire.sessionId && crew.wire.sessionId !== two.wire.sessionId && crew.wire.trajectory !== one.wire.trajectory && crew.wire.step === '1', j(crew.wire))
  check('the ids come from the conversation, not from its words: the same first sentence in a new conversation is a new session', sameWords.wire.sessionId !== one.wire.sessionId && sameWords.wire.step === '1', j([one.wire, sameWords.wire]))

  console.log('── (b) a turn that already holds a roster does not wait for the next read of it ──')
  hint = 'to fix, change what geminiPlanCallModel waits for before a call (the roster read at its head, src/models/roads/gemini/geminiCallModel.ts) or when a held roster counts as held (getCachedGeminiCatalogue, src/models/roads/gemini/geminiCatalogue.ts)'
  Date.now = () => realNow() + 6 * 60_000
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
  roster = { ...roster, 'gemini-4-carbon-high': row('Gemini 4 Carbon (High)') }
  rosterDelayMs = 1_500
  refusals = 1
  log.length = 0
  const retried = await send([user('A turn Google refuses once.')])
  const requests = log.filter(entry => entry.what === 'model request')
  const retryAfterMs = Math.round((requests[1]?.at ?? Infinity) - (requests[0]?.at ?? 0))
  console.log(`   Google answers the first request HTTP 500 and takes ${rosterDelayMs} ms over the usage read the retry starts: ${order()} · the retry left ${retryAfterMs} ms after the refused request`)
  check('the turn is retried once and answered', requests.length === 2 && retried.minted.some(row => row.message.content.some(block => block.type === 'text' && block.text === 'ok')) && !retried.minted.some(row => row.isApiErrorMessage), j(retried.minted.map(row => row.message.content)))
  const retryOrder = order()
  check('the retry leaves while the usage read is still out', retryOrder === 'model request → roster asked → model request' || retryOrder === 'model request → roster asked → model request → roster answered', retryOrder)
  await catalogue.refreshGeminiCatalogue('plan', { force: true })
  check('the usage read still lands: the roster and quota the usage card reads are the ones Google answered with', log.some(entry => entry.what === 'roster answered') && catalogue.getCachedGeminiCatalogue('plan')?.models.some(listed => listed.id === 'gemini-4-carbon-high') === true, `${order()} · held: ${j(catalogue.getCachedGeminiCatalogue('plan')?.models.map(listed => listed.id))}`)
  rosterDelayMs = 0
} finally {
  Date.now = realNow
  globalThis.fetch = realFetch
}
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)

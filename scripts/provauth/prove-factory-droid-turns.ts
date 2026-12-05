#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { guardLoginDriverWrite } from '../lib/loginDriverGuard.ts'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepare, startWarmthEngine, turn } from '../provider-compat/compatWarmthFixture.ts'
import { startStandInServer, type Seen } from './lib/signInStandIn.ts'
import { standIn } from './fixtures/sign-ins/factory-droid.ts'
import type { CompatStreamEvent } from '../../src/models/roads/openaicompat/compatChatClient.ts'
import type { SignIn, SignInIo, SignInUi } from '../../src/models/sign-in/slot/signIn.ts'

let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

const scratchHome = mkdtempSync(join(tmpdir(), 'factory-droid-turns-home-'))
process.env.HOME = scratchHome
process.env.USERPROFILE = scratchHome
process.env.APPDATA = join(scratchHome, 'AppData', 'Roaming')
process.env.LOCALAPPDATA = join(scratchHome, 'AppData', 'Local')
process.on('exit', () => rmSync(scratchHome, { recursive: true, force: true }))
guardLoginDriverWrite('the Factory Droid turns proof', process.env)
const api = await prepare()
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (LOOPBACK.includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the proof stays on loopback', { status: 599 })
}) as typeof fetch

const AT = 'src/models/sign-in/slot/factory-droid'
const DROID = 'You are Droid, an AI software engineering agent built by Factory.'
const engine = startWarmthEngine()
engine.state.call = { name: 'WarmthEcho', arguments: '{"text":"hello"}' }
const standIns = startStandInServer((path, body) => fetchBefore(`${engine.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }))
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin
let inference = 'global'
standIns.serve({
  ...standIn,
  answer: async (seen, state, tools) => {
    const answer = await standIn.answer(seen, state, tools)
    if (answer === undefined || seen.path !== '/api/cli/whoami' || !answer.ok) return answer
    return Response.json({ ...((await answer.json()) as object), inferenceRegion: inference })
  },
})

async function browse(url: string): Promise<void> {
  let address = url
  for (let hop = 0; hop < 8; hop++) {
    const at = new URL(address)
    if (at.protocol !== 'http:' || !LOOPBACK.includes(at.hostname)) return
    const response = await fetchBefore(address, { redirect: 'manual' })
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (location === null) return
    address = new URL(location, address).href
  }
}

const surface: SignInUi = {
  signal: new AbortController().signal,
  say: () => undefined,
  open: page => void browse(page.url),
  ask: async field => {
    throw new Error(`the proof types nothing for '${field.name}'`)
  },
}
type Row = { isApiErrorMessage?: boolean; message: { content: { type: string; id?: string; name?: string; text?: string; input?: { text?: string } }[] } }
const callsOf = (rows: Row[]) => rows.flatMap(row => row.message.content).filter(block => block.type === 'tool_use')
const errorOf = (rows: Row[]): string => rows.filter(row => row.isApiErrorMessage === true).flatMap(row => row.message.content).map(block => block.text ?? '').join(' ')
const textOf = (rows: Row[]): string => rows.filter(row => row.isApiErrorMessage !== true).flatMap(row => row.message.content).map(block => (block.type === 'text' ? (block.text ?? '') : '')).join('')
const echoed = (rows: Row[]): boolean => errorOf(rows) === '' && callsOf(rows).length === 1 && callsOf(rows)[0]!.name === 'WarmthEcho' && callsOf(rows)[0]!.input?.text === 'hello'
const ask = async (model: string, messages = [api.createUserMessage({ content: 'Call the echo tool with hello.' })]): Promise<{ rows: Row[]; sent: Seen[] }> => {
  api.switchSession(randomUUID())
  const before = standIns.log.length
  const rows = (await turn(api, `compat/factory-droid/${model}`, messages, { owner: `factory-droid-turns-${model}` })) as Row[]
  return { rows, sent: standIns.log.slice(before).filter(seen => seen.method === 'POST' && seen.path.startsWith('/api/llm/')) }
}
const bodyOf = (seen: Seen | undefined): Record<string, any> => (seen === undefined ? {} : (JSON.parse(seen.body) as Record<string, any>))
const header = (seen: Seen | undefined, name: string): string | null => seen?.headers.get(name) ?? null
const identified = (seen: Seen | undefined, provider: string): boolean =>
  header(seen, 'user-agent') === 'factory-cli/1.7.1' && header(seen, 'x-factory-client') === 'cli' && header(seen, 'x-factory-org-id') === 'walker-factory-org' && header(seen, 'x-api-provider') === provider && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(header(seen, 'x-session-id') ?? '') && /^[0-9a-f-]{36}$/.test(header(seen, 'x-assistant-message-id') ?? '')

console.log('factory-droid: a turn on each of the proxy\'s three wires, and a seed the account\'s region does not serve')
try {
  const { signInOf } = await import('../../src/models/sign-in/slot/list.ts')
  const signIn: SignIn | undefined = signInOf('factory-droid')
  const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
  const { standingSignIn } = await import('../../src/models/sign-in/slot/store.ts')
  const { compatEndpointModelIds, refreshCompatCatalogues } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
  const { configuredCompatEndpoints } = await import('../../src/models/roads/openaicompat/compatAccounts.ts')
  const seeds = signIn?.wire?.({ accessToken: 'unread' }).models.map(model => model.id) ?? []
  if (signIn === undefined || !seeds.some(id => id.startsWith('gemini-'))) {
    console.log(`FACTORY DROID TURNS RED — factory-droid has no Gemini seed (${seeds.join(', ')}): add gemini-3.8-flash and gemini-3.1-pro-preview to SEATS in ${AT}/turn.ts, and wire.stream in ${AT}/signIn.ts loading ${AT}/gemini.ts`)
    process.exit(1)
  }
  const signedIn = await runSignIn(signIn, surface)
  await refreshCompatCatalogues({ name: 'factory-droid', force: true })
  check('it signs in against the stand-in, inference region global', signedIn.ok, signedIn.words)

  console.log('\n1 · chat completions: Kimi')
  const kimi = await ask('kimi-k3')
  const kimiSent = kimi.sent.at(-1)
  check('the turn rides /api/llm/o/v1/chat/completions as droid does: fireworks named, the Droid sentence first, temperature 1, reasoning_history kept', echoed(kimi.rows) && kimi.sent.length === 1 && kimiSent?.path === '/api/llm/o/v1/chat/completions' && identified(kimiSent, 'fireworks') && header(kimiSent, 'x-provider-routing-source') === 'registry_default' && String(bodyOf(kimiSent).messages?.[0]?.content).startsWith(DROID) && bodyOf(kimiSent).temperature === 1 && bodyOf(kimiSent).reasoning_history === 'preserved', `${errorOf(kimi.rows)} · ${kimiSent?.path} — droidTurn and chatBody in ${AT}/turn.ts`)

  console.log('\n2 · responses: GPT')
  const gpt = await ask('gpt-6.1-sol')
  const gptSent = gpt.sent.at(-1)
  const gptBody = bodyOf(gptSent)
  check('the turn rides /api/llm/o/v1/responses as droid does: openai named with its platform, the Droid instructions, no output cap, loose tools, low verbosity', echoed(gpt.rows) && gpt.sent.length === 1 && gptSent?.path === '/api/llm/o/v1/responses' && identified(gptSent, 'openai') && header(gptSent, 'openai-platform') !== null && String(gptBody.instructions).startsWith(DROID) && gptBody.max_output_tokens === undefined && Array.isArray(gptBody.tools) && gptBody.tools.every((tool: { strict?: unknown }) => tool.strict === false) && gptBody.text?.verbosity === 'low', `${errorOf(gpt.rows)} · ${gptSent?.path} — responsesBody in ${AT}/turn.ts`)

  console.log('\n3 · generate: Gemini')
  const gemini = await ask('gemini-3.8-flash')
  const geminiSent = gemini.sent.at(-1)
  const geminiBody = bodyOf(geminiSent)
  const declared = (geminiBody.tools ?? []).flatMap((tool: { functionDeclarations?: Record<string, unknown>[] }) => tool.functionDeclarations ?? [])
  check('the turn rides /api/llm/g/v1/generate: google named and locked, the model in the body, the Droid sentence first, droid\'s sampling, no output cap, thoughts asked for', gemini.sent.length === 1 && geminiSent?.path === '/api/llm/g/v1/generate' && identified(geminiSent, 'google') && header(geminiSent, 'x-provider-routing-source') === 'session_lock' && geminiBody.model === 'gemini-3.8-flash' && String(geminiBody.systemInstruction?.parts?.[0]?.text).startsWith(DROID) && geminiBody.generationConfig?.temperature === 1 && geminiBody.generationConfig?.topP === 0.95 && geminiBody.generationConfig?.topK === 64 && geminiBody.generationConfig?.maxOutputTokens === undefined && geminiBody.generationConfig?.thinkingConfig?.includeThoughts === true && ['LOW', 'MEDIUM', 'HIGH'].includes(geminiBody.generationConfig?.thinkingConfig?.thinkingLevel), `${geminiSent?.path} · ${JSON.stringify(geminiBody.generationConfig)} — droidBody in ${AT}/gemini.ts`)
  check('its tools go as parameters in Gemini\'s schema, never as parametersJsonSchema', declared.length > 0 && declared.every((tool: Record<string, unknown>) => tool.parameters !== undefined && tool.parametersJsonSchema === undefined), JSON.stringify(declared).slice(0, 300))
  check('the tool call it answers comes back to the turn', echoed(gemini.rows), `${errorOf(gemini.rows)} · ${JSON.stringify(gemini.rows.map(row => row.message.content)).slice(0, 300)}`)
  const call = callsOf(gemini.rows)[0]
  const history = [api.createUserMessage({ content: 'Call the echo tool with hello.' }), ...(gemini.rows as never[]), api.createUserMessage({ content: [{ type: 'tool_result', tool_use_id: call?.id ?? 'none', content: 'hello' }] })]
  const followed = await ask('gemini-3.8-flash', history)
  const followedContents: { role?: string; parts?: Record<string, any>[] }[] = bodyOf(followed.sent.at(-1)).contents ?? []
  const replayedCall = followedContents.flatMap(content => (content.role === 'model' ? (content.parts ?? []) : [])).find(part => part.functionCall !== undefined)
  check('the next turn sends the call back with the skip signature and its result, and the answer is read', textOf(followed.rows) === 'echoed hello' && replayedCall?.functionCall?.name === 'WarmthEcho' && replayedCall.thoughtSignature === 'skip_thought_signature_validator' && followedContents.at(-1)?.parts?.some(part => part.functionResponse?.name === 'WarmthEcho') === true, `${errorOf(followed.rows)} · ${JSON.stringify(followedContents).slice(0, 400)} — streamGeminiContent through ${AT}/gemini.ts`)

  console.log('\n4 · the account signs in again with its inference region in the EU')
  inference = 'eu'
  const again = await runSignIn(signIn, surface)
  await refreshCompatCatalogues({ name: 'factory-droid', force: true })
  const endpoint = configuredCompatEndpoints().find(each => each.name === 'factory-droid')
  const euRows: string[] = endpoint === undefined ? [] : compatEndpointModelIds(endpoint)
  check('read again, the list holds only what the EU serves: Gemini 3.8 Flash, GLM and the GPT rows', again.ok && euRows.includes('gemini-3.8-flash') && !euRows.includes('gemini-3.1-pro-preview') && !euRows.includes('kimi-k3') && !euRows.includes('grok-4.7'), `${again.words} · ${euRows.join(', ')} — SEATS in ${AT}/turn.ts`)
  const unlisted = await ask('gemini-3.1-pro-preview')
  check('a turn on a seed the EU does not serve is refused before a request: the endpoint does not list it', unlisted.sent.length === 0 && errorOf(unlisted.rows).includes("is not listed by endpoint 'factory-droid'"), `${unlisted.sent.length} requests · ${errorOf(unlisted.rows)}`)
  const standing = standingSignIn(signIn)
  const wire = standing.state === 'signed-in' ? signIn.wire?.(standing.login) : undefined
  let reached = 0
  const counting = (async () => {
    reached++
    return new Response('{}')
  }) as unknown as typeof fetch
  const chatRefusal = await (wire?.wrap?.(counting, new Map()) ?? counting)('https://api.factory.ai/api/llm/o/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'kimi-k3', messages: [] }) }).then(() => 'sent', (error: unknown) => (error instanceof Error ? error.message : String(error)))
  const geminiEvents: CompatStreamEvent[] = []
  for await (const event of wire?.stream?.({ url: '', apiKey: 'unread', request: { model: 'gemini-3.1-pro-preview', messages: [] } }, [], { fetch: counting } as unknown as SignInIo) ?? []) geminiEvents.push(event)
  const fault = geminiEvents[0]?.type === 'stream-fault' ? geminiEvents[0].fault.message : JSON.stringify(geminiEvents[0])
  check('on a list read before the region changed, the module itself refuses a chat seed and a Gemini seed the EU does not serve, in words, before a request', reached === 0 && chatRefusal === "Factory does not serve kimi-k3 in this account's region; choose another model." && fault === "Factory does not serve gemini-3.1-pro-preview in this account's region; choose another model.", `${reached} requests · ${chatRefusal} · ${fault} — upstreamOf in ${AT}/turn.ts, wrap in ${AT}/signIn.ts, droidGemini in ${AT}/gemini.ts`)
  const flash = await ask('gemini-3.8-flash')
  check('a Gemini seed the region serves still runs, google named', echoed(flash.rows) && identified(flash.sent.at(-1), 'google'), `${errorOf(flash.rows)} · ${header(flash.sent.at(-1), 'x-api-provider')}`)
  check('nothing left loopback', stray.length === 0, stray.join(', '))
} finally {
  globalThis.fetch = fetchBefore
  standIns.close()
  engine.close()
}
console.log(failures === 0 ? `\nFACTORY DROID TURNS GREEN — ${passes} checks` : `\nFACTORY DROID TURNS RED — ${failures} failing of ${passes + failures}`)
process.exit(failures === 0 ? 0 : 1)

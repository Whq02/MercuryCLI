#!/usr/bin/env bun
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { z } from 'zod/v4'
import { removeScratch } from '../lib/removeScratch.ts'
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'
delete process.env.MERCURY_HOME
const proofHome = mkdtempSync(join(tmpdir(), 'prove-devin-wire-'))
process.env.MERCURY_CONFIG_DIR = proofHome
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
for (const key of [...ALL_PROVIDER_CREDENTIAL_ENV_VARS, 'WINDSURF_API_KEY', 'DEVIN_API_KEY', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'ANTHROPIC_BASE_URL']) delete process.env[key]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_BUSY_RETRY_SCALE = '0.02'

const FIX = "change Devin's road in src/models/roads/devin (devinCodec.ts for a field, devinFrames.ts for a frame, devinClient.ts for the stream and what a Connect code means, devinCatalogue.ts for the list, devinCallModel.ts for the turn and what marks a sign-in) or the id space in src/models/roads/idSpaces.ts, whichever this check names"
let passed = 0
let failed = 0
async function check(label: string, probe: () => unknown): Promise<void> {
  let ok = false
  let detail = ''
  try {
    ok = Boolean(await probe())
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error)
  }
  if (ok) passed++
  else failed++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) console.log(`         ${FIX}`)
}
async function tried<T>(work: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await work()
  } catch (error) {
    console.log(`  (setup: ${error instanceof Error ? error.message : String(error)})`)
    return undefined
  }
}

const varint = (value: number): number[] => {
  const out: number[] = []
  let rest = value
  while (rest > 127) {
    out.push((rest % 128) + 128)
    rest = Math.floor(rest / 128)
  }
  out.push(rest)
  return out
}
const num = (field: number, value: number): Buffer => Buffer.from([...varint(field * 8), ...varint(value)])
const str = (field: number, value: string | Buffer): Buffer => {
  const bytes = Buffer.from(value)
  return Buffer.concat([Buffer.from([...varint(field * 8 + 2), ...varint(bytes.length)]), bytes])
}
const msg = (field: number, ...parts: Buffer[]): Buffer => str(field, Buffer.concat(parts))
interface Seen { field: number; value: number | Buffer }
function fields(bytes: Buffer): Seen[] {
  const out: Seen[] = []
  let at = 0
  const readVarint = (): number => {
    let value = 0
    let scale = 1
    for (;;) {
      const byte = bytes[at++]!
      value += (byte & 127) * scale
      if (byte < 128) return value
      scale *= 128
    }
  }
  while (at < bytes.length) {
    const key = readVarint()
    const wire = key % 8
    const field = Math.floor(key / 8)
    if (wire === 0) out.push({ field, value: readVarint() })
    else if (wire === 2) {
      const length = readVarint()
      out.push({ field, value: bytes.subarray(at, at + length) })
      at += length
    } else {
      const length = wire === 1 ? 8 : 4
      out.push({ field, value: bytes.subarray(at, at + length) })
      at += length
    }
  }
  return out
}
const every = (list: Seen[], field: number): Array<number | Buffer> => list.filter(seen => seen.field === field).map(seen => seen.value)
const one = (list: Seen[], field: number): number | Buffer | undefined => every(list, field)[0]
const text = (list: Seen[], field: number): string | undefined => {
  const value = one(list, field)
  return Buffer.isBuffer(value) ? value.toString('utf8') : undefined
}
const sub = (list: Seen[], field: number): Seen[] => fields(one(list, field) as Buffer)
const subs = (list: Seen[], field: number): Seen[][] => every(list, field).map(value => fields(value as Buffer))
const frame = (payload: Buffer, flag = 0): Buffer => {
  const head = Buffer.alloc(5)
  head[0] = flag
  head.writeUInt32BE(payload.length, 1)
  return Buffer.concat([head, payload])
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const model = (uid: string, label: string, opts: { window?: number; out?: number; images?: boolean; parallel?: boolean; display?: number; disabled?: boolean; router?: boolean; harness?: string } = {}): Buffer =>
  msg(1,
    str(1, label),
    ...(opts.disabled ? [num(4, 1)] : []),
    ...(opts.images ? [num(5, 1)] : []),
    num(18, opts.window ?? 200_000),
    str(22, uid),
    msg(23,
      msg(6, ...(opts.images ? [num(11, 1)] : []), num(12, 1), ...(opts.parallel ? [num(21, 1)] : [])),
      num(13, opts.out ?? 64_000),
      ...(opts.harness ? [str(20, opts.harness)] : []),
      num(22, opts.display ?? 7),
      ...(opts.router ? [num(25, 1)] : []),
    ),
  )
const CATALOGUE = Buffer.concat([
  model('claude-fixture-4', 'Claude Fixture 4', { images: true, parallel: true }),
  model('swe-fixture', 'SWE Fixture', { window: 128_000, out: 32_000 }),
  model('gemini-fixture-3', 'Gemini Fixture 3', { window: 1_000_000, images: true, parallel: true }),
  model('retired-fixture', 'Retired Fixture', { disabled: true }),
  model('hidden-fixture-a', 'Hidden Fixture A', { display: 4 }),
  model('hidden-fixture-b', 'Hidden Fixture B', { display: 6 }),
  model('fusion-claude-fixture-4-sidekick-swe-fixture', 'Fusion Pairing'),
  model('adaptive', 'Adaptive', { display: 3, router: true }),
  model('router-fixture', 'Router Fixture', { display: 3, router: true, harness: 'cascade' }),
  model('claude-fixture-4', 'Claude Fixture 4 again', { images: true, parallel: true }),
  msg(3, str(3, 'swe-fixture')),
])
const DAILY_RESET = 1_800_000_000
const WEEKLY_RESET = 1_800_500_000
const STATUS = Buffer.concat([
  msg(1, str(7, 'fixture@devin.invalid'), msg(13, num(14, 80), num(15, 35), num(17, DAILY_RESET), num(18, WEEKLY_RESET))),
  msg(2, str(2, 'Fixture Pro')),
])

const KEY = 'proof-key-devin-wire-fixture-not-a-real-key'
const tokenOf = (n: number): string => `eyJmaXh0dXJl${n}.ZGV2aW4td2lyZS1wcm9vZg${n}.bm90LWEtcmVhbC10b2tlbg${n}`
interface Call { path: string; contentType: string | null; protocol: string | null; authorization: string | null; flag: number; declared: number; carried: number; top: Seen[] }
const unary: Call[] = []
const chats: Call[] = []
interface Answer { status: number; body: string; type: string }
const json = (status: number, code: string, message: string): Answer => ({ status, body: JSON.stringify({ code, message }), type: 'application/json' })
const stand = { chat: 'text' as 'text' | 'tools' | 'truncated' | 'auth' | 'trailer', list: 200, minted: 0, refusal: null as Answer | null, ending: null as { code: string; message: string } | null, listAnswer: null as Answer | null, listDelayMs: 0 }
const SESSION_TOKEN = (): string => tokenOf(stand.minted)

function chatFrames(): Buffer[] {
  const usage = msg(7, num(2, 28), num(3, 103), num(4, 3), num(5, 4))
  if (stand.chat === 'tools') {
    return [
      frame(msg(6, str(1, 'call_fixture_1'), str(2, 'FixtureEcho'), str(3, '{"text":'))),
      frame(msg(6, str(1, 'call_fixture_1'), str(3, '{"text":"hel'))),
      frame(msg(6, str(1, 'call_fixture_1'), str(3, 'lo"}'))),
      frame(usage),
      frame(Buffer.from('{}'), 2),
    ]
  }
  if (stand.ending !== null) return [frame(Buffer.from(JSON.stringify({ error: stand.ending })), 2)]
  if (stand.chat === 'truncated') return [frame(str(3, 'DEVIN-PARTIAL'))]
  if (stand.chat === 'trailer') return [frame(str(3, 'DEVIN-PARTIAL')), frame(Buffer.from(JSON.stringify({ error: { code: 'resource_exhausted', message: 'quota exhausted' } })), 2)]
  return [
    frame(str(9, 'Reading the fixture.')),
    frame(str(3, 'DEVIN-')),
    frame(gzipSync(str(3, 'FIXTURE-')), 1),
    frame(Buffer.concat([str(3, 'SETTLED'), str(23, 'claude-fixture-4-served')])),
    frame(usage),
    frame(Buffer.from('{}'), 2),
  ]
}

const standIn = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req: Request) {
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/auth/cli/token') return Response.json({ token: tokenOf(++stand.minted) })
    if (req.method !== 'POST') return new Response('not a Devin address', { status: 404 })
    const body = Buffer.from(await req.arrayBuffer())
    const seen = { path: url.pathname, contentType: req.headers.get('content-type'), protocol: req.headers.get('connect-protocol-version'), authorization: req.headers.get('authorization') }
    if (url.pathname === '/exa.api_server_pb.ApiServerService/GetChatMessage') {
      chats.push({ ...seen, flag: body[0]!, declared: body.readUInt32BE(1), carried: body.length - 5, top: fields(body.subarray(5)) })
      if (stand.refusal !== null) return new Response(stand.refusal.body, { status: stand.refusal.status, headers: { 'content-type': stand.refusal.type } })
      if (stand.chat === 'auth') return Response.json({ code: 'unauthenticated', message: 'invalid token' }, { status: 401 })
      const bytes = Buffer.concat(chatFrames())
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.subarray(at, at + 7))
          controller.close()
        },
      }), { headers: { 'content-type': 'application/connect+proto' } })
    }
    unary.push({ ...seen, flag: 0, declared: body.length, carried: body.length, top: fields(body) })
    if (stand.list !== 200) return Response.json({ code: 'unauthenticated', message: 'invalid token' }, { status: stand.list })
    if (url.pathname === '/exa.api_server_pb.ApiServerService/GetCliModelConfigs') {
      if (stand.listDelayMs > 0) await new Promise(resolve => setTimeout(resolve, stand.listDelayMs))
      if (stand.listAnswer !== null) return new Response(stand.listAnswer.body, { status: stand.listAnswer.status, headers: { 'content-type': stand.listAnswer.type } })
      return new Response(CATALOGUE, { headers: { 'content-type': 'application/proto' } })
    }
    if (url.pathname === '/exa.seat_management_pb.SeatManagementService/GetUserStatus') return new Response(gzipSync(STATUS), { headers: { 'content-type': 'application/proto' } })
    return new Response('not a Devin address', { status: 404 })
  },
})
const origin = `http://127.0.0.1:${standIn.port}`
process.env.MERCURY_DEVIN_SERVER_BASE = origin
process.env.MERCURY_DEVIN_API_BASE = origin
process.env.MERCURY_DEVIN_AUTH_BASE = `${origin}/auth/cli/continue`
process.env.WINDSURF_API_KEY = KEY

const loopbackFetch = globalThis.fetch
const outside: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (target.hostname !== '127.0.0.1') {
    outside.push(target.href)
    throw new Error(`this proof reaches no network: ${target.host}`)
  }
  return loopbackFetch(input, init)
}) as typeof fetch

console.log('============================================================')
console.log(" PROVIDER-COMPAT — Devin's models and the model turn (loopback stand-in, Connect frames)")
console.log('============================================================')

const { declaredRouteOf } = await import('../../src/models/roads/routeLaw.ts')
const { PROVIDER_ID_SPACES } = await import('../../src/models/roads/idSpaces.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
const { resolvePrimaryAgentBackend } = await import('../../src/models/roads/primaryBackend.ts')
const { usageForProvider } = await import('../../src/models/roads/providerUsage.ts')
const { resolveEngineDispatch } = await import('../../src/crew/crewmates/engineDispatch.ts')
const options = await import('../../src/models/catalogue/modelOptions.ts')
const catalogue = await tried(() => import('../../src/models/roads/devin/devinCatalogue.ts'))
const codec = await tried(() => import('../../src/models/roads/devin/devinCodec.ts'))
const client = await tried(() => import('../../src/models/roads/devin/devinClient.ts'))
const accounts = await tried(() => import('../../src/models/roads/devin/devinAccounts.ts'))
const devinSlotsOwner = await tried(() => import('../../src/models/roads/account-slots/devin.ts'))

const tool = { name: 'FixtureEcho', description: async () => 'Echo fixture', prompt: async () => 'Echo fixture', inputSchema: z.object({ text: z.string() }), userFacingName: () => 'FixtureEcho', isEnabled: () => true, isConcurrencySafe: () => true, isReadOnly: () => true }
function params(model = 'devin/claude-fixture-4', messages: Message[] = [createUserMessage({ content: 'hello fixture' })]): Parameters<typeof routedCallModel>[0] {
  return {
    messages, tools: [tool], systemPrompt: asSystemPrompt(['Fixture system']), thinkingConfig: { type: 'disabled' }, signal: new AbortController().signal,
    options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => ({}), agents: [], hasAppendSystemPrompt: false, mcpTools: [] },
  } as never
}
async function run(p = params()): Promise<AssistantMessage[]> {
  const settled: AssistantMessage[] = []
  for await (const event of routedCallModel(p)) if (event.type === 'assistant') settled.push(event as AssistantMessage)
  return settled
}
const blocks = (rows: AssistantMessage[] | undefined) => rows!.flatMap(row => row.message.content)
const textOf = (rows: AssistantMessage[] | undefined): string => blocks(rows).map(block => (block.type === 'text' ? block.text : '')).join('')
const thinkingOf = (rows: AssistantMessage[] | undefined): string => blocks(rows).map(block => (block.type === 'thinking' ? block.thinking : '')).join('')
const said = (rows: AssistantMessage[] | undefined): string => rows!.filter(row => row.isApiErrorMessage).map(row => blocks([row]).map(block => (block.type === 'text' ? block.text : '')).join('')).join(' ')

console.log('\nthe id space')
await check('devin/<model> is its own id space, declared before any request', () =>
  PROVIDER_ID_SPACES.some(space => space.route === 'devin' && space.qualifiedPrefix === 'devin/') && declaredRouteOf('devin/claude-fixture-4') === 'devin' && declaredRouteOf('claude-fixture-4') !== 'devin')
await check('a credential is configured, not yet a proven turn', () => resolvePrimaryAgentBackend('devin/claude-fixture-4')?.readiness().state === 'configured')

console.log('\nthe catalogue')
const listed = await tried(() => catalogue!.refreshDevinCatalogue({ force: true }))
const listCall = unary.find(call => call.path === '/exa.api_server_pb.ApiServerService/GetCliModelConfigs')
await check('the list is one unary ConnectRPC call: binary protobuf, protocol version 1, Basic <key>-<key>', () =>
  listCall!.contentType === 'application/proto' && listCall!.protocol === '1' && listCall!.authorization === `Basic ${KEY}-${KEY}`)
await check("its metadata is the catalogue identity: chisel, 0.0.0-dev, the key, and the five model displays", () => {
  const metadata = sub(listCall!.top, 1)
  return text(metadata, 1) === 'chisel' && text(metadata, 2) === '0.0.0-dev' && text(metadata, 3) === KEY && text(metadata, 4) === 'en' && ['darwin', 'linux', 'windows'].includes(text(metadata, 5) ?? '') &&
    text(metadata, 7) === '0.0.0-dev' && text(metadata, 12) === 'chisel' && [...(one(metadata, 30) as Buffer)].join(' ') === '3 4 6 7 8' && listCall!.top.length === 1
})
await check("the rows are the account's models under devin/, its default first; disabled, hidden, paired, duplicate and harness-less router rows are not offered", () =>
  catalogue!.devinCatalogueRows().rows.map(row => row.id).join(' ') === 'devin/swe-fixture devin/claude-fixture-4 devin/gemini-fixture-3 devin/router-fixture' && listed!.models.length === 4)
await check('a row carries its name, window, output ceiling and what it takes', () => {
  const row = catalogue!.devinListedModel(listed!, 'devin/claude-fixture-4')
  const swe = catalogue!.devinListedModel(listed!, 'swe-fixture')
  return row?.label === 'Claude Fixture 4' && row.contextWindow === 200_000 && row.maxOutputTokens === 64_000 && row.images && row.parallelToolCalls && swe?.contextWindow === 128_000 && swe.images === false && swe.parallelToolCalls === false && swe.accountDefault
})
await check('/model lists them under one Devin group', () => {
  const group = options.keyLaneProviderRows().filter(row => row.group === 'Mercury — Devin models')
  return group.map(row => `${row.value}=${row.label}`).join(' | ') === 'devin/swe-fixture=SWE Fixture | devin/claude-fixture-4=Claude Fixture 4 | devin/gemini-fixture-3=Gemini Fixture 3 | devin/router-fixture=Router Fixture' && group[1]!.statedContextWindow === 200_000
})
await check("the account's status is read beside the list, here from a gzipped body: the plan and its daily and weekly quota", () => {
  const usage = usageForProvider('devin')
  const windows = usage.windows.map(window => `${window.label} ${window.usedPct}% ${window.resetsAtMs}`).join(' | ')
  return unary.some(call => call.path === '/exa.seat_management_pb.SeatManagementService/GetUserStatus' && text(sub(call.top, 1), 1) === 'devin-cli') && listed!.status?.email === 'fixture@devin.invalid' &&
    usage.tier === 'Fixture Pro' && windows === `Daily quota 20% ${DAILY_RESET * 1000} | Weekly quota 65% ${WEEKLY_RESET * 1000}`
})

console.log('\na stream that ends without its end frame')
stand.chat = 'truncated'
const cut = await tried(() => run())
console.log(`  ${cut === undefined ? '' : said(cut)}`)
await check('the turn does not complete: its last row is the fault, said beside the partial text', () =>
  chats.length === 1 && cut!.at(-1)!.isApiErrorMessage === true && said(cut) === 'API Error: Devin stream failed (no-end-stream) — Devin closed the stream without its end frame' && textOf(cut!.slice(0, -1)) === 'DEVIN-PARTIAL')
await check('the stream itself ends in a fault and never in a finish', async () => {
  const events: Array<{ type: string; fault?: { kind?: string; code?: string } }> = []
  for await (const event of client!.streamDevinChat({ apiKey: KEY, url: client!.devinChatUrl(origin), request: { model: 'claude-fixture-4', messages: [{ role: 'user', content: 'hello' }] }, turn: { cascadeId: 'fixture', maxOutputTokens: 1_000, disableParallelToolCalls: false } })) events.push(event)
  return events.map(event => event.type).join(' ') === 'text-delta stream-fault' && events[1]!.fault?.kind === 'truncated-stream' && events[1]!.fault.code === 'no-end-stream'
})
await check('a cut turn is not a proven turn', () => resolvePrimaryAgentBackend('devin/claude-fixture-4')?.readiness().state === 'configured')
await check('an error in the end frame is a fault, not an end', async () => {
  stand.chat = 'trailer'
  const events: Array<{ type: string; fault?: { code?: string; inStream?: boolean; message?: string } }> = []
  for await (const event of client!.streamDevinChat({ apiKey: KEY, url: client!.devinChatUrl(origin), request: { model: 'claude-fixture-4', messages: [{ role: 'user', content: 'hello' }] }, turn: { cascadeId: 'fixture', maxOutputTokens: 1_000, disableParallelToolCalls: false } })) events.push(event)
  const fault = events.find(event => event.type === 'stream-fault')?.fault
  return fault?.code === 'connect-resource_exhausted' && fault.inStream === true && fault.message?.includes('quota exhausted') === true && !events.some(event => event.type === 'finish')
})
stand.chat = 'text'

console.log('\na turn with text')
const chatsBeforeText = chats.length
const first = await tried(() => run())
const chat = chats[chatsBeforeText]
await check('the turn is one streaming ConnectRPC call: enveloped binary protobuf, uncompressed, Basic <key>-<key>', () =>
  chats.length === chatsBeforeText + 1 && chat!.contentType === 'application/connect+proto' && chat!.protocol === '1' && chat!.authorization === `Basic ${KEY}-${KEY}` && chat!.flag === 0 && chat!.declared === chat!.carried)
await check("its metadata is the CLI's identity: devin-cli, chisel, 3000.15.14, the key", () => {
  const metadata = sub(chat!.top, 1)
  return text(metadata, 1) === 'devin-cli' && text(metadata, 2) === '3000.15.14' && text(metadata, 3) === KEY && text(metadata, 7) === '3000.15.14' && text(metadata, 12) === 'chisel' && text(metadata, 28) === 'chisel'
})
await check('the system prompt, one user row, the model, the cascade request type and the planner mode ride their fields', () => {
  const rows = subs(chat!.top, 3)
  return (text(chat!.top, 2) ?? '').includes('Fixture system') && rows.length === 1 && one(rows[0]!, 2) === 1 && text(rows[0]!, 3) === 'hello fixture' && UUID.test(text(rows[0]!, 1) ?? '') &&
    one(chat!.top, 7) === 5 && one(chat!.top, 20) === 1 && text(chat!.top, 21) === 'claude-fixture-4' && UUID.test(text(chat!.top, 16) ?? '') && UUID.test(text(chat!.top, 22) ?? '')
})
await check("the configuration carries the model's output ceiling and a temperature of 1, never 0", () => {
  const configuration = sub(chat!.top, 8)
  return one(configuration, 1) === 1 && one(configuration, 2) === 64_000 && (one(configuration, 5) as Buffer).readDoubleLE(0) === 1 && Math.abs((one(configuration, 8) as Buffer).readDoubleLE(0) - 0.95) < 1e-6
})
await check('the tool rides with its name, description and JSON schema; the choice is auto; parallel calls stay on for a model that takes them', () => {
  const tools = subs(chat!.top, 10)
  const schema = JSON.parse(text(tools[0]!, 3) ?? '{}') as { properties?: { text?: { type?: string } } }
  return tools.length === 1 && text(tools[0]!, 1) === 'FixtureEcho' && text(tools[0]!, 2) === 'Echo fixture' && schema.properties?.text?.type === 'string' && text(sub(chat!.top, 12), 1) === 'auto' && one(sub(chat!.top, 13), 1) === 1 && one(chat!.top, 11) === undefined
})
await check('text arrives across frames, one of them gzipped, and the turn completes at the end frame', () => textOf(first) === 'DEVIN-FIXTURE-SETTLED' && said(first) === '')
await check('thinking arrives as thinking', () => thinkingOf(first) === 'Reading the fixture.')
await check('usage is counted: fresh input, cache read, cache write and output apart', () => {
  const usage = first!.at(-1)!.message.usage
  return usage.input_tokens === 28 && usage.cache_read_input_tokens === 4 && usage.cache_creation_input_tokens === 3 && usage.output_tokens === 103
})
await check('readiness advances only after a turn settled', () => resolvePrimaryAgentBackend('devin/claude-fixture-4')?.readiness().state === 'ready')

console.log('\na turn with a tool call and its result')
stand.chat = 'tools'
const called = await tried(() => run())
await check('fragments in both shapes Devin sends (a longer prefix, then a bare piece) make one call', () => {
  const uses = blocks(called).filter(block => block.type === 'tool_use')
  const use = uses[0] as { id?: string; name?: string; input?: { text?: string } } | undefined
  return uses.length === 1 && use?.id === 'call_fixture_1' && use.name === 'FixtureEcho' && use.input?.text === 'hello' && said(called) === ''
})
stand.chat = 'text'
const answered = await tried(() => run(params(undefined, [createUserMessage({ content: 'hello fixture' }), ...called!, createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'call_fixture_1', content: 'hello' }] })])))
await check('the next request replays the call on an assistant row and the result on a tool row, tied by the id', () => {
  const rows = subs(chats.at(-1)!.top, 3)
  const assistant = rows.find(row => one(row, 2) === 2)
  const result = rows.find(row => one(row, 2) === 4)
  const call = sub(assistant!, 6)
  return rows.length === 3 && one(rows[0]!, 2) === 1 && text(call, 1) === 'call_fixture_1' && text(call, 2) === 'FixtureEcho' && text(call, 3) === '{"text":"hello"}' && text(result!, 7) === 'call_fixture_1' && text(result!, 3) === 'hello'
})
await check('the conversation keeps one cascade id across its requests and the turn completes', () => text(chats.at(-1)!.top, 16) === text(chat!.top, 16) && text(chats.at(-1)!.top, 22) !== text(chat!.top, 22) && textOf(answered) === 'DEVIN-FIXTURE-SETTLED' && said(answered) === '')
await tried(() => run(params('devin/swe-fixture')))
await check('a model that takes one call at a time is told so', () => text(chats.at(-1)!.top, 21) === 'swe-fixture' && one(chats.at(-1)!.top, 11) === 1 && one(sub(chats.at(-1)!.top, 8), 2) === 32_000)
await check('a Gemini-routed model gets a schema without type arrays; another model gets the schema as written', () => {
  const request = { model: 'gemini-fixture-3', messages: [{ role: 'user' as const, content: 'hello' }], tools: [{ type: 'function' as const, function: { name: 'Count', description: 'Counts', parameters: { type: 'object', properties: { n: { type: ['number', 'null'] } } } } }] }
  const turn = { token: KEY, cascadeId: 'fixture', maxOutputTokens: 1_000, disableParallelToolCalls: false }
  const schemaFor = (modelUid: string): { properties: { n: { type: unknown } } } => JSON.parse(text(sub(fields(codec!.encodeDevinChatRequest(request as never, { ...turn, modelUid })), 10), 3)!)
  return schemaFor('gemini-fixture-3').properties.n.type === 'number' && JSON.stringify(schemaFor('claude-fixture-4').properties.n.type) === '["number","null"]'
})
await check('a call id Devin would refuse is replaced by a stable one of 40 characters at most', () => {
  const long = `toolu_${'x'.repeat(60)}`
  const mapped = codec!.devinToolCallId(long)
  return codec!.devinToolCallId('call_fixture_1') === 'call_fixture_1' && mapped.length <= 40 && /^[A-Za-z0-9_-]+$/.test(mapped) && mapped === codec!.devinToolCallId(long) && codec!.devinToolCallId('call.with.dots') !== 'call.with.dots'
})

console.log('\na 401')
stand.chat = 'auth'
const chatsBeforeRefusal = chats.length
const refusedTurn = await tried(() => run())
console.log(`  ${refusedTurn === undefined ? '' : said(refusedTurn)}`)
await check('the turn is refused once and says to sign in again', () =>
  chats.length === chatsBeforeRefusal + 1 && refusedTurn!.some(row => row.error === 'authentication_failed') && said(refusedTurn) === 'API Error: Devin rejected the credential (connect-unauthenticated: invalid token) — sign in again with /logins devin, or set a valid WINDSURF_API_KEY.' && refusedTurn!.length === 1)
delete process.env.WINDSURF_API_KEY
await tried(async () => {
  const handles = accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true })
  handles.completeWithRedirect('fixture-code')
  await handles.result
})
const expiredTurn = await tried(() => run())
await check("with a sign-in as the credential, the 401 marks that sign-in expired and the Logins row says so", () => {
  const slot = devinSlotsOwner!.devinSlots().find(candidate => candidate.id === 'devin:sign-in')
  return chats.at(-1)!.authorization === `Basic devin-session-token$${SESSION_TOKEN()}-devin-session-token$${SESSION_TOKEN()}` && text(sub(chats.at(-1)!.top, 1), 3) === `devin-session-token$${SESSION_TOKEN()}` &&
    expiredTurn!.some(row => row.error === 'authentication_failed') && accounts!.readDevinSignIn()?.expiredMessage !== undefined && accounts!.resolveDevinCredential() === undefined && slot?.expired === true && !said(expiredTurn).includes(SESSION_TOKEN())
})
const unsigned = await tried(() => run())
console.log(`  ${unsigned === undefined ? '' : said(unsigned)}`)
await check("the next turn of that sign-in sends nothing and says it is expired, in the row's own words, not that none is detected", () => chats.length === chatsBeforeRefusal + 2 && said(unsigned) === "API Error: Devin sign-in expired — /logins devin signs in again. Model 'devin/claude-fixture-4' cannot run.")
stand.chat = 'text'
process.env.WINDSURF_API_KEY = `${KEY}-refused-on-the-list`
stand.list = 401
const listRefused = await tried(() => run())
console.log(`  ${listRefused === undefined ? '' : said(listRefused)}`)
await check('a credential the model list refuses stops the turn before any request, with the same remedy', () =>
  chats.length === chatsBeforeRefusal + 2 && listRefused!.some(row => row.error === 'authentication_failed') && said(listRefused).includes('Devin refused the credential') && said(listRefused).includes('sign in again with /logins devin'))
stand.list = 200
process.env.WINDSURF_API_KEY = KEY

console.log('\nan answer that is not about the credential leaves a sign-in in use')
const refusals = await import('../../src/models/roads/signInRefusal.ts')
delete process.env.WINDSURF_API_KEY
const signIn = async (): Promise<void> => {
  accounts!.disconnectDevinSignIn()
  const handles = accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true })
  handles.completeWithRedirect('fixture-code')
  await handles.result
}
const inUse = (): boolean => accounts!.resolveDevinCredential()?.source === 'sign-in' && accounts!.readDevinSignIn()?.expiredMessage === undefined && refusals.readSignInRefusal('devin') === undefined
const REVOKED = 'the session token was revoked by an administrator'
const NOT_THE_CREDENTIAL: Array<{ label: string; how?: string; refusal?: Answer; ending?: { code: string; message: string }; requests: number; words: RegExp }> = [
  { label: 'HTTP 401 permission_denied (a model the plan lacks)', refusal: json(401, 'permission_denied', 'This model is no longer available for your account'), requests: 1, words: /^API Error: Devin stream failed \(connect-permission_denied\) — This model is no longer available for your account$/ },
  { label: 'HTTP 403 permission_denied (the tool-description gate)', refusal: json(403, 'permission_denied', 'Unable to process request due to an MCP configuration issue.'), requests: 1, words: /^API Error: Devin stream failed \(connect-permission_denied\) — Unable to process request due to an MCP configuration issue\.$/ },
  { label: 'permission_denied in the end frame (a content block)', ending: { code: 'permission_denied', message: 'Your request was blocked by our content policy.' }, requests: 1, words: /^API Error: Devin stream failed \(connect-permission_denied\) — Your request was blocked by our content policy\.$/ },
  { label: 'HTTP 401 around invalid_argument', refusal: json(401, 'invalid_argument', 'There is an issue with this request, please try a different model.'), requests: 1, words: /^API Error: Devin stream failed \(connect-invalid_argument\) — There is an issue with this request, please try a different model\.$/ },
  { label: "HTTP 403 with a gateway's page and no Connect error", refusal: { status: 403, body: '<html><body>Access denied by the gateway</body></html>', type: 'text/html' }, requests: 1, words: /^API Error: Devin stream failed \(http-403\) — HTTP 403$/ },
  { label: 'HTTP 401 with no Connect error', refusal: { status: 401, body: '', type: 'text/plain' }, requests: 1, words: /^API Error: Devin rejected the credential \(http-401: HTTP 401\) — sign in again with \/logins devin, or set a valid WINDSURF_API_KEY\.$/ },
  { label: 'HTTP 403 permission_denied whose words say a token was revoked', refusal: json(403, 'permission_denied', REVOKED), requests: 1, words: /^API Error: Devin stream failed \(connect-permission_denied\) — the session token was revoked by an administrator$/ },
  { label: 'the same words on permission_denied in the end frame', ending: { code: 'permission_denied', message: REVOKED }, requests: 1, words: /^API Error: Devin stream failed \(connect-permission_denied\) — the session token was revoked by an administrator$/ },
  { label: "HTTP 400 with a gateway's JSON that carries no code of Connect's", how: 'said at once by its status', refusal: { status: 400, body: '{"message":"Bad request at the gateway"}', type: 'application/json' }, requests: 1, words: /^API Error: Devin stream failed \(http-400\) — HTTP 400$/ },
  { label: "HTTP 503 with a gateway's JSON that carries no code of Connect's", how: 'retried as busy by its status', refusal: { status: 503, body: '{"message":"Service Unavailable"}', type: 'application/json' }, requests: 7, words: /^API Error: Devin stayed busy through 6 retries over [^—]+ — Devin stream failed \(http-503\) — HTTP 503$/ },
  { label: 'HTTP 401 around unavailable (a transient fault): retried as busy', refusal: json(401, 'unavailable', 'upstream capacity, please retry shortly'), requests: 7, words: /^API Error: Devin stayed busy through 6 retries over [^—]+ — Devin stream failed \(connect-unavailable\) — upstream capacity, please retry shortly$/ },
]
for (const scene of NOT_THE_CREDENTIAL) {
  await tried(signIn)
  await tried(() => catalogue!.refreshDevinCatalogue({ force: true }))
  stand.refusal = scene.refusal ?? null
  stand.ending = scene.ending ?? null
  const before = chats.length
  const rows = await tried(() => run())
  const sent = chats.length - before
  console.log(`  ${rows === undefined ? '' : said(rows)}`)
  stand.refusal = null
  stand.ending = null
  const next = await tried(() => run())
  await check(`${scene.label}: ${scene.how ?? 'said as Devin said it'}, the sign-in stays in use, and the next turn is sent`, () => sent === scene.requests && scene.words.test(said(rows)) && inUse() && textOf(next) === 'DEVIN-FIXTURE-SETTLED' && said(next) === '')
}
await tried(signIn)
await tried(() => catalogue!.refreshDevinCatalogue({ force: true }))
stand.ending = { code: 'unauthenticated', message: 'invalid api key' }
const endedUnauthenticated = await tried(() => run())
stand.ending = null
await check('unauthenticated in the end frame marks the sign-in, as on HTTP 401', () => endedUnauthenticated!.some(row => row.error === 'authentication_failed') && accounts!.readDevinSignIn()?.expiredMessage !== undefined && accounts!.resolveDevinCredential() === undefined)

console.log('\nthe model list answers a sign-in at a turn')
for (const [label, answer, words] of [
  ['403 permission_denied', json(403, 'permission_denied', 'This model is no longer available for your account'), "Devin's model list could not be read: HTTP 403 permission_denied: This model is no longer available for your account"],
  ["403 with a gateway's page", { status: 403, body: '<html><body>Access denied by the gateway</body></html>', type: 'text/html' }, "Devin's model list could not be read: HTTP 403"],
] as Array<[string, Answer, string]>) {
  await tried(signIn)
  stand.listAnswer = answer
  const before = chats.length
  const rows = await tried(() => run())
  const snapshot = catalogue!.getCachedDevinCatalogue()
  stand.listAnswer = null
  await check(`${label}: the sign-in stays in use and the turn is sent for Devin to answer, under the note that the list is unavailable`, () => chats.length === before + 1 && textOf(rows) === "Devin model list unavailable — the named id 'claude-fixture-4' is sent for Devin to decide.DEVIN-FIXTURE-SETTLED" && said(rows) === '' && inUse() && snapshot?.lastError === words && snapshot.credentialRefused === undefined)
}
await tried(signIn)
stand.listAnswer = json(401, 'unauthenticated', 'invalid api key')
const chatsBeforeListRefusal = chats.length
const listRefusedSignIn = await tried(() => run())
stand.listAnswer = null
console.log(`  ${listRefusedSignIn === undefined ? '' : said(listRefusedSignIn)}`)
await check('401 unauthenticated: the turn sends nothing and says what Devin refused and how to sign in again; the sign-in is marked', () =>
  chats.length === chatsBeforeListRefusal && said(listRefusedSignIn) === 'API Error: Devin refused the credential (HTTP 401 unauthenticated: invalid api key) — sign in again with /logins devin, or set a valid WINDSURF_API_KEY.' &&
  listRefusedSignIn!.some(row => row.error === 'authentication_failed') && accounts!.readDevinSignIn()?.expiredMessage === 'Devin refused the credential (HTTP 401 unauthenticated: invalid api key)')
const afterListRefusal = await tried(() => run())
await check('and the turn after that says the sign-in is expired', () => chats.length === chatsBeforeListRefusal && said(afterListRefusal) === "API Error: Devin sign-in expired — /logins devin signs in again. Model 'devin/claude-fixture-4' cannot run.")

console.log('\na spent plan, and the codes Connect does not retry')
const QUOTA = 'Your daily usage quota has been exhausted. Visit https://app.devin.ai/settings/usage'
const PLAN_SENTENCE = `API Error: Devin reports the account out of credit (connect-failed_precondition: ${QUOTA}) — the Devin plan has no quota left for this model — check the plan at app.devin.ai, then retry; /model picks another model meanwhile.`
for (const scene of [
  { label: "failed_precondition with a quota's words in the end frame: the plan sentence at once", ending: { code: 'failed_precondition', message: QUOTA }, words: PLAN_SENTENCE, error: 'billing_error' },
  { label: 'the same on HTTP 400: the plan sentence at once', refusal: json(400, 'failed_precondition', QUOTA), words: PLAN_SENTENCE, error: 'billing_error' },
  { label: 'HTTP 402, whatever code it carries: the plan sentence at once', refusal: json(402, 'resource_exhausted', 'payment required'), words: 'API Error: Devin reports the account out of credit (connect-resource_exhausted: payment required) — the Devin plan has no quota left for this model — check the plan at app.devin.ai, then retry; /model picks another model meanwhile.', error: 'billing_error' },
  { label: 'failed_precondition with other words: said once, not retried', ending: { code: 'failed_precondition', message: 'the cascade is closed' }, words: 'API Error: Devin stream failed (connect-failed_precondition) — the cascade is closed', error: 'invalid_request' },
  { label: 'out_of_range: said once, not retried', ending: { code: 'out_of_range', message: 'the prompt is past the window' }, words: 'API Error: Devin stream failed (connect-out_of_range) — the prompt is past the window', error: 'invalid_request' },
  { label: 'unimplemented: said once, not retried as busy', ending: { code: 'unimplemented', message: 'this model does not take tools' }, words: 'API Error: Devin stream failed (connect-unimplemented) — this model does not take tools', error: 'server_error' },
] as Array<{ label: string; refusal?: Answer; ending?: { code: string; message: string }; words: string; error: string }>) {
  await tried(signIn)
  await tried(() => catalogue!.refreshDevinCatalogue({ force: true }))
  stand.refusal = scene.refusal ?? null
  stand.ending = scene.ending ?? null
  const before = chats.length
  const rows = await tried(() => run())
  const sent = chats.length - before
  stand.refusal = null
  stand.ending = null
  console.log(`  ${rows === undefined ? '' : said(rows)}`)
  await check(scene.label, () => sent === 1 && said(rows) === scene.words && rows!.some(row => row.error === scene.error) && inUse())
}

console.log("\nwhere Mercury says the sign-in expired it is marked")
await tried(signIn)
await tried(() => catalogue!.refreshDevinCatalogue({ force: true }))
stand.refusal = json(401, 'unauthenticated', REVOKED)
const revoked = await tried(() => run())
stand.refusal = null
console.log(`  ${revoked === undefined ? '' : said(revoked)}`)
await check('unauthenticated whose words say a token was revoked: the lane says the sign-in expired, and it is marked', () =>
  said(revoked) === 'API Error: Devin sign-in expired — switch providers (/model) or reconnect (/logins devin)' && accounts!.readDevinSignIn()?.expiredMessage !== undefined && accounts!.resolveDevinCredential() === undefined)

console.log("\na gateway's JSON error that carries no code of Connect's")
const faultOf = async (answer: Answer): Promise<string> => {
  stand.refusal = answer
  let fault: unknown
  for await (const event of client!.streamDevinChat({ apiKey: KEY, url: client!.devinChatUrl(origin), request: { model: 'claude-fixture-4', messages: [{ role: 'user', content: 'hello' }] }, turn: { cascadeId: 'proof', maxOutputTokens: 1000, disableParallelToolCalls: false } } as never) as AsyncIterable<{ type: string; fault?: unknown }>) if (event.type === 'stream-fault') fault = event.fault
  stand.refusal = null
  return JSON.stringify(fault)
}
await check('under 400, 401, 403, 404, 429, 500 and 503 a bare message, a numeric code, a code Connect lacks and the OpenAI shape are each the fault a body with no JSON is under that status: its class, its retry and its words', async () => {
  const differing: string[] = []
  for (const status of [400, 401, 403, 404, 429, 500, 503]) {
    const bare = await faultOf({ status, body: '', type: 'text/plain' })
    for (const body of ['{"message":"Service Unavailable"}', '{"code":16,"message":"invalid api key"}', '{"code":"policy_violation","message":"blocked"}', '{"error":{"message":"Incorrect API key","type":"invalid_request_error","code":"invalid_api_key"}}']) {
      const fault = await faultOf({ status, body, type: 'application/json' })
      if (fault !== bare) differing.push(`${status} ${body} is ${fault}, not ${bare}`)
    }
  }
  console.log(`  ${differing.length} of 28 differ${differing.length > 0 ? `: ${differing[0]!.slice(0, 200)}` : ''}`)
  return differing.length === 0
})
await check("a code of Connect's keeps its own class under any status: unavailable under 400 is retried, invalid_argument under 503 is not", async () =>
  (await faultOf(json(400, 'unavailable', 'upstream capacity'))).includes('"retryable":true') && (await faultOf(json(503, 'invalid_argument', 'a bad request'))).includes('"retryable":false'))

console.log('\na marked sign-in with a stored key beside it')
const secrets = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
const STORED_KEY = `${KEY}-stored`
const ON_STORED_KEY = 'Devin sign-in expired — this turn runs on the stored API key and is billed to it; reconnect (/logins devin)'
await tried(signIn)
await tried(() => secrets.writeStoredDevinApiKey(STORED_KEY))
await tried(() => catalogue!.refreshDevinCatalogue({ force: true }))
stand.refusal = json(401, 'unauthenticated', 'invalid api key')
await tried(() => run())
stand.refusal = null
const onStoredKey = await tried(() => run())
console.log(`  ${onStoredKey === undefined ? '' : textOf(onStoredKey)}`)
await check('the next turn is sent on the stored key and says so first, in the sentence the other roads say', () =>
  chats.at(-1)!.authorization === `Basic ${STORED_KEY}-${STORED_KEY}` && textOf(onStoredKey) === `${ON_STORED_KEY}DEVIN-FIXTURE-SETTLED` && said(onStoredKey) === '')
const onStoredKeyAgain = await tried(() => run(params(undefined, [createUserMessage({ content: 'hello fixture' }), ...onStoredKey!, createUserMessage({ content: 'hello again' })])))
await check('and says it once in a conversation', () => textOf(onStoredKeyAgain) === 'DEVIN-FIXTURE-SETTLED' && chats.at(-1)!.authorization === `Basic ${STORED_KEY}-${STORED_KEY}`)
await tried(() => secrets.writeStoredDevinApiKey(null))

console.log('\na model list that takes longer than five seconds')
await tried(() => accounts!.disconnectDevinSignIn())
process.env.WINDSURF_API_KEY = `${KEY}-slow-list`
stand.listDelayMs = 5_500
const slowStarted = Date.now()
const slow = await tried(() => run(params('devin/swe-fixture')))
stand.listDelayMs = 0
await check("the turn waits for it and is sent with the list's facts: the model's output ceiling and its one call at a time", () =>
  Date.now() - slowStarted >= 5_500 && textOf(slow) === 'DEVIN-FIXTURE-SETTLED' && one(sub(chats.at(-1)!.top, 8), 2) === 32_000 && one(chats.at(-1)!.top, 11) === 1 && text(chats.at(-1)!.top, 21) === 'swe-fixture')
process.env.WINDSURF_API_KEY = KEY

console.log('\nids the account does not list')
const chatsBeforeUnlisted = chats.length
for (const [id, words] of [['devin/missing-fixture', "model 'missing-fixture' is not offered by the WINDSURF_API_KEY (env) live catalogue"], ['devin/adaptive', "model 'adaptive' is not offered by the WINDSURF_API_KEY (env) live catalogue"], ['devin/', 'names no model inside the devin/ namespace']] as const) {
  const rows = await tried(() => run(params(id)))
  console.log(`  ${rows === undefined ? '' : said(rows)}`)
  await check(`${id} is refused before any request, by the account's own list`, () => chats.length === chatsBeforeUnlisted && rows!.some(row => row.error === 'invalid_request') && said(rows).includes(words))
}
await check('a crewmate may be given a listed Devin model by its id', async () => (await resolveEngineDispatch('devin/claude-fixture-4'))?.model === 'devin/claude-fixture-4')

console.log('\nthe stand-in')
await check('no request left the loopback', () => outside.length === 0)

standIn.stop(true)
removeScratch(proofHome)
console.log(`\n${failed} FAIL of ${passed + failed}`)
console.log(failed === 0 ? "✅ DEVIN WIRE: the id space, the catalogue, the status and the turn hold against the stand-in" : '❌ DEVIN WIRE: red')
process.exit(failed === 0 ? 0 : 1)

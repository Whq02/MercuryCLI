#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: 'proof', PACKAGE_URL: 'https://example.invalid' }
await import('../lib/hermetic.ts')
const AT = 'src/models/sign-in/slot/cursor'
let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

type SignIn = import('../../src/models/sign-in/slot/signIn.ts').SignIn
const all = (await import('../../src/models/sign-in/slot/all.ts')) as Record<string, SignIn | undefined>
const cursor = all.cursor
if (cursor === undefined || !existsSync(join(import.meta.dir, '../..', AT, 'turn.ts'))) {
  console.log(`CURSOR TURNS RED — no sign-in cursor: ${AT}/signIn.ts and its line in src/models/sign-in/slot/all.ts (export { signIn as cursor } from './cursor/signIn.js') carry Cursor's agent protocol`)
  process.exit(1)
}
const { startStandInServer } = await import('./lib/signInStandIn.ts')
const { standIn, heard, heartbeats, scenario } = await import('./fixtures/sign-ins/cursor.ts')
const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
const { signInIo } = await import('../../src/models/sign-in/slot/io.ts')
const { keeper } = await import('../../src/models/sign-in/slot/keeper.ts')
const { standingSignIn } = await import('../../src/models/sign-in/slot/store.ts')
const { endStreamFault } = await import(`../../${AT}/frames.ts`)

const server = startStandInServer(async () => new Response('no chat here', { status: 404 }))
server.serve(standIn)
process.env.MERCURY_SIGN_IN_STAND_IN = server.origin
const opened: Promise<Response>[] = []
const surface = {
  signal: new AbortController().signal,
  say: () => {},
  ask: async () => '',
  open: (page: { url: string }) => void opened.push(fetch(page.url)),
}
const signedIn = await runSignIn(cursor, surface)
await Promise.all(opened)
const standing = standingSignIn(cursor)
if (!signedIn.ok || standing.state !== 'signed-in') {
  console.log(`CURSOR TURNS RED — the sign-in did not settle against the stand-in: ${signedIn.words}`)
  process.exit(1)
}
const login = standing.login
const wire = cursor.wire!(login)
const ioWith = (kept: ReturnType<typeof keeper>, signal?: AbortSignal) => signInIo(cursor, { fields: () => login.fields ?? {}, hold: () => {}, turn: true, kept, ...(signal ? { signal } : {}) })
const SYSTEM = { role: 'system' as const, content: 'You are Mercury.' }
const ASK = { role: 'user' as const, content: 'Call the echo tool with hello.' }
const ECHO = { type: 'function' as const, function: { name: 'WarmthEcho', description: 'Echoes its text', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } }
const CALLED = { role: 'assistant' as const, content: 'Calling it.', tool_calls: [{ id: 'toolu_walker_1', type: 'function' as const, function: { name: 'WarmthEcho', arguments: '{"text":"hello"}' } }] }
const RESULT = { role: 'tool' as const, tool_call_id: 'toolu_walker_1', content: 'hello' }
const opening = { type: 'user', uuid: 'a1b2c3d4-0000-4000-8000-000000000001', message: { role: 'user', content: ASK.content } }
type Event = { type: string; [key: string]: unknown }
async function turn(messages: unknown[], kept: ReturnType<typeof keeper>, extra: Record<string, unknown> = {}, signal?: AbortSignal): Promise<Event[]> {
  const events: Event[] = []
  const stream = wire.stream!({ url: '', apiKey: standingSignIn(cursor).login.accessToken, request: { model: 'claude-opus-5-high', messages, tools: [ECHO] }, ...extra, ...(signal ? { signal } : {}) } as never, [opening] as never, ioWith(kept, signal))
  for await (const event of stream!) events.push(event as Event)
  return events
}
const faultOf = (events: Event[]): { code?: string; status?: number; retryable?: boolean; message?: string; kind?: string } | undefined => events.find(event => event.type === 'stream-fault')?.fault as never

console.log('\n1 · a fresh run: the history as blobs, every tool as MCP, the call handed off')
const kept = keeper()
const first = await turn([SYSTEM, ASK], kept)
const finish = first.find(event => event.type === 'finish') as { toolCalls?: { name: string; arguments?: { text?: string } }[]; reason?: string } | undefined
check('the turn ends on the WarmthEcho call, its arguments from the exec frame', finish?.reason === 'tool_calls' && finish.toolCalls?.length === 1 && finish.toolCalls[0]?.name === 'WarmthEcho' && finish.toolCalls[0]?.arguments?.text === 'hello', JSON.stringify(first).slice(0, 400))
check('the text before the call and the turn-end counts come through', first.some(event => event.type === 'text-delta' && event.text === 'Calling it.') && first.some(event => event.type === 'usage' && (event.usage as { outputTokens?: number }).outputTokens === 12), JSON.stringify(first.map(event => event.type)))
check('the stand-in saw a fresh run with no checkpoint fields', heard.at(-1)?.resumed === false && heard.at(-1)?.sideFields === false, JSON.stringify(heard.at(-1)))

console.log('\n2 · the next turn of the same conversation rides what was kept')
const second = await turn([SYSTEM, ASK, CALLED, RESULT], kept)
const resumed = heard.at(-1)
check('the result goes in as history and the run resumes', resumed?.resumed === true && resumed.toolResult === true, JSON.stringify(resumed))
check("the checkpoint's other fields ride along, and the blob the server set is served back", resumed?.sideFields === true && resumed.serverBlob === true, JSON.stringify(resumed))
check('the turn answers with its text and ends', second.some(event => event.type === 'text-delta' && event.text === 'Echoed.') && (second.find(event => event.type === 'finish') as { reason?: string } | undefined)?.reason === 'stop', JSON.stringify(second).slice(0, 300))
check('both turns spoke under one conversation id', heard.at(-1)?.conversationId === heard.at(-2)?.conversationId, JSON.stringify(heard.slice(-2)))

console.log('\n3 · with nothing kept, the same turn starts afresh from the history and still works')
const lost = await turn([SYSTEM, ASK, CALLED, RESULT], keeper())
check('no checkpoint fields and no server blob, the result still in the history, and the turn ends', heard.at(-1)?.sideFields === false && heard.at(-1)?.serverBlob === false && heard.at(-1)?.toolResult === true && lost.some(event => event.type === 'finish'), JSON.stringify(heard.at(-1)))
const changed = await turn([{ ...SYSTEM, content: 'You are Mercury, changed.' }, ASK, CALLED, RESULT], kept)
check('a changed system prompt leaves the kept checkpoint aside', heard.at(-1)?.sideFields === false && changed.some(event => event.type === 'finish'), JSON.stringify(heard.at(-1)))

console.log('\n4 · the faults')
server.state.rejected.add(standingSignIn(cursor).login.accessToken)
const refused = faultOf(await turn([SYSTEM, ASK], keeper()))
server.state.rejected.clear()
check('a refused token is a 401 the road renews on', refused?.status === 401, JSON.stringify(refused))
const poisonedKeeper = keeper()
await turn([SYSTEM, ASK], poisonedKeeper)
const before = heard.at(-1)?.conversationId
scenario.poison = true
const poisoned = faultOf(await turn([SYSTEM, ASK, CALLED, RESULT], poisonedKeeper))
await turn([SYSTEM, ASK, CALLED, RESULT], poisonedKeeper)
check('a conversation the server calls poisoned drops what was kept, takes a new id and is retried', poisoned?.retryable === true && poisoned.code === 'conversation-rejected' && heard.at(-1)?.sideFields === false && heard.at(-1)?.conversationId !== before, `${JSON.stringify(poisoned)} · ${JSON.stringify(heard.at(-1))}`)
scenario.stall = true
const stalled = faultOf(await turn([SYSTEM, ASK], keeper(), { idleTimeoutMs: 300 }))
check('a run that goes silent is cut by the idle watch', stalled?.kind === 'timeout' && stalled.message === 'Cursor sent nothing for 1 s', JSON.stringify(stalled))
const stop = new AbortController()
scenario.stall = true
const stopping = turn([SYSTEM, ASK], keeper(), {}, stop.signal)
setTimeout(() => stop.abort(), 200)
const cancelled = faultOf(await stopping.catch(error => [{ type: 'stream-fault', fault: { kind: 'cancelled', message: String(error) } }]))
check('a cancelled turn says so and is not retried', cancelled?.kind === 'cancelled' && cancelled.retryable !== true, JSON.stringify(cancelled))
const alive = new AbortController()
scenario.stall = true
const beatsBefore = heartbeats.length
const open = turn([SYSTEM, ASK], keeper(), {}, alive.signal)
setTimeout(() => alive.abort(), 7_500)
await open.catch(() => [])
check('a run that stays open tells Cursor it is alive once in each five seconds', heartbeats.length === beatsBefore + 1, `${heartbeats.length - beatsBefore} heartbeat(s) in 7.5 s: cursorTurn in ${AT}/turn.ts appends client message 7 every 5 s while its run is open`)
const detail = (code: number, retryable?: boolean): Uint8Array => {
  const custom = [0x0a, 5, ...Buffer.from('Title'), 0x12, 6, ...Buffer.from('Detail'), ...(retryable === undefined ? [] : [0x20, retryable ? 1 : 0])]
  const value = Buffer.from([0x08, code, 0x12, custom.length, ...custom]).toString('base64')
  return new TextEncoder().encode(JSON.stringify({ error: { code: 'internal', message: 'x', details: [{ type: 'aiserver.v1.ErrorDetails', value }] } }))
}
const typed = [2, 8, 43, 59, 57].map(code => endStreamFault(detail(code)))
check("Cursor's own error codes are read from the details: not logged in is 401, a rate limit 429, a long conversation an overflow, an internal error retried, a provider error a poisoned conversation", typed[0]?.status === 401 && typed[1]?.status === 429 && typed[2]?.code === 'context_length_exceeded' && typed[3]?.retryable === true && typed[3]?.status === 503 && typed[4]?.code === 'conversation-rejected', JSON.stringify(typed))
check('the words carry the title and detail Cursor sent', typed[0]?.message === 'Cursor refused the turn (2): Title: Detail', String(typed[0]?.message))

server.close()
delete process.env.MERCURY_SIGN_IN_STAND_IN
console.log(`\n${failures} FAIL of ${passes + failures}`)
console.log(failures === 0 ? "✅ CURSOR TURNS: a fresh run and a kept one, each kept part missing in turn, and Cursor's faults typed" : '❌ CURSOR TURNS: red')
process.exit(failures === 0 ? 0 : 1)

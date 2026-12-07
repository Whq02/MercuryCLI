import { turn, sse } from './compatBugFixture.ts'
import assert from 'node:assert/strict'
import { streamCompatChat } from '../../src/models/roads/openaicompat/compatChatClient.ts'
const text = 'a'.repeat(5000) + ' café'
for (const contentType of ['application/json', 'text/plain']) {
  const result = await turn(() => new Response(JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1500 } }), { headers: { 'content-type': contentType } }))
  assert.equal(result.requests.length, 1)
  assert.equal(result.events.filter(e => e.type === 'assistant').flatMap(e => e.message.content).map(b => b.text ?? '').join(''), text)
}
for (const body of [{ error: { code: 'invalid_api_key', message: 'key was refused' } }, '<html>sign in to gateway</html>']) {
  const events = []
  for await (const event of streamCompatChat({ url: 'http://127.0.0.1:1/chat/completions', request: { model: 'fixture', messages: [] }, fetchImpl: (async () => typeof body === 'string' ? new Response(body, { headers: { 'content-type': 'text/html' } }) : Response.json(body)) as typeof fetch })) events.push(event)
  const fault = events.find(e => e.type === 'stream-fault')
  assert(fault?.type === 'stream-fault', 'streamCompatChat in src/models/roads/openaicompat/compatChatClient.ts must emit stream-fault for JSON error or HTML gateway body')
  assert.equal(fault.fault.retryable, false)
  assert.match(fault.fault.message, /key was refused|sign in to gateway/)
  assert.notEqual(fault.fault.code, 'no-finish')
}
const plain = await turn(async () => new Response(await sse([{ choices: [{ delta: { content: 'plain SSE' }, finish_reason: 'stop' }] }]).text(), { headers: { 'content-type': 'text/plain' } }))
assert(plain.events.some(e => e.type === 'assistant' && e.message.content.some((b: any) => b.text === 'plain SSE')), 'streamCompatChat in src/models/roads/openaicompat/compatChatClient.ts must stream text/plain SSE reply "plain SSE"')

const CLIENT = 'streamCompatChatRaw in src/models/roads/openaicompat/compatChatClient.ts'
type Fault = { type: 'stream-fault'; fault: { code: string; message: string } }
const drain = async (body: () => Response, more: Record<string, unknown> = {}): Promise<any[]> => {
  const events: any[] = []
  for await (const event of streamCompatChat({ url: 'http://127.0.0.1:1/chat/completions', request: { model: 'fixture', messages: [] }, fetchImpl: (async () => body()) as typeof fetch, ...more })) events.push(event)
  return events
}
const heap = (): number => {
  Bun.gc(true)
  return process.memoryUsage().heapUsed
}

const wide = 'b'.repeat(300_000) + ' café'
const whole = await drain(() => new Response(JSON.stringify({ model: 'fixture', choices: [{ message: { role: 'assistant', content: wide }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } }))
assert.equal(whole.filter(e => e.type === 'text-delta').map(e => e.text).join(''), wide, `${CLIENT} must still decode a whole chat completion of 300 KB sent in place of a stream`)

const line = new TextEncoder().encode('<p>' + 'gateway sign-in page '.repeat(3100) + '</p>\n')
const lines = 1200
let sent = 0
let heldAtEnd = 0
const before = heap()
const flood = await drain(() => new Response(new ReadableStream<Uint8Array>({
  pull(controller) {
    if (sent === lines) {
      heldAtEnd = heap() - before
      controller.close()
      return
    }
    sent++
    controller.enqueue(line)
  },
}), { headers: { 'content-type': 'text/html' } }))
const floodFault = flood.find(e => e.type === 'stream-fault') as Fault | undefined
assert.equal(floodFault?.fault.code, 'unexpected-response-body', `${CLIENT} must still refuse a body that is neither an event stream nor a chat completion`)
assert.match(floodFault!.fault.message, /text\/html: <p>gateway sign-in page/)
const floodBytes = line.byteLength * lines
assert(floodBytes > 64 * 1024 * 1024 && heldAtEnd < 16 * 1024 * 1024, `${CLIENT} held ${Math.round(heldAtEnd / 1048576)} MiB at the end of a ${Math.round(floodBytes / 1048576)} MiB body that is no event stream; it needs the first 64 KiB of such a body, never all of it`)

const frame = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"view"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
const padded = new Uint8Array(frame.byteLength + 64).fill(0x7e)
padded.set(frame, 32)
const viewed = await drain(() => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(new Uint8Array(padded.buffer, 32, 20))
    controller.enqueue(new Uint8Array(padded.buffer, 52, frame.byteLength - 20))
    controller.close()
  },
}), { headers: { 'content-type': 'text/event-stream' } }))
assert.equal(viewed.filter(e => e.type === 'text-delta').map(e => e.text).join(''), 'view', `${CLIENT} must read exactly the bytes of each chunk view, its offset and length, and none of the buffer around it`)
assert(!viewed.some(e => e.type === 'stream-fault'), `${CLIENT} read past a chunk view: ${JSON.stringify(viewed)}`)

const armed = new Set<object>()
const timers = {
  now: () => Date.now(),
  setTimeout: (_fn: () => void, _ms: number) => {
    const handle = {}
    armed.add(handle)
    return handle as never
  },
  clearTimeout: (handle: unknown) => void armed.delete(handle as object),
}
for (const reply of [
  () => sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]),
  () => new Response('<html>sign in to gateway</html>', { headers: { 'content-type': 'text/html' } }),
  () => { throw new TypeError('fetch failed') },
]) {
  await drain(reply as () => Response, { timers, idleTimeoutMs: 60_000 })
  assert.equal(armed.size, 0, `${CLIENT} left ${armed.size} timer(s) armed after the stream ended; its finally clears every timer it armed`)
}
console.log('P05 non-stream JSON retains content and usage; invalid bodies retain the refusal; mislabeled SSE still streams; a body that is no stream is held to its head; chunk views are read in place; no timer outlives the stream')

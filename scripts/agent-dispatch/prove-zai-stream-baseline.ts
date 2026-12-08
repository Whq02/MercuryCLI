#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { streamZaiChat, type ZaiStreamEvent } from '../../src/models/roads/zai/zaiClient.js'

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` | ${hint}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const enc = new TextEncoder()
const sse = (json: unknown): Uint8Array => enc.encode(`data: ${JSON.stringify(json)}\n\n`)
const DONE = enc.encode('data: [DONE]\n\n')
const textChunk = (text: string): unknown => ({ choices: [{ delta: { content: text } }] })
const finishChunk = (): unknown => ({ choices: [{ delta: {}, finish_reason: 'stop' }] })

interface FixtureWire {
  signal: AbortSignal | null
  cancelled: boolean
}

function fixtureFetch(chunks: Uint8Array[], complete: boolean): { fetchImpl: typeof fetch; wire: FixtureWire } {
  const wire: FixtureWire = { signal: null, cancelled: false }
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    wire.signal = init?.signal ?? null
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(c)
        if (complete) controller.close()
        else wire.signal?.addEventListener('abort', () => controller.error(wire.signal?.reason), { once: true })
      },
      cancel() {
        wire.cancelled = true
      },
    })
    return new Response(body, { status: 200 })
  }) as unknown as typeof fetch
  return { fetchImpl, wire }
}

const REQUEST = { model: 'glm-5.2', messages: [{ role: 'user' as const, content: 'temper-t2' }] }

console.log('============================================================')
console.log(' TEMPER T2 — zai stream transport returns to baseline')
console.log('============================================================')

{
  const { mapZaiUsageToAnthropic } = await import('../../src/models/roads/zai/zaiCallModel.js')
  const { fetchImpl } = fixtureFetch([sse({ choices: [], usage: { completion_tokens: 12, completion_tokens_details: { reasoning_tokens: 7 } } }), sse(finishChunk())], true)
  let thinking: number | undefined
  for await (const event of streamZaiChat({ apiKey: 'fixture-key', request: REQUEST, fetchImpl })) {
    if (event.type === 'usage') thinking = mapZaiUsageToAnthropic(event.usage).output_tokens_details?.thinking_tokens
  }
  check('Zai reasoning usage survives decode and settlement', thinking === 7, String(thinking), 'map the reported completion token details')
}

{
  const { streamOpenaiResponses } = await import('../../src/models/roads/openai/openaiClient.js')
  const { streamOpenrouterResponses } = await import('../../src/models/roads/openrouter/openrouterResponsesTransport.js')
  for (const road of ['openai', 'openrouter', 'zai']) {
    let cancels = 0
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(sse(road === 'zai' ? textChunk('abc') : { type: 'response.output_text.delta', delta: 'abc' })) }, cancel() { cancels++ } })
    const fetchImpl = (async () => new Response(body)) as typeof fetch
    const gen = road === 'zai' ? streamZaiChat({ apiKey: 'fixture', request: REQUEST, fetchImpl })
      : road === 'openai' ? streamOpenaiResponses({ baseUrl: 'http://fixture.invalid', headers: {}, request: { model: 'fixture', input: [] } as never, fetchImpl })
      : streamOpenrouterResponses({ url: 'http://fixture.invalid/v1/chat/completions', request: REQUEST, fetchImpl }, '{}', { model: 'fixture', items: [] })
    await gen.next()
    await gen.return(undefined)
    check(`${road}: closing the iterator cancels and unlocks its response body`, cancels === 1 && !body.locked, `${cancels} cancellations, locked ${body.locked}`)
  }
}

section('1 · abandoned generator tears the transport down')
{
  const { fetchImpl, wire } = fixtureFetch([sse(textChunk('hello '))], false)
  const gen = streamZaiChat({ apiKey: 'fixture-key', request: REQUEST, fetchImpl })
  const first = await gen.next()
  check(
    'the first event streamed (the connection is live mid-turn)',
    first.done === false && (first.value as ZaiStreamEvent).type === 'text-delta',
    JSON.stringify(first.value ?? null),
    'to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) must yield a text-delta for the first content chunk',
  )
  check('the fixture observed the transport signal', wire.signal !== null, '', 'to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) must pass an AbortSignal in the fetch init')
  await gen.return(undefined)
  check(
    'closing the generator ABORTS the transport (RED pre-TEMPER: socket leaks)',
    wire.signal?.aborted === true,
    `aborted=${String(wire.signal?.aborted)}`,
    'to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) must abort its controller when the consumer closes the generator',
  )
}

section('2 · a consumed stream is unaffected by the baseline teardown')
{
  const { fetchImpl } = fixtureFetch([sse(textChunk('a')), sse(textChunk('b')), sse(finishChunk()), DONE], true)
  const events: ZaiStreamEvent[] = []
  for await (const e of streamZaiChat({ apiKey: 'fixture-key', request: REQUEST, fetchImpl })) {
    events.push(e)
  }
  const kinds = events.map(e => e.type).join(',')
  check(
    'full sequence: two text deltas then exactly one finish, no faults',
    kinds === 'text-delta,text-delta,finish',
    kinds,
    'to fix: the SSE parse loop of streamZaiChat (src/models/roads/zai/zaiClient.ts) must emit one text-delta per content chunk and one finish',
  )
  const finish = events.find(e => e.type === 'finish')
  check('finish reason is stop', finish?.type === 'finish' && finish.reason === 'stop', '', `to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) must map finish_reason 'stop' to a finish event with reason 'stop' (got ${JSON.stringify(finish ?? null)})`)
}

section('3 · the explicit cancel contract is preserved')
{
  const { fetchImpl, wire } = fixtureFetch([sse(textChunk('partial'))], false)
  const outer = new AbortController()
  const gen = streamZaiChat({ apiKey: 'fixture-key', request: REQUEST, signal: outer.signal, fetchImpl })
  const first = await gen.next()
  check('streamed before cancel', first.done === false, '', 'to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) ended before yielding the first chunk')
  outer.abort()
  const events: ZaiStreamEvent[] = []
  for (;;) {
    const n = await gen.next()
    if (n.done) break
    events.push(n.value)
  }
  const fault = events.find(e => e.type === 'stream-fault')
  check(
    `outer abort surfaces the typed 'cancelled' fault`,
    fault?.type === 'stream-fault' && fault.fault.kind === 'cancelled',
    JSON.stringify(fault ?? null),
    "to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) must yield a stream-fault of kind 'cancelled' when options.signal aborts mid-stream",
  )
  check('the transport signal is aborted after cancel', wire.signal?.aborted === true, '', 'to fix: streamZaiChat (src/models/roads/zai/zaiClient.ts) must abort its own controller when the outer signal aborts')
}

console.log('')
if (failures > 0) {
  console.log(`❌ TEMPER T2 zai stream baseline: ${failures} failing`)
  process.exit(1)
}
console.log('✅ TEMPER T2 zai stream baseline GREEN')

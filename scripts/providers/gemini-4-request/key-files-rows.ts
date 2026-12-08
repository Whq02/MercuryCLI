import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { proofHome } from '../../lib/hermetic.ts'
import { geminiCallModel } from '../../../src/models/roads/gemini/geminiCallModel.ts'
import { __resetGeminiCatalogueForTest, refreshGeminiCatalogue } from '../../../src/models/roads/gemini/geminiCatalogue.ts'
import { streamGeminiInteractions } from '../../../src/models/roads/gemini/geminiInteractionsClient.ts'
import { geminiAiPlanRoad } from '../../../src/models/roads/gemini/geminiInteractionsCodec.ts'
import { asSystemPrompt } from '../../../src/engine/system-prompt/systemPromptType.ts'
import { getEmptyToolPermissionContext } from '../../../src/tools/kit/tool.ts'
import type { AssistantMessage, Message } from '../../../src/engine/message-shapes/message.ts'
import type { CompatCallModelParams } from '../../../src/models/roads/openaicompat/compatChatCallModel.ts'

type Check = (label: string, ok: boolean, detail?: string) => void
type Hit = { method: string; path: string; search: string; headers: Record<string, string>; bytes: Buffer; body: any }
type FilesMode = 'absent' | 'active' | 'processing' | 'failed' | 'elsewhere' | 'redirect' | 'cancel' | 'held'

const PIN_BYTES = 1024 * 1024
const KEY = 'AIzaFilesFixtureKeyOne00000000000000000'
const OTHER_KEY = 'AIzaFilesFixtureKeyTwo00000000000000000'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const JPEG = '/9j/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k='
const pdf = (fill: string, size: number): Buffer => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(size - 16, fill), Buffer.from('\n%%EOF\n')])
const LARGE = pdf('a', PIN_BYTES + 512 * 1024)
const NEAR = pdf('b', PIN_BYTES - 1)
const EDGE = pdf('c', PIN_BYTES)
const REFUSED = pdf('d', PIN_BYTES + 4096)
const FAILING = pdf('e', PIN_BYTES + 8192)
const ASTRAY = pdf('f', PIN_BYTES + 12_288)
const MOVED = pdf('g', PIN_BYTES + 16_384)
const STOPPED = pdf('h', PIN_BYTES + 20_480)
const SHARED = pdf('i', PIN_BYTES + 24_576)
const LEFT = pdf('k', PIN_BYTES + 28_672)
const TWOFOLD = pdf('m', PIN_BYTES + 32_768)
const BLOBS: Array<[string, string]> = Object.entries({ LARGE, NEAR, EDGE, REFUSED, FAILING, ASTRAY, MOVED, STOPPED, SHARED, LEFT, TWOFOLD }).map(([name, bytes]) => [bytes.toString('base64'), `<${name.toLowerCase()} pdf>`])
const j = (value: unknown): string => JSON.stringify(value) ?? String(value)
const brief = (value: unknown): string => [...BLOBS, [PNG, '<png>'], [JPEG, '<jpeg>']].reduce((words, [data, name]) => words.replaceAll(data!, name!), j(value)).slice(0, 1200)
const frame = (event: Record<string, unknown>): string => `event: ${String(event.event_type)}\ndata: ${JSON.stringify(event)}\n\n`
const stream = (events: Array<Record<string, unknown>>): Response => new Response(`${events.map(frame).join('')}event: done\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const answer = (text: string): Response => stream([
  { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'text', text } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'interaction.completed', interaction: { id: 'v1_files', status: 'completed', usage: { total_input_tokens: 20, total_output_tokens: 2, total_cached_tokens: 0, total_thought_tokens: 0 } } },
])
const twoReads = (): Response => stream([
  { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'call-a', name: 'Read', arguments: {}, signature: 'sig-first-call' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"file_path":"/work/big.pdf"}' } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'step.start', index: 1, step: { type: 'function_call', id: 'call-b', name: 'Read', arguments: {} } },
  { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '{"file_path":"/work/b.jpg"}' } },
  { event_type: 'step.stop', index: 1 },
  { event_type: 'interaction.completed', interaction: { id: 'v1_reads', status: 'requires_action', usage: { total_input_tokens: 40, total_output_tokens: 12 } } },
])
const live = (id: string) => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent', 'countTokens'], thinking: true })
const document = (bytes: Buffer) => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: bytes.toString('base64') } })
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
const asking = (words: string, bytes: Buffer): Message => user([{ type: 'text', text: words }, document(bytes), { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }])
const read = { name: 'Read', prompt: async () => 'Read tool.', inputSchema: z.object({ file_path: z.string() }), inputJSONSchema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } }

export async function rows(check: Check): Promise<void> {
  const hits: Hit[] = []
  let mode: FilesMode = 'active'
  let uploads = 0
  let stop: (() => void) | undefined
  let gate: Promise<void> = Promise.resolve()
  const script: Array<() => Response> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request) {
      const url = new URL(req.url)
      const bytes = Buffer.from(await req.arrayBuffer())
      let body: any = bytes
      try { body = JSON.parse(bytes.toString('utf8')) } catch { body = bytes }
      hits.push({ method: req.method, path: url.pathname, search: url.search, headers: Object.fromEntries(req.headers.entries()), bytes, body })
      const origin = `http://127.0.0.1:${server.port}`
      if (req.method === 'GET' && url.pathname === '/v1beta/models') return Response.json({ models: ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-3.8-flash'].map(live) })
      if (req.method === 'POST' && url.pathname === '/v1beta/interactions') return (script.shift() ?? (() => answer('ok')))()
      if (req.method === 'POST' && /^\/v1beta\/models\/[^/]+:streamGenerateContent$/.test(url.pathname)) return new Response(`data: ${j({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      if (mode === 'absent' || !(url.pathname === '/upload/v1beta/files' || url.pathname.startsWith('/v1beta/files/'))) return Response.json({ error: { code: 404, message: 'the stand-in serves no such method' } }, { status: 404 })
      if (req.method === 'GET') return Response.json({ name: url.pathname.slice('/v1beta/'.length), uri: `https://generativelanguage.googleapis.com${url.pathname}`, state: 'ACTIVE' })
      if (url.search === '') {
        if (mode === 'redirect') return new Response(null, { status: 307, headers: { location: `${origin}/elsewhere/upload` } })
        if (mode === 'cancel') stop?.()
        if (mode === 'held') await gate
        const id = `pin${++uploads}`
        return new Response(null, { headers: { 'x-goog-upload-url': mode === 'elsewhere' ? `https://files.fixture.invalid/upload/v1beta/files?upload_id=${id}` : `${origin}/upload/v1beta/files?upload_id=${id}&upload_protocol=resumable` } })
      }
      const name = `files/${url.searchParams.get('upload_id')}`
      return Response.json({ file: { name, mimeType: 'application/pdf', uri: `https://generativelanguage.googleapis.com/v1beta/${name}`, state: mode === 'processing' ? 'PROCESSING' : mode === 'failed' ? 'FAILED' : 'ACTIVE' } })
    },
  })
  const base = `http://127.0.0.1:${server.port}/v1beta`
  const saved = { base: process.env.MERCURY_GEMINI_API_BASE, key: process.env.GEMINI_API_KEY }
  const useKey = async (key: string, address = base): Promise<void> => {
    process.env.MERCURY_GEMINI_API_BASE = address
    process.env.GEMINI_API_KEY = key
    writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'api-key' }))
    __resetGeminiCatalogueForTest()
    await refreshGeminiCatalogue('api-key', { force: true })
  }
  const params = (model: string, messages: Message[], signal: AbortSignal, withRead: boolean): CompatCallModelParams => ({
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'adaptive' }, tools: (withRead ? [read] : []) as never, signal,
    options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: 'high' } as never,
  }) as CompatCallModelParams
  const send = async (model: string, messages: Message[], ask: { withRead?: boolean; controller?: AbortController } = {}): Promise<{ files: Hit[]; sent: Hit[]; body: any; answer: AssistantMessage[] }> => {
    const before = hits.length
    const out: AssistantMessage[] = []
    for await (const item of geminiCallModel(params(model, messages, (ask.controller ?? new AbortController()).signal, ask.withRead === true))) if (item.type === 'assistant') out.push(item)
    const turn = hits.slice(before)
    const sent = turn.filter(hit => hit.path === '/v1beta/interactions' || hit.path.endsWith(':streamGenerateContent'))
    return { files: turn.filter(hit => hit.path.startsWith('/upload/') || hit.path.startsWith('/v1beta/files/')), sent, body: sent.at(-1)?.body ?? {}, answer: out }
  }
  const textOf = (out: AssistantMessage[]): string => out.filter(message => !message.isApiErrorMessage).flatMap(message => message.message.content).flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
  const linked = (id: string) => ({ type: 'document', uri: `https://generativelanguage.googleapis.com/v1beta/files/${id}`, mime_type: 'application/pdf' })
  const inline = (bytes: Buffer) => ({ type: 'document', mime_type: 'application/pdf', data: bytes.toString('base64') })
  const picture = { type: 'image', mime_type: 'image/png', data: PNG }
  const starts = (files: Hit[]) => files.filter(hit => hit.path === '/upload/v1beta/files' && hit.search === '')
  const reached: string[] = []
  const passing = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    reached.push(input instanceof Request ? input.url : String(input))
    return passing(input, init)
  }) as typeof fetch
  try {
    await useKey(KEY)
    console.log('── Files: a large PDF on the key road is uploaded once and every turn names the same file before the words ──')
    const opening = [asking('What does it say?', LARGE)]
    mode = 'processing'
    const one = await send('gemini-4-hydrogen', opening)
    const [start, upload, state] = one.files
    check(`turn one starts one resumable upload at /upload/v1beta/files with the key, the raw byte count (${LARGE.length}) and the type, and a display name that is a hash, not the file's words`, starts(one.files).length === 1 && start?.method === 'POST' && start.headers['x-goog-api-key'] === KEY && start.headers['x-goog-upload-protocol'] === 'resumable' && start.headers['x-goog-upload-command'] === 'start' && start.headers['x-goog-upload-header-content-length'] === String(LARGE.length) && start.headers['x-goog-upload-header-content-type'] === 'application/pdf' && start.headers['content-type'] === 'application/json' && /^mercury-[0-9a-f]{16}$/.test(String(start.body?.file?.display_name)) && Object.keys(start.body).length === 1, brief(start && { headers: start.headers, body: start.body }))
    check('…then sends the bytes unchanged to the session address Google gave, with offset 0 and "upload, finalize", and no key or bearer', upload?.method === 'POST' && upload.path === '/upload/v1beta/files' && upload.search === '?upload_id=pin1&upload_protocol=resumable' && upload.headers['x-goog-api-key'] === undefined && upload.headers.authorization === undefined && upload.headers['x-goog-upload-offset'] === '0' && upload.headers['x-goog-upload-command'] === 'upload, finalize' && upload.headers['content-length'] === String(LARGE.length) && upload.bytes.equals(LARGE), j(upload && { headers: upload.headers, bytes: upload.bytes.length }))
    check('…and while the file is PROCESSING asks its state at /v1beta/files/<name> with the key, using it once ACTIVE', state?.method === 'GET' && state.path === '/v1beta/files/pin1' && state.headers['x-goog-api-key'] === KEY && one.files.length === 3, j(one.files.map(hit => [hit.method, hit.path, hit.search])))
    check('turn one names the file by its uri before the words, the small picture rides inline where it was, and no byte of the PDF is in the request', j(one.body.input) === j([{ type: 'user_input', content: [linked('pin1'), { type: 'text', text: 'What does it say?' }, picture] }]) && !j(one.body).includes(LARGE.toString('base64').slice(0, 4096)) && one.sent[0]!.bytes.length < 4096 && textOf(one.answer) === 'ok', `${one.sent[0]?.bytes.length} bytes: ${brief(one.body.input)}`)
    mode = 'active'
    const two = await send('gemini-4-hydrogen', [...opening, ...one.answer, user('And the second page?')])
    check('turn two uploads nothing and names the same uri in the same place: it begins with turn one byte for byte', two.files.length === 0 && j(two.body.input.slice(0, one.body.input.length)) === j(one.body.input) && j(two.body.input[0]) === j(one.body.input[0]), brief(two.body.input))
    const elsewhere = await send('gemini-4-carbon', [asking('Summarize it.', LARGE)])
    check('the same bytes under the same key in another conversation reuse the pin: no upload, the same uri', elsewhere.files.length === 0 && j(elsewhere.body.input[0].content[0]) === j(linked('pin1')), brief(elsewhere.body.input))
    await useKey(OTHER_KEY)
    const other = await send('gemini-4-hydrogen', opening)
    check('another key never reuses that pin: the same bytes upload again under the other key and the request names the new file', starts(other.files).length === 1 && starts(other.files)[0]!.headers['x-goog-api-key'] === OTHER_KEY && j(other.body.input[0].content[0]) === j(linked('pin2')), brief([other.files.map(hit => [hit.method, hit.path, hit.search]), other.body.input]))
    await useKey(KEY)

    console.log('── Files: what a tool reads rides inside its own function_result as the pinned file ──')
    const papers = [user('Read both.')]
    script.push(twoReads)
    const asked = await send('gemini-4-hydrogen', papers, { withRead: true })
    const told = await send('gemini-4-hydrogen', [...papers, ...asked.answer, user([{ type: 'tool_result', tool_use_id: 'call-a', content: [{ type: 'text', text: 'big.pdf' }, document(LARGE)] }, { type: 'tool_result', tool_use_id: 'call-b', content: [{ type: 'text', text: 'b.jpg' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: JPEG } }] }])], { withRead: true })
    const after = told.body.input.slice(told.body.input.findLastIndex((step: { type?: string }) => step.type === 'function_call') + 1)
    check('gemini-4-hydrogen: the PDF a Read returned is named by its pinned uri inside that Read\'s function_result, and the small picture rides inline inside its own; nothing beside', told.files.length === 0 && j(after) === j([{ type: 'function_result', call_id: 'call-a', name: 'Read', result: [{ type: 'text', text: 'big.pdf' }, linked('pin1')] }, { type: 'function_result', call_id: 'call-b', name: 'Read', result: [{ type: 'text', text: 'b.jpg' }, { type: 'image', mime_type: 'image/jpeg', data: JPEG }] }]), brief(after))

    console.log('── Files: the threshold, and the roads that never upload ──')
    const near = await send('gemini-4-hydrogen', [asking('What does it say?', NEAR)])
    check(`a PDF of ${NEAR.length} bytes, one under ${PIN_BYTES}, rides inline in its place and touches no Files address`, near.files.length === 0 && j(near.body.input[0].content) === j([{ type: 'text', text: 'What does it say?' }, picture, inline(NEAR)]), brief(near.body.input))
    const edge = await send('gemini-4-hydrogen', [asking('What does it say?', EDGE)])
    check(`a PDF of exactly ${PIN_BYTES} bytes is pinned`, starts(edge.files).length === 1 && j(edge.body.input[0].content[0]) === j(linked('pin3')), brief(edge.body.input))
    const older = await send('gemini-3.8-flash', [asking('What does it say?', REFUSED)])
    check('gemini-3.8-flash with the same key stays on generateContent with the PDF inline and touches no Files address', older.files.length === 0 && older.sent[0]?.path === '/v1beta/models/gemini-3.8-flash:streamGenerateContent' && j(older.body).includes(REFUSED.toString('base64')), j(older.sent.map(hit => hit.path)))
    const planHits: Array<{ url: string; body: string }> = []
    const planFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      planHits.push({ url: String(input), body: String(init?.body ?? '') })
      return answer('ok')
    }) as typeof fetch
    for await (const _ of streamGeminiInteractions({ url: `${base}/interactions:createPerUserQuota`, apiKey: 'ya29.plan-fixture', fetchImpl: planFetch, request: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: [{ type: 'text', text: 'What does it say?' }, { type: 'file', file: { file_data: `data:application/pdf;base64,${REFUSED.toString('base64')}` } }] }] } as never, messages: [], road: geminiAiPlanRoad('gemini-4-hydrogen'), onTurn: () => {}, onRefusal: () => {} })) void _
    check('the AI Ultra plan road never uploads: its one request goes to interactions:createPerUserQuota with the PDF inline, and its bearer reaches no Files address', planHits.length === 1 && planHits[0]!.url.endsWith('/interactions:createPerUserQuota') && planHits[0]!.body.includes(REFUSED.toString('base64')), j(planHits.map(hit => hit.url)))

    console.log('── Files: an unavailable Files API leaves the PDF inline, and the next turn does not knock again ──')
    for (const [what, set, bytes, tries] of [['answers 404', 'absent', REFUSED, 1], ['reports the file FAILED', 'failed', FAILING, 2], ['names an upload session on another host', 'elsewhere', ASTRAY, 1], ['redirects the start', 'redirect', MOVED, 1]] as const) {
      mode = set
      const first = [asking('What does it say?', bytes)]
      const from = reached.length
      const fell = await send('gemini-4-hydrogen', first)
      const strays = reached.slice(from).filter(address => !address.startsWith(`${base}/`) && !address.startsWith(`http://127.0.0.1:${server.port}/upload/v1beta/files`))
      const again = await send('gemini-4-hydrogen', [...first, ...fell.answer, user('And the second page?')])
      check(`when the Files API ${what}, the PDF rides inline in its place, the answer arrives, nothing was sent to another host, and turn two sends the same bytes again without asking Files`, fell.files.length === tries && fell.files.every(hit => hit.path === '/upload/v1beta/files') && strays.length === 0 && !hits.some(hit => hit.path.startsWith('/elsewhere')) && j(fell.body.input[0].content) === j([{ type: 'text', text: 'What does it say?' }, picture, inline(bytes)]) && textOf(fell.answer) === 'ok' && again.files.length === 0 && j(again.body.input.slice(0, fell.body.input.length)) === j(fell.body.input), brief([fell.files.map(hit => [hit.method, hit.path, hit.search]), strays, fell.body.input[0].content, again.files.length]))
    }

    console.log('── Files: turns that run at once share one upload, and one leaving does not cancel it for the other ──')
    const opened = (): (() => void) => {
      let release = (): void => {}
      gate = new Promise<void>(resolve => { release = resolve })
      return release
    }
    const startsSince = async (from: number, count: number): Promise<void> => {
      for (let waited = 0; waited < 400 && starts(hits.slice(from)).length < count; waited++) await Bun.sleep(5)
    }
    const filesSince = (from: number) => hits.slice(from).filter(hit => hit.path.startsWith('/upload/') || hit.path.startsWith('/v1beta/files/'))
    const finalized = (from: number) => filesSince(from).filter(hit => hit.search.startsWith('?upload_id='))
    const interactionsSince = (from: number) => hits.slice(from).filter(hit => hit.path === '/v1beta/interactions')
    mode = 'held'
    let release = opened()
    let from = hits.length
    const parent = send('gemini-4-hydrogen', [asking('What does it say?', SHARED)])
    await startsSince(from, 1)
    const fork = send('gemini-4-carbon', [asking('Summarize it.', SHARED)])
    await Bun.sleep(50)
    release()
    const [held, joined] = await Promise.all([parent, fork])
    check('two turns that send the same bytes under one key at once make one start and one finalize, and both name the same uri before their words', starts(filesSince(from)).length === 1 && finalized(from).length === 1 && finalized(from)[0]!.bytes.equals(SHARED) && held.body.input?.[0]?.content?.[0]?.uri !== undefined && j(held.body.input[0].content[0]) === j(joined.body.input?.[0]?.content?.[0]) && textOf(held.answer) === 'ok' && textOf(joined.answer) === 'ok', brief([filesSince(from).map(hit => [hit.method, hit.path, hit.search]), held.body.input?.[0]?.content?.[0], joined.body.input?.[0]?.content?.[0]]))
    release = opened()
    from = hits.length
    const leaving = new AbortController()
    const goes = send('gemini-4-hydrogen', [asking('What does it say?', LEFT)], { controller: leaving })
    await startsSince(from, 1)
    const stays = send('gemini-4-carbon', [asking('Summarize it.', LEFT)])
    await Bun.sleep(50)
    leaving.abort()
    await goes
    release()
    const stayed = await stays
    check('when one of two turns waiting on the same upload is cancelled, the other still gets the file from the one upload, and the cancelled turn sends nothing to the Interactions API', starts(filesSince(from)).length === 1 && finalized(from).length === 1 && interactionsSince(from).length === 1 && stayed.body.input?.[0]?.content?.[0]?.uri !== undefined && textOf(stayed.answer) === 'ok', brief([filesSince(from).map(hit => [hit.method, hit.path, hit.search]), interactionsSince(from).length, stayed.body.input?.[0]?.content?.[0]]))
    mode = 'active'
    from = hits.length
    const twofold = await send('gemini-4-hydrogen', [user([{ type: 'text', text: 'Compare them.' }, document(TWOFOLD), { type: 'image', source: { type: 'base64', media_type: 'image/png', data: TWOFOLD.toString('base64') } }])])
    const kinds = starts(filesSince(from)).map(hit => hit.headers['x-goog-upload-header-content-type']).sort()
    const named = (twofold.body.input?.[0]?.content ?? []).filter((item: { uri?: string }) => item.uri !== undefined)
    check('the same bytes sent as two types are two files: one upload each, under its own type, and two different uris', j(kinds) === j(['application/pdf', 'image/png']) && named.length === 2 && named[0].uri !== named[1].uri, brief([kinds, named]))

    console.log('── Files: a cancelled upload sends nothing more, and leaves no verdict behind ──')
    mode = 'cancel'
    const controller = new AbortController()
    stop = () => controller.abort()
    const cancelled = await send('gemini-4-hydrogen', [asking('What does it say?', STOPPED)], { controller })
    check('cancelling while the upload starts sends no bytes and no Interactions request', starts(cancelled.files).length === 1 && cancelled.files.length === 1 && cancelled.sent.length === 0, j(cancelled.files.map(hit => [hit.method, hit.path, hit.search])))
    mode = 'active'
    const resumed = await send('gemini-4-hydrogen', [asking('What does it say?', STOPPED)])
    check('…and the next turn uploads those bytes afresh and names the file', starts(resumed.files).length === 1 && resumed.body.input[0].content[0].uri !== undefined && textOf(resumed.answer) === 'ok', brief(resumed.body.input))
  } finally {
    globalThis.fetch = passing
    server.stop(true)
    for (const [name, value] of [['MERCURY_GEMINI_API_BASE', saved.base], ['GEMINI_API_KEY', saved.key]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

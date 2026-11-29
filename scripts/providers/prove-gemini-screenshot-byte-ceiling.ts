#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
process.env.MERCURY_GEMINI_API_BASE = 'https://gemini.fixture.invalid/v1beta'
for (const name of ['GOOGLE_API_KEY', 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_GEMINI_OAUTH_CLIENT_SECRET', 'MERCURY_GEMINI_WIRE_DUMP']) delete process.env[name]
process.env.GEMINI_API_KEY = 'AIzaFixtureScreenshotByteCeiling00000000'
writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'api-key' }))

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { geminiCallModel } = await import('../../src/models/roads/gemini/geminiCallModel.ts')
const { GEMINI_IMAGE_LIMITS } = await import('../../src/models/roads/mediaLimits.ts')
const { IMAGE_ELIDED_TEXT } = await import('../../src/engine/message-shapes/imageRequestFit.ts')
const retention = await import('../../src/integrations/desktop/screenshotRetention.ts')
const desktop = await import('../../src/integrations/desktop/desktopSession.ts')
const { processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
const { restoreSessionStateFromListing } = await import('../../src/sessions/resume/sessionRestore.ts')
const { getLastApiCompletionTimestamp } = await import('../../src/boot/process-state/processState.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'
import type { CompatCallModelParams } from '../../src/models/roads/openaicompat/compatChatCallModel.ts'
import type { GeminiContent } from '../../src/models/roads/gemini/geminiCodec.ts'

let passes = 0
let failures = 0
const HINT = 'to fix, change when retireOlderScreenshots retires a batch and what it keeps (src/integrations/desktop/screenshotRetention.ts, screenshotInUse in src/integrations/desktop/desktopSession.ts), the byte ceiling the Gemini lane names (requestByteCeiling in src/models/roads/gemini/geminiCallModel.ts, passed on in src/models/roads/openaicompat/chat-call-model/prepare.ts) or the limit itself (GEMINI_IMAGE_LIMITS in src/models/roads/mediaLimits.ts)'
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) passes++
  else failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${detail ? `${detail} | ` : ''}${HINT}` : ''}`)
}
const watchdog = setTimeout(() => {
  console.log('\nTIMEOUT — the screenshot byte-ceiling prover exceeded 300s inside geminiCallModel (src/models/roads/gemini/geminiCallModel.ts); the last scene printed above was the one it was sending')
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const MiB = 1024 * 1024
const CEILING = GEMINI_IMAGE_LIMITS.maxRequestBytes
const KEEP = retention.SCREENSHOT_KEEP_RECENT
const model = 'gemini-4-carbon'
const owner = processOwnerForLane(null)
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82])
const shot = (turn: number, rawBytes: number): string => Buffer.concat([PNG_HEAD, Buffer.alloc(rawBytes - PNG_HEAD.length, turn % 251)]).toString('base64')
const computer = { name: 'Computer', prompt: async () => 'Drives the desktop.', inputSchema: z.object({ action: z.string() }), inputJSONSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] } }
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
function params(messages: Message[]): CompatCallModelParams {
  return {
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'adaptive' }, tools: [computer] as never, signal: new AbortController().signal,
    options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: 'high' } as never,
  }
}

type Sent = { bytes: number; contents: string[]; images: number; elided: number; retired: number; newestOnWire: boolean; watched: boolean; signatures: Array<string | undefined> }
let sent: Sent[] = []
let round = 0
let watch: string | undefined
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input)
  if (!url.startsWith('https://gemini.fixture.invalid/')) throw new Error(`unpinned request ${url}`)
  const text = String(init?.body ?? '{}')
  const contents = ((JSON.parse(text) as { contents?: GeminiContent[] }).contents ?? [])
  const last = JSON.stringify(contents.at(-1) ?? {})
  sent.push({
    bytes: Buffer.byteLength(text),
    contents: contents.map(content => createHash('sha256').update(JSON.stringify(content)).digest('hex')),
    images: text.split('"mimeType":"image/png"').length - 1,
    elided: text.split(IMAGE_ELIDED_TEXT).length - 1,
    retired: text.split('earlier screenshot — no longer in view').length - 1,
    newestOnWire: round === 0 || last.includes('"mimeType":"image/png"'),
    watched: watch !== undefined && text.includes(watch),
    signatures: contents.filter(content => content.role === 'model').map(content => content.parts.find(part => part.functionCall !== undefined)?.thoughtSignature),
  })
  round += 1
  return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: `Thought ${round}: look again.`, thought: true }, { functionCall: { name: 'Computer', args: { action: 'screenshot' } }, thoughtSignature: `sig-${round}` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}) as typeof fetch

type Scene = { turns: number; shotRawBytes: number | ((turn: number) => number); documentRawBytes?: number; zooms?: readonly number[]; resumed?: readonly Message[] }
type Ran = { sent: Sent[]; history: Message[]; ids: string[]; refused: string | undefined; moved: number[]; firstMoved: number[] }
async function session(scene: Scene): Promise<Ran> {
  sent = []
  round = 0
  const pathOf = (turn: number): string => `/shots/desktop-shots/${randomUUID().slice(0, 8)}-${turn}-shot.png`
  const opening = scene.documentRawBytes === undefined
    ? 'Drive the editor.'
    : [{ type: 'text', text: 'Drive the editor by this manual.' }, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.alloc(scene.documentRawBytes, 0x41).toString('base64') } }]
  const history: Message[] = scene.resumed === undefined ? [user(opening)] : [...scene.resumed]
  const ids: string[] = []
  let refused: string | undefined
  for (let turn = 1; turn <= scene.turns && refused === undefined; turn++) {
    const minted: AssistantMessage[] = []
    for await (const item of geminiCallModel(params(history))) if (item.type === 'assistant') minted.push(item)
    const refusal = minted.find(message => message.isApiErrorMessage)
    if (refusal) { refused = JSON.stringify(refusal.message.content); break }
    history.push(...minted)
    const call = minted.flatMap(message => message.message.content).find(block => block.type === 'tool_use') as { id: string } | undefined
    if (!call) { refused = `turn ${turn} minted no tool call`; break }
    ids.push(call.id)
    const file = pathOf(turn)
    desktop.setScreen(owner, { toolUseId: call.id, display: 1, displayId: 'main', originX: 0, originY: 0, pointWidth: 1440, pointHeight: 900, imageWidth: 1600, imageHeight: 1000, capturedAt: Date.now(), ...(scene.zooms?.includes(turn) ? { region: true, zoom: true } : {}) })
    desktop.noteScreenshot(owner, call.id, file)
    history.push(user([{ type: 'tool_result', tool_use_id: call.id, content: [
      { type: 'text', text: `screenshot: ${file} — display 1 (1600×1000 px of 1440×900 pt) · cursor (10, 10) · frontmost TextEdit` },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: shot(turn, typeof scene.shotRawBytes === 'number' ? scene.shotRawBytes : scene.shotRawBytes(turn)) } },
    ] }]))
  }
  const firstMoved = sent.map((request, index) => (index === 0 ? -1 : sent[index - 1]!.contents.findIndex((hash, at) => request.contents[at] !== hash)))
  return { sent, history, ids, refused, moved: firstMoved.flatMap((at, index) => (at === -1 ? [] : [index])), firstMoved }
}
const peakOf = (ran: Ran): number => Math.max(...ran.sent.map(request => request.bytes))
const said = (ran: Ran): string => `${ran.moved.length} of ${ran.sent.length} requests rewrote a content an earlier request had sent (requests ${ran.moved.map(index => index + 1).join(', ') || 'none'}) · largest body ${(peakOf(ran) / MiB).toFixed(2)} MiB · images elided by the wire fit, summed: ${ran.sent.reduce((sum, request) => sum + request.elided, 0)} · in the last request ${ran.sent.at(-1)?.images ?? 0} screenshots ride and ${ran.sent.at(-1)?.retired ?? 0} are retired`

try {
  const TURNS = 56
  console.log(`── (a) a Computer session on ${model}: ${TURNS} turns, one screenshot of 0.50 MiB as base64 a turn, against Gemini's ${CEILING / MiB} MiB request ceiling ──`)
  const long = await session({ turns: TURNS, shotRawBytes: 384 * 1024 })
  console.log(`   ${said(long)}`)
  check(`every one of the ${TURNS} turns was answered`, long.refused === undefined && long.sent.length === TURNS, long.refused ?? `${long.sent.length} requests`)
  const batch = long.moved[0] ?? -1
  const nextMove = batch === -1 ? -1 : long.firstMoved.slice(batch + 1).findIndex(at => at !== -1)
  const stableTurns = batch === -1 ? 0 : nextMove === -1 ? long.firstMoved.length - batch - 1 : nextMove
  check(`no request body passes Gemini's ${CEILING / MiB} MiB ceiling`, peakOf(long) <= CEILING, `${peakOf(long)} bytes`)
  check('the older screenshots leave in one batch: exactly one request rewrites content an earlier request had sent', long.moved.length === 1, `${long.moved.length} requests rewrote sent content: ${long.moved.map(index => `#${index + 1}@${long.firstMoved[index]}`).join(' ')}`)
  check(`the batch leaves the newest ${KEEP} screenshots on the wire and names every earlier one by its file`, batch !== -1 && long.sent[batch]!.images === KEEP && long.sent[batch]!.retired === batch - KEEP, batch === -1 ? 'no batch' : `request ${batch + 1}: ${long.sent[batch]!.images} images, ${long.sent[batch]!.retired} retired of ${batch} screenshots`)
  check('the batch comes before the wire fit has to cut: until it, every screenshot rides', batch !== -1 && long.sent.slice(0, batch).every((request, index) => request.images === index && request.elided === 0), batch === -1 ? 'no batch' : JSON.stringify(long.sent.slice(0, batch).map(request => [request.images, request.elided])))
  check('after the batch the next 20 turns and more send every earlier content byte for byte (0 rewrites)', stableTurns >= 20, `${stableTurns} turns without a rewrite after request ${batch + 1}`)
  check('the wire fit never elides an image in this session: retirement keeps the body under the ceiling by itself', long.sent.every(request => request.elided === 0), `${long.sent.filter(request => request.elided > 0).length} requests carried the elision marker`)
  check('retired screenshots stay retired: their count only grows by a batch, never one a turn', batch !== -1 && long.sent.slice(batch).every(request => request.retired === long.sent[batch]!.retired), JSON.stringify(long.sent.slice(Math.max(0, batch)).map(request => request.retired)))
  check('the screenshot the next act reads its pixels from is on the wire in every request, and the conversation still says it is in view', long.sent.every(request => request.newestOnWire) && retention.screenshotVisibleInContext(long.history, long.ids.at(-1) ?? ''), `${long.sent.filter(request => !request.newestOnWire).length} requests lacked the newest screenshot`)
  check('every model turn goes back with the signature Google gave its call, before the batch and after it', (long.sent.at(-1)?.signatures ?? []).every((signature, index) => signature === `sig-${index + 1}`) && (long.sent.at(-1)?.signatures.length ?? 0) === TURNS - 1, JSON.stringify(long.sent.at(-1)?.signatures.filter((signature, index) => signature !== `sig-${index + 1}`).slice(0, 5)))

  console.log('── (b) a road that names no byte ceiling keeps what it kept before ──')
  retention.resetScreenshotRetirementForTesting()
  const unnamed = retention.retireOlderScreenshots(long.history, undefined, undefined, `${owner}-other-road`, { coldPrefix: false })
  check(`the same ${TURNS} screenshots on a warm prefix with no ceiling named: nothing is retired (the count ceiling of ${retention.SCREENSHOT_WIRE_CEILING} still governs)`, unnamed.messages === long.history && unnamed.firstEdited === -1, `firstEdited=${unnamed.firstEdited}`)
  retention.resetScreenshotRetirementForTesting()

  console.log('── (c) a 16 MiB document rides the conversation: a batch could not bring the body under half the ceiling, so retirement stands aside ──')
  const laden = await session({ turns: 20, shotRawBytes: 384 * 1024, documentRawBytes: 12 * MiB })
  console.log(`   ${said(laden)}`)
  check('all 20 turns were answered under the ceiling', laden.refused === undefined && laden.sent.length === 20 && peakOf(laden) <= CEILING, laden.refused ?? `${laden.sent.length} requests, peak ${peakOf(laden)}`)
  check('no screenshot is retired: one retired a turn would rewrite as often as the wire fit and leave fewer in view', laden.sent.every(request => request.retired === 0), JSON.stringify(laden.sent.map(request => request.retired)))
  check('as many screenshots stay in view as the 20 MiB body holds beside the document (7), not the newest three', laden.sent.at(-1)?.images === 7, `${laden.sent.at(-1)?.images} screenshots in the last request`)

  console.log('── (d) screenshots of 4.5 MiB each: three of them already pass half the ceiling, so retirement stands aside ──')
  const heavy = await session({ turns: 10, shotRawBytes: Math.floor(4.5 * MiB * 0.75) })
  console.log(`   ${said(heavy)}`)
  check('all 10 turns were answered under the ceiling', heavy.refused === undefined && heavy.sent.length === 10 && peakOf(heavy) <= CEILING, heavy.refused ?? `${heavy.sent.length} requests, peak ${peakOf(heavy)}`)
  check('no screenshot is retired, and the four the body holds stay in view', heavy.sent.every(request => request.retired === 0) && heavy.sent.at(-1)?.images === 4, `${heavy.sent.at(-1)?.images} screenshots in the last request, retired ${JSON.stringify(heavy.sent.map(request => request.retired))}`)

  console.log('── (e) a batch falls while three zooms stand on a full screenshot: the picture a further zoom is measured in stays ──')
  watch = shot(27, 384 * 1024).slice(0, 64)
  const zoomed = await session({ turns: 31, shotRawBytes: 384 * 1024, zooms: [28, 29, 30, 31] })
  console.log(`   ${said(zoomed)}`)
  const zoomBatch = zoomed.moved[0] ?? -1
  check('the batch falls after the third zoom', zoomed.refused === undefined && zoomBatch === 30 && zoomed.sent[30]!.retired === 26, zoomed.refused ?? `first rewrite at request ${zoomBatch + 1}, retired ${zoomed.sent.at(-1)?.retired}`)
  check('the full screenshot the zooms were cut from rides beside the newest three, and the conversation rightly says it is in view', zoomBatch !== -1 && zoomed.sent[zoomBatch]!.watched && zoomed.sent[zoomBatch]!.images === KEEP + 1 && desktop.zoomedScreenOf(owner)?.toolUseId === zoomed.ids[26] && retention.screenshotVisibleInContext(zoomed.history, zoomed.ids[26] ?? ''), zoomBatch === -1 ? 'no batch' : `request ${zoomBatch + 1}: ${zoomed.sent[zoomBatch]!.images} screenshots ride, the zoomed one ${zoomed.sent[zoomBatch]!.watched ? 'among them' : 'not among them'}`)
  const stripped = retention.retireOlderScreenshots(zoomed.history, 0, 0, undefined, { coldPrefix: true })
  const spared = zoomed.ids.filter(id => retention.screenshotVisibleInContext(stripped.messages, id))
  check('a batch asked to keep none still spares the two screenshots acts are measured in: the zoom base and the newest', JSON.stringify(spared) === JSON.stringify([zoomed.ids[26], zoomed.ids[30]]), `spared ${spared.length}: turns ${spared.map(id => zoomed.ids.indexOf(id) + 1).join(', ')}`)

  console.log('── (f) screenshots of 2 MiB each: the batches keep coming, each measured without what the last one retired ──')
  const repeated = await session({ turns: 24, shotRawBytes: 1.5 * MiB })
  console.log(`   ${said(repeated)}`)
  check('four batches in 24 turns, at requests 9, 14, 19 and 24, each leaving the newest three', repeated.refused === undefined && JSON.stringify(repeated.moved.map(index => index + 1)) === JSON.stringify([9, 14, 19, 24]) && repeated.moved.every(index => repeated.sent[index]!.images === KEEP), repeated.refused ?? `rewrites at requests ${repeated.moved.map(index => index + 1).join(', ')}; images there ${repeated.moved.map(index => repeated.sent[index]!.images).join(', ')}`)
  check('the wire fit never has to cut between them', repeated.sent.every(request => request.elided === 0) && peakOf(repeated) <= CEILING, `${repeated.sent.filter(request => request.elided > 0).length} requests carried the elision marker, peak ${peakOf(repeated)}`)

  console.log('── (g) the room a batch would free leaves out the screenshot in use ──')
  const based = await session({ turns: 7, shotRawBytes: turn => (turn === 3 ? 4.5 * MiB : 1.5 * MiB), zooms: [4, 5, 6, 7] })
  console.log(`   ${said(based)}`)
  check('a 6 MiB zoom base, three zooms and two older screenshots (16 MiB): retiring the two would leave 12 MiB, over half, so nothing is retired and all six ride', based.refused === undefined && based.sent.every(request => request.retired === 0) && based.sent.at(-1)?.images === 6, based.refused ?? `${based.sent.at(-1)?.images} ride, retired ${JSON.stringify(based.sent.map(request => request.retired))}`)

  console.log('── (h) a session resumed two hours later, fourteen screenshots in it: cold once, then warm by its own replies ──')
  const earlier = await session({ turns: 14, shotRawBytes: 96 * 1024 })
  const stoppedAt = Date.now() - 2 * 3_600_000
  const restored = earlier.history.map(row => ({ ...row, timestamp: new Date(stoppedAt).toISOString() }) as Message)
  await restoreSessionStateFromListing({ messages: restored }, () => undefined)
  const resumed = await session({ turns: 10, shotRawBytes: 96 * 1024, resumed: restored })
  console.log(`   ${said(resumed)}`)
  check('the restore reads the transcript\'s last reply as the last completion, two hours back, and no Gemini completion moves that stamp', getLastApiCompletionTimestamp() === stoppedAt && resumed.refused === undefined && resumed.sent.length === 10, `stamp ${getLastApiCompletionTimestamp()} against ${stoppedAt}; ${resumed.refused ?? `${resumed.sent.length} requests`}`)
  check('the first request after the resume meets a cold prefix and retires the older screenshots once: three ride, eleven are named by file', resumed.sent[0]?.images === KEEP && resumed.sent[0]?.retired === 11, `${resumed.sent[0]?.images} ride, ${resumed.sent[0]?.retired} retired`)
  check('from then on the prefix is warm by the conversation\'s own last reply: no request rewrites what was sent, no further screenshot is retired, and the view grows again to twelve', resumed.moved.length === 0 && resumed.sent.every(request => request.retired === 11) && resumed.sent.at(-1)?.images === 12, `${resumed.moved.length} of ${resumed.sent.length} requests rewrote sent content; retired ${JSON.stringify(resumed.sent.map(request => request.retired))}; ${resumed.sent.at(-1)?.images} in view at the end`)
} finally {
  globalThis.fetch = realFetch
}
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)

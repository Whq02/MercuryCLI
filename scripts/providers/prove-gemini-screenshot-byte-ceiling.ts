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
const { noteScreenshot } = await import('../../src/integrations/desktop/desktopSession.ts')
const { processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'
import type { CompatCallModelParams } from '../../src/models/roads/openaicompat/compatChatCallModel.ts'
import type { GeminiContent } from '../../src/models/roads/gemini/geminiCodec.ts'

let passes = 0
let failures = 0
const HINT = 'to fix, change when retireOlderScreenshots retires a batch (src/integrations/desktop/screenshotRetention.ts), the byte ceiling the Gemini lane names (requestByteCeiling in src/models/roads/gemini/geminiCallModel.ts, passed on in src/models/roads/openaicompat/chat-call-model/prepare.ts) or the limit itself (GEMINI_IMAGE_LIMITS in src/models/roads/mediaLimits.ts)'
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) passes++
  else failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${detail ? `${detail} | ` : ''}${HINT}` : ''}`)
}
const watchdog = setTimeout(() => {
  console.log('\nTIMEOUT — the screenshot byte-ceiling prover exceeded 300s inside geminiCallModel (src/models/roads/gemini/geminiCallModel.ts); the last turn printed above was the one it was sending')
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const MiB = 1024 * 1024
const TURNS = 56
const SHOT_RAW_BYTES = 384 * 1024
const KEEP = retention.SCREENSHOT_KEEP_RECENT
const model = 'gemini-4-carbon'
const owner = String(processOwnerForLane(null))
const pathOf = (turn: number): string => `/shots/desktop-shots/${1000 + turn}-shot.png`
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82])
const shot = (turn: number): string => Buffer.concat([PNG_HEAD, Buffer.alloc(SHOT_RAW_BYTES - PNG_HEAD.length, turn % 251)]).toString('base64')
const computer = { name: 'Computer', prompt: async () => 'Drives the desktop.', inputSchema: z.object({ action: z.string() }), inputJSONSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] } }
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
function params(messages: Message[]): CompatCallModelParams {
  return {
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'adaptive' }, tools: [computer] as never, signal: new AbortController().signal,
    options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: 'high' } as never,
  }
}

type Sent = { bytes: number; contents: string[]; images: number; elided: number; retired: number; newestOnWire: boolean; signatures: Array<string | undefined> }
const sent: Sent[] = []
let round = 0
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
    images: text.split('"inlineData"').length - 1,
    elided: text.split(IMAGE_ELIDED_TEXT).length - 1,
    retired: text.split('earlier screenshot — no longer in view').length - 1,
    newestOnWire: round === 0 || last.includes('"inlineData"'),
    signatures: contents.filter(content => content.role === 'model').map(content => content.parts.find(part => part.functionCall !== undefined)?.thoughtSignature),
  })
  round += 1
  return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: `Thought ${round}: look again.`, thought: true }, { functionCall: { name: 'Computer', args: { action: 'screenshot' } }, thoughtSignature: `sig-${round}` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}) as typeof fetch

const firstMoved = (before: Sent, after: Sent): number => before.contents.findIndex((hash, index) => after.contents[index] !== hash)

try {
  console.log(`── a Computer session on ${model}: ${TURNS} turns, each returning one screenshot of ${(Buffer.byteLength(shot(1)) / MiB).toFixed(2)} MiB as base64, against Gemini's ${GEMINI_IMAGE_LIMITS.maxRequestBytes / MiB} MiB request ceiling ──`)
  const history: Message[] = [user('Drive the editor.')]
  const ids: string[] = []
  let refused: string | undefined
  for (let turn = 1; turn <= TURNS && refused === undefined; turn++) {
    const minted: AssistantMessage[] = []
    for await (const item of geminiCallModel(params(history))) if (item.type === 'assistant') minted.push(item)
    const refusal = minted.find(message => message.isApiErrorMessage)
    if (refusal) { refused = JSON.stringify(refusal.message.content); break }
    history.push(...minted)
    const call = minted.flatMap(message => message.message.content).find(block => block.type === 'tool_use') as { id: string } | undefined
    if (!call) { refused = `turn ${turn} minted no tool call`; break }
    ids.push(call.id)
    noteScreenshot(null, call.id, pathOf(turn))
    history.push(user([{ type: 'tool_result', tool_use_id: call.id, content: [
      { type: 'text', text: `screenshot: ${pathOf(turn)} — display 1 (1600×1000 px of 1440×900 pt) · cursor (10, 10) · frontmost TextEdit` },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: shot(turn) } },
    ] }]))
  }
  check(`every one of the ${TURNS} turns was answered`, refused === undefined && sent.length === TURNS, refused ?? `${sent.length} requests`)

  const moves = sent.map((request, index) => (index === 0 ? -1 : firstMoved(sent[index - 1]!, request)))
  const moved = moves.flatMap((at, index) => (at === -1 ? [] : [index]))
  const batch = moved[0] ?? -1
  const stableAfter = batch === -1 ? 0 : moves.slice(batch + 1).findIndex(at => at !== -1)
  const stableTurns = batch === -1 ? 0 : stableAfter === -1 ? moves.length - batch - 1 : stableAfter
  const peak = Math.max(...sent.map(request => request.bytes))
  console.log(`   requests that rewrote a content an earlier request had already sent: ${moved.length} of ${TURNS} (at requests ${moved.map(index => index + 1).join(', ') || 'none'}; first rewritten content ${moved.map(index => moves[index]).join(', ') || 'none'})`)
  console.log(`   largest body ${(peak / MiB).toFixed(2)} MiB · images elided by the wire fit, summed over all requests: ${sent.reduce((sum, request) => sum + request.elided, 0)} · screenshots retired in the last request: ${sent.at(-1)?.retired ?? 0}`)

  check(`no request body passes Gemini's ${GEMINI_IMAGE_LIMITS.maxRequestBytes / MiB} MiB ceiling`, peak <= GEMINI_IMAGE_LIMITS.maxRequestBytes, `${peak} bytes`)
  check('the older screenshots leave in one batch: exactly one request rewrites content an earlier request had sent', moved.length === 1, `${moved.length} requests rewrote sent content: ${moved.map(index => `#${index + 1}@${moves[index]}`).join(' ')}`)
  check(`the batch leaves the newest ${KEEP} screenshots on the wire and names every earlier one by its file`, batch !== -1 && sent[batch]!.images === KEEP && sent[batch]!.retired === batch - KEEP, batch === -1 ? 'no batch' : `request ${batch + 1}: ${sent[batch]!.images} images, ${sent[batch]!.retired} retired of ${batch} screenshots`)
  check('the batch comes before the wire fit has to cut: until it, every screenshot rides', batch !== -1 && sent.slice(0, batch).every((request, index) => request.images === index && request.elided === 0), batch === -1 ? 'no batch' : JSON.stringify(sent.slice(0, batch).map(request => [request.images, request.elided])))
  check(`after the batch the next 20 turns and more send every earlier content byte for byte (0 rewrites)`, stableTurns >= 20, `${stableTurns} turns without a rewrite after request ${batch + 1}`)
  check('the wire fit never elides an image in this session: retirement keeps the body under the ceiling by itself', sent.every(request => request.elided === 0), `${sent.filter(request => request.elided > 0).length} requests carried the elision marker`)
  check('retired screenshots stay retired: their count only grows by a batch, never one a turn', batch !== -1 && sent.slice(batch).every(request => request.retired === sent[batch]!.retired), JSON.stringify(sent.slice(Math.max(0, batch)).map(request => request.retired)))
  check('the screenshot the next act reads its pixels from is on the wire in every request, and the conversation still says it is in view', sent.every(request => request.newestOnWire) && retention.screenshotVisibleInContext(history, ids.at(-1) ?? ''), `${sent.filter(request => !request.newestOnWire).length} requests lacked the newest screenshot`)
  check('every model turn goes back with the signature Google gave its call, before the batch and after it', (sent.at(-1)?.signatures ?? []).every((signature, index) => signature === `sig-${index + 1}`) && (sent.at(-1)?.signatures.length ?? 0) === TURNS - 1, JSON.stringify(sent.at(-1)?.signatures.filter((signature, index) => signature !== `sig-${index + 1}`).slice(0, 5)))

  console.log('── a road that names no byte ceiling keeps what it kept before ──')
  retention.resetScreenshotRetirementForTesting()
  const unnamed = retention.retireOlderScreenshots(history, undefined, undefined, `${owner}-other-road`, { coldPrefix: false })
  check(`the same ${TURNS} screenshots on a warm prefix with no ceiling named: nothing is retired (the count ceiling of ${retention.SCREENSHOT_WIRE_CEILING} still governs)`, unnamed.messages === history && unnamed.firstEdited === -1, `firstEdited=${unnamed.firstEdited}`)
  retention.resetScreenshotRetirementForTesting()
} finally {
  globalThis.fetch = realFetch
}
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)

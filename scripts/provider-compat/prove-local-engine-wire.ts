#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'local-engine-wire-proof-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond ? ` — change ${ENGINE_WIRE_AT}` : ''}`)
}
const ENGINE_WIRE_AT = 'by section: section 1 buildLocalExtras and mercuryEngineEffortWire in src/models/roads/openaicompat/compatWire.ts (the dial in localEffortFor, src/models/roads/registerCapabilities.ts, and mercuryEngineOutputCeiling in src/models/roads/local/localCallModel.ts); section 2 the turn in src/models/roads/openaicompat/compatChatCallModel.ts with the profile from localLaneProfileFor in src/models/roads/local/localCallModel.ts'
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}

type Route = (req: IncomingMessage, body: string, res: ServerResponse) => boolean
function serve(route: Route): Promise<{ server: Server; root: string; port: number }> {
  return new Promise(resolve => {
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', chunk => {
        body += String(chunk)
      })
      req.on('end', () => {
        if (!route(req, body, res)) {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'not found' }))
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, root: `http://127.0.0.1:${port}`, port })
    })
  })
}
function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
  return true
}
const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
const WINDOW = 32768
const TIMINGS = { cache_n: 512, prompt_n: 128, prompt_ms: 58, prompt_per_second: 2206, predicted_n: 3, predicted_ms: 27, predicted_per_second: 109 }

const chatBodies: Record<string, unknown>[] = []
const engine = await serve((req, body, res) => {
  const url = req.url ?? ''
  if (req.method === 'GET' && url === '/health') return json(res, 200, { status: 'ok', model: 'qwen3.5-2b', memory: { active: 2_040_109_465 }, version: '1.0.0', backend: 'cpu', device: 'Apple M5 Pro', served_by: 'mercury-llamacpp' })
  if (req.method === 'GET' && /\/models$/.test(url)) return json(res, 200, { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1793822261, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: WINDOW, reasoning: { default_enabled: true, supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none'] } }] })
  if (req.method === 'POST' && url === '/v1/chat/completions') {
    const parsed = JSON.parse(body || '{}') as Record<string, unknown>
    chatBodies.push(parsed)
    const thinks = parsed.reasoning_effort !== 'none'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'qwen3.5-2b', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] }))
    if (thinks) res.write(sse({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'qwen3.5-2b', choices: [{ index: 0, delta: { reasoning_content: 'Thinking.' }, finish_reason: null }] }))
    res.write(sse({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'qwen3.5-2b', choices: [{ index: 0, delta: { content: 'Hello.' }, finish_reason: null }] }))
    res.write(sse({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'qwen3.5-2b', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
    res.write(sse({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'qwen3.5-2b', choices: [], usage: { prompt_tokens: 640, completion_tokens: 3, total_tokens: 643, prompt_tokens_details: { cached_tokens: 512 }, completion_tokens_details: { reasoning_tokens: thinks ? 2 : 0 } }, timings: TIMINGS }))
    res.write('data: [DONE]\n\n')
    res.end()
    return true
  }
  return false
})
process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=${engine.root}`

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { refreshLocalDiscovery } = await import('../../src/models/roads/local/localDiscovery.ts')
const { localRecordFor } = await import('../../src/models/roads/local/localCatalogue.ts')
const { localLaneProfileFor, localModelAcceptsEffort, mercuryEngineEffortApplied, mercuryEngineOutputCeiling } = await import('../../src/models/roads/local/localCallModel.ts')
const wire = await import('../../src/models/roads/openaicompat/compatWire.ts')
const { compatChatCallModel } = await import('../../src/models/roads/openaicompat/compatChatCallModel.ts')
const { effortVocabularyFor } = await import('../../src/models/facts/capabilities.ts')

await refreshLocalDiscovery({ force: true })
const record = localRecordFor('local/qwen3.5-2b')
check("the fixture is discovered as a record of Mercury's engine, with its bytes in use", record?.server === 'mercury' && record.thinkingDeclared === true && record.servedBytes === 2_040_109_465 && record.contextWindow?.tokens === WINDOW, JSON.stringify(record))
if (record === undefined) {
  engine.server.close()
  console.log('\nprove-local-engine-wire: 1 FAILED')
  process.exit(1)
}

section('§1 effort → reasoning_effort plus a thinking budget per level; none at low and with thinking off')
{
  const extras = (effortValue: string | undefined, thinkingEnabled: boolean, maxOutputTokensOverride: number | undefined = undefined) => wire.buildLocalExtras({ wireModel: record.id, effortValue, thinkingEnabled, maxOutputTokensOverride, server: 'mercury', acceptsEffort: localModelAcceptsEffort(record) }) as { reasoning_effort?: string; thinking_budget?: number; max_tokens?: number; stream_options?: { include_usage?: boolean } }
  check('⌥T off ⇒ reasoning_effort none and no budget', extras('high', false).reasoning_effort === 'none' && extras('high', false).thinking_budget === undefined, JSON.stringify(extras('high', false)))
  check('low ⇒ none (thinking off at low)', extras('low', true).reasoning_effort === 'none' && extras('low', true).thinking_budget === undefined, JSON.stringify(extras('low', true)))
  check('medium ⇒ medium with a 4096 budget', extras('medium', true).reasoning_effort === 'medium' && extras('medium', true).thinking_budget === 4096, JSON.stringify(extras('medium', true)))
  check('high ⇒ high with a 16384 budget', extras('high', true).reasoning_effort === 'high' && extras('high', true).thinking_budget === 16384, JSON.stringify(extras('high', true)))
  check('xhigh ⇒ xhigh with a 32768 budget', extras('xhigh', true).reasoning_effort === 'xhigh' && extras('xhigh', true).thinking_budget === 32768)
  check('max ⇒ max with a 65536 budget', extras('max', true).reasoning_effort === 'max' && extras('max', true).thinking_budget === 65536)
  check('no effort asked ⇒ no field (the template default)', extras(undefined, true).reasoning_effort === undefined && extras(undefined, true).thinking_budget === undefined)
  check('include_usage and max_tokens ride every request', extras('high', true, 4096).stream_options?.include_usage === true && extras('high', true, 4096).max_tokens === 4096)
  check('the budget stays under max_tokens less a 2048-token answer reserve (max_tokens counts the thinking)', extras('high', true, 4096).thinking_budget === 2048 && extras('xhigh', true, 40000).thinking_budget === 32768, JSON.stringify([extras('high', true, 4096), extras('xhigh', true, 40000)]))
  check('no budget rides when max_tokens leaves no room for an answer', extras('high', true, 1024).thinking_budget === undefined && extras('high', true, 1024).reasoning_effort === 'high')
  const plain = wire.buildLocalExtras({ wireModel: 'x', effortValue: 'high', thinkingEnabled: true, maxOutputTokensOverride: undefined, server: 'mercury', acceptsEffort: false }) as { reasoning_effort?: string }
  check('a model without a thinking template gets no effort field', plain.reasoning_effort === undefined)
  const dial = effortVocabularyFor('local/qwen3.5-2b')
  check("the dial is Mercury's ladder low · medium · high · xhigh · max, thinking-gated with 'none' as the off word", dial.kind === 'provider' && JSON.stringify(dial.vocabulary) === JSON.stringify(['low', 'medium', 'high', 'xhigh', 'max']) && dial.thinkingGated === true && dial.thinkingOffWire === 'none', JSON.stringify(dial))
  check('the output ceiling is half the served window, never past 32768', mercuryEngineOutputCeiling(record) === WINDOW / 2 && mercuryEngineOutputCeiling({ ...record, contextWindow: { tokens: 262_144, source: 'served' } }) === 32768, String(mercuryEngineOutputCeiling(record)))
  check('/effort says what the next request carries: low is sent as none, high as high; a model on another server gets no such receipt', mercuryEngineEffortApplied('local/qwen3.5-2b', 'low') === 'none' && mercuryEngineEffortApplied('local/qwen3.5-2b', 'high') === 'high' && mercuryEngineEffortApplied('claude-opus-5-5', 'high') === undefined, JSON.stringify([mercuryEngineEffortApplied('local/qwen3.5-2b', 'low'), mercuryEngineEffortApplied('local/qwen3.5-2b', 'high')]))
}

section('§2 a turn through the local lane: the body and the effort stamp')
const profile = localLaneProfileFor(record)
check("the profile posts to the chat-completions route under the engine's own name and keeps every row's reasoning", profile.requestUrl() === `${engine.root}/v1/chat/completions` && profile.providerLabel === "Mercury's engine" && profile.keepsReasoningHistory?.(record.id) === true)
async function drive(thinking: boolean, effortValue: string): Promise<{ body: Record<string, unknown> | undefined; effort: Record<string, unknown> | undefined; usage: Record<string, unknown> | undefined }> {
  const before = chatBodies.length
  let effort: Record<string, unknown> | undefined
  let usage: Record<string, unknown> | undefined
  for await (const item of compatChatCallModel(profile, {
    messages: [{ type: 'user', message: { role: 'user', content: 'hi' }, uuid: '00000000-0000-4000-8000-000000000001', timestamp: new Date().toISOString() }] as never,
    systemPrompt: ['sys'] as never,
    thinkingConfig: (thinking ? { type: 'enabled', budget_tokens: 1024 } : { type: 'disabled' }) as never,
    tools: [] as never,
    signal: new AbortController().signal,
    options: { model: 'local/qwen3.5-2b', querySource: 'user', effortValue, getToolPermissionContext: async () => ({ mode: 'default' }) as never } as never,
  })) {
    const row = item as { type?: string; effort?: Record<string, unknown>; message?: { usage?: Record<string, unknown> } }
    if (row.type === 'assistant' && row.effort !== undefined) effort = row.effort
    if (row.type === 'assistant' && row.message?.usage !== undefined) usage = row.message.usage
  }
  return { body: chatBodies.length > before ? chatBodies.at(-1) : undefined, effort, usage }
}
const off = await drive(false, 'high')
check('⌥T off: the body carries reasoning_effort none and no budget', off.body?.reasoning_effort === 'none' && off.body?.thinking_budget === undefined, JSON.stringify({ reasoning_effort: off.body?.reasoning_effort, thinking_budget: off.body?.thinking_budget }))
check('⌥T off: max_tokens rides at the output ceiling', off.body?.max_tokens === WINDOW / 2, String(off.body?.max_tokens))
check('⌥T off: the stamp says thinking off', off.effort?.applied === 'thinking off', JSON.stringify(off.effort))
const on = await drive(true, 'high')
check('high: the body carries reasoning_effort high with the budget held under max_tokens by the answer reserve', on.body?.reasoning_effort === 'high' && typeof on.body?.max_tokens === 'number' && on.body?.thinking_budget === Math.min(16384, on.body.max_tokens - 2048), JSON.stringify({ reasoning_effort: on.body?.reasoning_effort, thinking_budget: on.body?.thinking_budget, max_tokens: on.body?.max_tokens }))
check('high: the stamp shows the level asked and sent', on.effort?.asked === 'high' && on.effort?.applied === 'high' && String(on.effort?.wire).includes('reasoning_effort=high'), JSON.stringify(on.effort))
check("the turn's usage reads the prompt, the cached share and the reply from the engine's usage chunk", on.usage?.input_tokens === 128 && on.usage?.cache_read_input_tokens === 512 && on.usage?.output_tokens === 3, JSON.stringify(on.usage))

engine.server.close()
console.log(`\nprove-local-engine-wire: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)

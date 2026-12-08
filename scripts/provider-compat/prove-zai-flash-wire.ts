#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { strict as assert } from 'node:assert'
import { rmSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { proofHome } from '../lib/hermetic.ts'
import { z } from 'zod/v4'
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'
import type { CompatCallModelParams } from '../../src/models/roads/openaicompat/compatChatCallModel.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_HOME = proofHome
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.MERCURY_ZAI_API_BASE = 'https://zai.fixture.invalid/v4'
process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS = '5000'
for (const key of ['ZAI_API_KEY', 'MERCURY_MODEL', 'MERCURY_EFFORT_LEVEL', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'MERCURY_MAX_RETRIES', 'NODE_ENV']) delete process.env[key]

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const { writeStoredZaiApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
const { zaiCallModel } = await import('../../src/models/roads/zai/zaiCallModel.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { effortVocabularyFor } = await import('../../src/models/facts/capabilities.ts')

let count = 0
const check = (name: string, ok: unknown, detail = ''): void => {
  assert.ok(ok, `${name}${detail ? ` — ${detail}` : ''}`)
  count++
  console.log(`[PASS] ${name}`)
}
const j = (v: unknown): string => JSON.stringify(v)

const posted: Array<{ url: string; authorization: string | null; body: Record<string, unknown> }> = []
const sseChunk = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
function sseResponse(chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}
const chatChunks = (model: string): string[] => [
  sseChunk({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }),
  sseChunk({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 19, completion_tokens: 3, total_tokens: 22, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } }),
  'data: [DONE]\n\n',
]
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input)
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  posted.push({ url, authorization: new Headers(init?.headers).get('authorization'), body })
  if (url.includes('/chat/completions')) return sseResponse(chatChunks(String(body.model ?? 'm')))
  return Response.json({ error: 'unexpected fixture url' }, { status: 404 })
}) as typeof fetch

const user = (content: string): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
function params(modelId: string, effortValue: string | undefined, thinking: boolean): CompatCallModelParams {
  return {
    messages: [user('Reply with the single word OK.')],
    systemPrompt: asSystemPrompt(['Only answer the request.']),
    thinkingConfig: (thinking ? { type: 'enabled', budget_tokens: 1024 } : { type: 'disabled' }) as never,
    tools: [],
    signal: new AbortController().signal,
    options: { model: modelId, querySource: 'agent:builtin:mercury-crew', agentId: 'a-zai-flash-fixture', onWait: () => {}, isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], ...(effortValue !== undefined ? { effortValue } : {}) } as never,
  }
}
async function drive(modelId: string, effortValue: string | undefined, thinking: boolean): Promise<{ body: Record<string, unknown> | undefined; items: unknown[] }> {
  const before = posted.length
  const items: unknown[] = []
  for await (const item of zaiCallModel(params(modelId, effortValue, thinking) as never)) items.push(item)
  return { body: posted.length > before ? posted.at(-1)?.body : undefined, items }
}
const settled = (items: unknown[]): boolean => items.some(item => (item as { type?: string; isApiErrorMessage?: boolean }).type === 'assistant' && (item as { isApiErrorMessage?: boolean }).isApiErrorMessage !== true)

async function proveNativeReplay(): Promise<void> {
  globalThis.fetch = realFetch
  const key = 'zai-native-replay-fixture-key'
  const tool = { name: 'FixtureEcho', description: async () => 'Echo', prompt: async () => 'Echo', inputSchema: z.object({ text: z.string() }), userFacingName: () => 'Echo', isEnabled: () => true, isConcurrencySafe: () => true, isReadOnly: () => true, isMcp: false, needsPermissions: () => false } as never
  let reasoning = '  first\ntrace  '
  let toolId: string | undefined = 'call_one'
  const rawArgs = '{ "text": "hello" }'
  let history: Array<{ role: string; reasoning_content?: string; tool_calls?: Array<{ function: { arguments: string } }> }> = []
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const body = await req.json()
    history = body.messages
    const chunk = (delta: object, finish_reason: string | null) => sseChunk({ id: 'fixture', model: body.model, choices: [{ index: 0, delta, finish_reason }] })
    return sseResponse([chunk({ reasoning_content: reasoning.slice(0, 4) }, null), chunk({ reasoning_content: reasoning.slice(4) }, null), chunk(toolId ? { tool_calls: [{ index: 0, id: toolId, type: 'function', function: { name: 'FixtureEcho', arguments: rawArgs } }] } : { content: 'Done' }, toolId ? 'tool_calls' : 'stop'), 'data: [DONE]\n\n'])
  } })
  const base = `http://127.0.0.1:${server.port}`
  process.env.MERCURY_ZAI_API_BASE = `${base}/standard`
  process.env.MERCURY_ZAI_CODING_API_BASE = `${base}/coding`
  async function turn(model: string, messages: Message[]): Promise<AssistantMessage[]> {
    const rows: AssistantMessage[] = []
    for await (const event of zaiCallModel({ ...params(model, undefined, true), messages, tools: [tool] } as never)) if (event.type === 'assistant') rows.push(event)
    assert.ok(rows.length && rows.every(row => !row.isApiErrorMessage), 'zaiCallModel must yield non-error assistant rows for the GLM-5.4 fixture; check src/models/roads/zai/zaiCallModel.ts')
    return JSON.parse(JSON.stringify(rows))
  }
  const result = (id: string): Message => ({ ...user(''), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'echo' }] } }) as Message
  const traces = () => history.flatMap(row => row.reasoning_content === undefined ? [] : [row.reasoning_content])
  try {
    writeStoredZaiApiKey(key, 'general')
    const opening = user('Echo twice')
    const first = await turn('glm-5.4', [opening])
    const afterFirst = [opening, ...first, result('call_one')]
    const original = reasoning
    reasoning = 'second trace'; toolId = 'call_two'
    const second = await turn('glm-5.4', afterFirst)
    check('5.4 standard replays the exact reasoning and original tool arguments on the next request', j(traces()) === j([original]) && history.find(row => row.role === 'assistant')?.tool_calls?.[0]?.function.arguments === rawArgs)
    toolId = undefined
    await turn('glm-5.4', [...afterFirst, ...second, result('call_two')])
    check('consecutive tool rounds replay their own reasoning, once, in order', j(traces()) === j([original, reasoning]))
    const edited = structuredClone(afterFirst)
    for (const row of edited) if (row.type === 'assistant') for (const block of row.message.content) if (block.type === 'thinking') block.thinking += '!'
    await turn('glm-5.4', edited); check('edited thoughts are not replayed', traces().length === 0)
    const altered = structuredClone(afterFirst)
    for (const row of altered) if (row.type === 'assistant' && row.providerTurn) (row.providerTurn.assistant as { reasoning_content: string }).reasoning_content = 'replaced'
    await turn('glm-5.4', altered); check('a modified persisted wire record fails its projection', traces().length === 0)
    const unsigned = structuredClone(afterFirst)
    for (const row of unsigned) if (row.type === 'assistant') delete row.providerTurn
    await turn('glm-5.4', unsigned); check('foreign unsigned history is not replayed', traces().length === 0)
    await turn('glm-5.5', afterFirst); check('another GLM model does not inherit reasoning', traces().length === 0)
    writeStoredZaiApiKey('another-fixture-key', 'general')
    await turn('glm-5.4', afterFirst); check('another account cannot replay a persisted turn', traces().length === 0)
    writeStoredZaiApiKey(key, 'coding')
    await turn('glm-5.4', afterFirst); check('another endpoint cannot replay a persisted turn', traces().length === 0)
    for (const plan of ['coding', 'general'] as const) {
      writeStoredZaiApiKey(key, plan)
      const old = await turn('glm-5.3', [opening])
      await turn('glm-5.3', [opening, ...old, user('continue')])
      check(`5.3 ${plan}: only Coding Plan preserves thinking`, j(traces()) === j(plan === 'coding' ? [reasoning] : []))
    }
    writeStoredZaiApiKey(key, 'coding')
    const vision = await turn('glm-4.6v', [opening])
    await turn('glm-4.6v', [opening, ...vision, user('continue')])
    check('the earlier GLM vision model preserves its signed turn on Coding Plan', j(traces()) === j([reasoning]))
    check('neither the credential nor its full digest survives in durable assistant rows', !j(first).includes(key) && !j(first).includes(createHash('sha256').update(key).digest('hex')))
  } finally { server.stop(true) }
}

try {
  writeStoredZaiApiKey('zai-fixture-stored-coding-key', 'coding')
  const low = await drive('glm-5.3-flash', 'low', true)
  check('glm-5.3-flash dispatches through the Z.AI road to the fixture base with the bearer key', low.body !== undefined && posted.at(-1)?.url === 'https://zai.fixture.invalid/v4/chat/completions' && posted.at(-1)?.authorization === 'Bearer zai-fixture-stored-coding-key' && settled(low.items), 'zaiCallModel in src/models/roads/zai/zaiCallModel.ts must post to the Z.AI base with the stored coding key as bearer and settle a reply; ' + j({ url: posted.at(-1)?.url, body: low.body }))
  check('the plain id rides the wire, never a [1m] suffix', low.body?.model === 'glm-5.3-flash', 'the request built by zaiCallModel in src/models/roads/zai/zaiCallModel.ts must send the plain model id; sent: ' + j(low.body?.model))
  check("the flash dial speaks its own vocabulary: 'low' rides as low", low.body?.reasoning_effort === 'low' && (low.body?.thinking as { type?: string })?.type === 'enabled', 'the request built by zaiCallModel in src/models/roads/zai/zaiCallModel.ts must send the session effort as reasoning_effort and thinking enabled for the flash id; ' + j(low.body))
  const max = await drive('glm-5.3-flash', 'max', true)
  check("'max' rides as max", max.body?.reasoning_effort === 'max', 'the flash vocabulary (effortVocabularyFor in src/models/facts/capabilities.ts) must carry max through zaiCallModel; sent: ' + j(max.body?.reasoning_effort))
  const xhigh = await drive('glm-5.3-flash', 'xhigh', true)
  check("a level the flash vocabulary lacks steps to the nearest rung below: 'xhigh' rides as high", xhigh.body?.reasoning_effort === 'high', 'an effort outside the flash vocabulary (effortVocabularyFor in src/models/facts/capabilities.ts) must step to the nearest rung below on the zaiCallModel wire; sent: ' + j(xhigh.body?.reasoning_effort))
  const off = await drive('glm-5.3-flash', 'low', false)
  check('with the session thinking off the flash wire still sends thinking enabled (the lock)', (off.body?.thinking as { type?: string })?.type === 'enabled', 'the flash id must keep thinking enabled on the wire whatever the session says: see zaiCallModel in src/models/roads/zai/zaiCallModel.ts; sent: ' + j(off.body?.thinking))
  const flashx = await drive('glm-5.3-flashx', 'high', false)
  check('glm-5.3-flashx carries the same lock and dial', (flashx.body?.thinking as { type?: string })?.type === 'enabled' && flashx.body?.reasoning_effort === 'high', 'glm-5.3-flashx must get the same thinking lock and effort dial as glm-5.3-flash: see zaiCallModel in src/models/roads/zai/zaiCallModel.ts; ' + j(flashx.body))
  const older = await drive('glm-5.2', 'xhigh', false)
  check('glm-5.2 keeps its seven-level dial and the session thinking choice', older.body?.reasoning_effort === 'xhigh' && (older.body?.thinking as { type?: string })?.type === 'disabled', 'glm-5.2 must keep its own seven-level dial and the session thinking choice: see zaiCallModel in src/models/roads/zai/zaiCallModel.ts; ' + j(older.body))
  const turbo = await drive('glm-5-turbo', 'high', true)
  check('an id with no documented dial rides without one', turbo.body !== undefined && turbo.body.reasoning_effort === undefined && settled(turbo.items), 'an id with no documented dial must send no reasoning_effort: see zaiCallModel in src/models/roads/zai/zaiCallModel.ts; ' + j(turbo.body))
  check('the capability edge and the wire agree on the flash vocabulary', effortVocabularyFor('glm-5.3-flash').kind === 'provider' && (effortVocabularyFor('glm-5.3-flash') as { vocabulary: string[] }).vocabulary.join(',') === 'low,high,max', 'effortVocabularyFor in src/models/facts/capabilities.ts must return a provider vocabulary of low, high, max for glm-5.3-flash')
  check('no fixture body carries the key', posted.every(call => !JSON.stringify(call.body).includes('zai-fixture-stored-coding-key')), 'the stored key must travel only in the authorization header: find where zaiCallModel in src/models/roads/zai/zaiCallModel.ts puts it into the request body')
  await proveNativeReplay()
  console.log(`ZAI FLASH WIRE GREEN (${count} checks; fixture only)`)
} finally {
  rmSync(proofHome, { recursive: true, force: true })
}

#!/usr/bin/env bun
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { removeScratch } from '../lib/removeScratch.ts'
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const argv = process.argv.slice(2)
const option = (name: string): string | undefined => { const at = argv.indexOf(`--${name}`); return at >= 0 ? argv[at + 1] : undefined }
const model = option('model') ?? 'bedrock/global.amazon.ergo-1.0'
const probes = !argv.includes('--no-probes')
const key = process.env.AWS_BEARER_TOKEN_BEDROCK?.trim()
if (!key || argv.includes('--help')) {
  console.log('usage: AWS_BEARER_TOKEN_BEDROCK=<Amazon Bedrock API key> bun scripts/provider-compat/live-bedrock-ergo.ts [--model bedrock/us.amazon.ergo-1.0] [--no-probes]')
  console.log('It sends real, billed requests to bedrock-runtime in the Region of MERCURY_BEDROCK_REGION, else AWS_REGION, else AWS_DEFAULT_REGION, else us-west-2: two through the product road, then three printed probes.')
  process.exit(2)
}
delete process.env.MERCURY_HOME
const home = mkdtempSync(join(tmpdir(), 'live-bedrock-ergo-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
for (const name of ['MERCURY_BEDROCK_API_BASE', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_EFFORT_LEVEL', 'MERCURY_MODEL']) delete process.env[name]

const masked = (text: string): string => text.split(key).join(`<the key, ${key.length} characters, ending ${key.slice(-4)}>`)
const show = (value: unknown): string => masked(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
type Exchange = { url: string; method: string; headers: Record<string, string>; body: string; status?: number; answered?: Record<string, string>; text?: string; failed?: string }
const exchanges: Exchange[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!/^bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com$/.test(new URL(url).hostname)) throw new Error(`the live check asks bedrock-runtime alone, and something asked for ${new URL(url).host}`)
  const exchange: Exchange = { url, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers)), body: typeof init?.body === 'string' ? init.body : '' }
  exchanges.push(exchange)
  try {
    const response = await realFetch(input, init)
    exchange.status = response.status
    exchange.answered = Object.fromEntries(response.headers)
    void response.clone().text().then(text => { exchange.text = text }, error => { exchange.failed = String(error) })
    return response
  } catch (error) {
    exchange.failed = String(error)
    throw error
  }
}) as typeof fetch

function printExchange(title: string, exchange: Exchange): void {
  console.log(`\n── ${title}`)
  console.log(`sent: ${exchange.method} ${exchange.url}`)
  console.log(show({ ...exchange.headers, authorization: 'Bearer ' + (exchange.headers.authorization ?? '').replace(/^Bearer\s+/i, '') }))
  console.log(show(exchange.body === '' ? '(no body)' : JSON.parse(exchange.body)))
  console.log(`came back: ${exchange.failed !== undefined && exchange.status === undefined ? exchange.failed : `HTTP ${exchange.status}`}`)
  if (exchange.answered) console.log(show(Object.fromEntries(Object.entries(exchange.answered).filter(([name]) => /^(content-type|x-amzn-|x-request-id|retry-after)/i.test(name)))))
  console.log(show(exchange.text ?? exchange.failed ?? '(the body was not read)'))
}

function streamFacts(text: string): { reasoningFields: string[]; finish: string[]; usage: unknown; done: boolean; toolCallIds: string[] } {
  const reasoningFields = new Set<string>()
  const finish: string[] = []
  const toolCallIds: string[] = []
  let usage: unknown
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue
    let row: { choices?: Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }>; usage?: unknown }
    try { row = JSON.parse(line.slice(6)) } catch { continue }
    if (row.usage) usage = row.usage
    for (const choice of row.choices ?? []) {
      for (const name of Object.keys(choice.delta ?? {})) if (/reason|think/i.test(name)) reasoningFields.add(name)
      for (const call of (choice.delta?.tool_calls as Array<{ id?: string }> | undefined) ?? []) if (call.id) toolCallIds.push(call.id)
      if (choice.finish_reason) finish.push(choice.finish_reason)
    }
  }
  return { reasoningFields: [...reasoningFields], finish, usage, done: text.includes('data: [DONE]'), toolCallIds }
}

let code = 1
try {
  const { enableConfigs } = await import('../../src/platform/settings/config.ts'); enableConfigs()
  const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts'); setIsInteractive(false)
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
  const SYSTEM = 'You are a wire check. Use the tool when asked, then answer in one word.'
  const ASK = 'Call the LiveEcho tool with the text hello. After its result arrives, answer with the single word done.'
  const tool = { name: 'LiveEcho', description: async () => 'Echoes the text it is given.', prompt: async () => 'Echoes the text it is given.', inputSchema: z.object({ text: z.string() }), userFacingName: () => 'LiveEcho', isEnabled: () => true, isConcurrencySafe: () => true, isReadOnly: () => true, isMcp: false, needsPermissions: () => false } as never
  const turn = async (messages: Message[]): Promise<AssistantMessage[]> => {
    const settled: AssistantMessage[] = []
    const stream = routedCallModel({ messages, tools: [tool], systemPrompt: asSystemPrompt([SYSTEM]), thinkingConfig: { type: 'enabled', budgetTokens: 2048 }, signal: new AbortController().signal,
      options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => ({}), agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: 'low', maxOutputTokensOverride: 8192 } } as never)
    for await (const event of stream as AsyncIterable<{ type: string }>) if (event.type === 'assistant') settled.push(event as AssistantMessage)
    await new Promise(resolve => setTimeout(resolve, 250))
    return settled
  }
  const blocksOf = (rows: AssistantMessage[]) => rows.flatMap(row => row.message.content) as Array<{ type: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }>
  const report = (rows: AssistantMessage[]): void => {
    for (const block of blocksOf(rows)) console.log(`  ${block.type}: ${show(block.type === 'tool_use' ? { id: block.id, name: block.name, input: block.input } : block.type === 'thinking' ? block.thinking ?? '' : block.text ?? '')}`)
    console.log(`  stop_reason: ${rows.at(-1)?.message.stop_reason ?? '(none)'} · usage as Mercury counts it: ${JSON.stringify(rows.at(-1)?.message.usage ?? null)}`)
  }

  console.log(`Amazon Ergo live check on ${model} — two billed requests through Mercury's own road, each reserving 8,192 output tokens`)
  const ask = createUserMessage({ content: ASK }) as Message
  const first = await turn([ask])
  const firstCount = exchanges.length
  exchanges.forEach((exchange, index) => printExchange(`turn 1, request ${index + 1} of ${firstCount}`, exchange))
  console.log('\nturn 1 as Mercury settled it')
  report(first)
  const call = blocksOf(first).find(block => block.type === 'tool_use')
  const firstFacts = streamFacts(exchanges[firstCount - 1]?.text ?? '')
  const calledTool = call !== undefined && call.name === 'LiveEcho' && !first.some(row => row.isApiErrorMessage)
  let answered = false
  let second: AssistantMessage[] = []
  if (calledTool) {
    second = await turn([ask, ...first, createUserMessage({ content: [{ type: 'tool_result', tool_use_id: call.id!, content: 'hello' }] }) as Message])
    exchanges.slice(firstCount).forEach((exchange, index) => printExchange(`turn 2, request ${index + 1} of ${exchanges.length - firstCount}`, exchange))
    console.log('\nturn 2 as Mercury settled it')
    report(second)
    answered = !second.some(row => row.isApiErrorMessage) && blocksOf(second).some(block => block.type === 'text' && (block.text ?? '').trim() !== '')
  }
  const lastFacts = streamFacts(exchanges.at(-1)?.text ?? '')
  const sentBody = JSON.parse(exchanges[0]?.body || '{}') as Record<string, unknown>
  console.log('\n── what the two requests settle')
  console.log(`  the tool call came back as a tool call: ${calledTool ? `yes, id ${firstFacts.toolCallIds[0] ?? call?.id}` : 'NO'}`)
  console.log(`  the tool result was accepted with no reasoning replayed, and an answer followed: ${calledTool ? (answered ? 'yes' : 'NO') : 'not reached'}`)
  console.log(`  request fields sent: ${Object.keys(sentBody).sort().join(', ')}`)
  const resentWithout = exchanges.slice(0, firstCount).some(exchange => !exchange.body.includes('"stream_options"'))
  console.log(`  stream_options: ${resentWithout ? 'refused, and the request went again without it' : 'accepted'}${firstCount > 1 ? ` (turn 1 took ${firstCount} requests: read them above)` : ''}`)
  console.log(`  reasoning arrived in the delta field: ${firstFacts.reasoningFields.join(', ') || '(none seen in turn 1)'}`)
  console.log(`  finish_reason: turn 1 ${firstFacts.finish.join(',') || '(none)'} · turn 2 ${calledTool ? lastFacts.finish.join(',') || '(none)' : 'not reached'} · [DONE] sent: ${firstFacts.done ? 'yes' : 'no'}`)
  console.log(`  usage as Amazon sent it: turn 1 ${JSON.stringify(firstFacts.usage ?? null)} · turn 2 ${calledTool ? JSON.stringify(lastFacts.usage ?? null) : 'not reached'}`)
  code = calledTool && answered ? 0 : 1

  if (probes && exchanges[0] !== undefined) {
    console.log('\n── three probes, printed for reading; they do not change the exit code')
    const base = exchanges[0].url.replace(/\/chat\/completions$/, '')
    const wireModel = String(sentBody.model)
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${key}` }
    const probe = async (title: string, path: string, body: Record<string, unknown>): Promise<Record<string, any> | undefined> => {
      const at = exchanges.length
      await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }).then(response => response.text(), () => undefined)
      await new Promise(resolve => setTimeout(resolve, 250))
      const exchange = exchanges[at]
      if (exchange === undefined) return undefined
      printExchange(title, exchange)
      try { return JSON.parse(exchange.text ?? '') as Record<string, any> } catch { return undefined }
    }
    const chatTool = { type: 'function', function: { name: 'LiveEcho', description: 'Echoes the text it is given.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } }
    const chatBase = { model: wireModel, reasoning_effort: 'low', max_completion_tokens: 8192, tools: [chatTool] }
    const named = await probe('probe 1: Chat Completions with a named tool_choice', '/chat/completions', { ...chatBase, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: ASK }], tool_choice: { type: 'function', function: { name: 'LiveEcho' } } })
    console.log(`  a named tool_choice: ${named?.choices?.[0]?.message?.tool_calls?.[0]?.function?.name === 'LiveEcho' ? 'accepted, and the named tool was called' : 'not carried: read the answer above'}`)
    const reasoning = blocksOf(first).filter(block => block.type === 'thinking').map(block => block.thinking ?? '').join('')
    if (calledTool && reasoning !== '') {
      const replayed = await probe('probe 2: the tool result sent with the reasoning replayed as reasoning_content', '/chat/completions', { ...chatBase, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: ASK }, { role: 'assistant', content: null, reasoning_content: reasoning, tool_calls: [{ id: call.id, type: 'function', function: { name: 'LiveEcho', arguments: JSON.stringify(call.input) } }] }, { role: 'tool', tool_call_id: call.id, content: 'hello' }] })
      console.log(`  replayed reasoning: ${replayed?.choices?.[0]?.message !== undefined ? 'accepted' : 'refused or unread: read the answer above'}`)
    } else console.log('\n── probe 2 skipped: turn 1 gave no tool call with reasoning text to replay')
    const responses = await probe('probe 3: the Responses API with the same ask and tool', '/responses', { model: wireModel, instructions: SYSTEM, input: [{ role: 'user', content: ASK }], tools: [{ type: 'function', name: 'LiveEcho', description: 'Echoes the text it is given.', parameters: chatTool.function.parameters }], reasoning: { effort: 'low' }, max_output_tokens: 8192, store: false })
    const items = Array.isArray(responses?.output) ? (responses.output as Array<Record<string, unknown>>) : []
    console.log(`  Responses output items: ${items.map(item => String(item.type)).join(', ') || '(none read)'} · a reasoning item carries encrypted_content: ${items.some(item => item.type === 'reasoning' && typeof item.encrypted_content === 'string') ? 'yes' : 'no'}`)
  }
  console.log(`\n${code === 0 ? 'LIVE CHECK PASSED' : 'LIVE CHECK FAILED'}: the product road ${code === 0 ? 'called the tool, sent its result and got an answer' : 'did not complete the tool round trip; the requests and answers are above'}.`)
} finally {
  globalThis.fetch = realFetch
  removeScratch(home)
}
process.exit(code)

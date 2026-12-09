#!/usr/bin/env bun
import { withLiveRunner } from '../lib/builtProduct.ts'

const WHERE = 'the cache_control breakpoints per model family are placed by openrouterChatCache and openrouterResponsesCache in src/models/roads/openrouter/openrouterCache.ts; the Responses body is built in src/models/roads/openrouter/openrouterResponsesTransport.ts'
const MODELS = ['anthropic/claude-fable-5-1', 'qwen/qwen3-coder-plus', 'deepseek/deepseek-v3.2', 'qwen/qwen3.5-plus-02-15', 'google/gemini-4-argon-high', 'openai/gpt-6-astra']
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Part = { type?: string; text?: string; cache_control?: unknown }
type Body = { model: string; messages?: Array<{ role: string; content: string | Part[] }>; tools?: Array<{ type?: string; name?: string; cache_control?: unknown }>; input?: unknown; instructions?: unknown; cache_control?: unknown }
const seen: Array<{ path: string; body: Body }> = []
const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (request.method !== 'POST') return Response.json({ data: MODELS.map(id => ({ id, name: id, context_length: 200_000, supported_parameters: ['tools', 'tool_choice', 'reasoning'], architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002' }, top_provider: { max_completion_tokens: 32_000 } })) })
    const body = (await request.json()) as Body
    seen.push({ path, body })
    if (path.endsWith('/responses')) return sse([{ type: 'response.created', response: { id: 'fixture', model: body.model } }, { type: 'response.output_text.delta', delta: 'done' }, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 1 } } }])
    return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 1 } }])
  },
})

const askOf = (model: string, road: 'chat' | 'responses'): string => `Say done on the ${road} road for ${model}.`
const session = (road: 'chat' | 'responses') =>
  withLiveRunner(
    async runner => {
      const outcomes: Array<{ status?: string }> = []
      for (const [index, model] of MODELS.entries()) {
        if (index > 0) await runner.request('session/set_model', { model: `openrouter/${model}` })
        await runner.prompt(askOf(model, road))
        outcomes.push((await runner.waitFor(`turn ${index + 1} on the ${road} road ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as { status?: string })
      }
      return outcomes
    },
    { argv: ['--model', `openrouter/${MODELS[0]}`], env: { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `http://127.0.0.1:${server.port}/api/v1`, ...(road === 'chat' ? { MERCURY_TOOL_SEARCH: 'off' } : {}) } },
  )
const marked = (parts: string | Part[]): boolean => Array.isArray(parts) && parts.some(part => part.cache_control !== undefined)
const textOf = (parts: string | Part[]): string => (typeof parts === 'string' ? parts : parts.map(part => part.text ?? '').join(''))

try {
  const [chatTurns, responsesTurns] = await Promise.all([session('chat'), session('responses')])
  for (const [index, model] of MODELS.entries()) {
    check(`the chat turn on ${model} completes`, chatTurns[index]?.status === 'completed', JSON.stringify(chatTurns[index]))
    check(`the Responses turn on ${model} completes`, responsesTurns[index]?.status === 'completed', JSON.stringify(responsesTurns[index]))
  }
  for (const model of MODELS) {
    const chat = seen.find(entry => entry.path.endsWith('/chat/completions') && entry.body.model === model)?.body
    const messages = chat?.messages ?? []
    const system = messages[0]
    const last = messages.at(-1)
    const middle = messages.slice(1, -1)
    const markedTools = (chat?.tools ?? []).filter(tool => tool.cache_control !== undefined).length
    const family = model.startsWith('anthropic/') ? 'anthropic' : model === 'qwen/qwen3-coder-plus' || model === 'deepseek/deepseek-v3.2' ? 'two' : 'none'
    const detail = JSON.stringify({ system: system && marked(system.content), last: last && marked(last.content), middle: middle.filter(message => marked(message.content)).length, markedTools })
    if (family === 'none') check(`${model} on the chat road carries no cache_control at all`, chat !== undefined && !JSON.stringify(chat).includes('cache_control'), detail)
    else check(`${model} on the chat road marks the system prompt and the last message${family === 'anthropic' ? ' and the tool list' : ', and no tool'}, and nothing between`, chat !== undefined && marked(system!.content) && marked(last!.content) && middle.every(message => !marked(message.content)) && (family === 'anthropic' ? markedTools === 1 : markedTools === 0), detail)
    check(`${model} on the chat road keeps the conversation text as asked`, messages.some(message => message.role === 'user' && textOf(message.content).includes(askOf(model, 'chat'))), JSON.stringify(messages.map(message => textOf(message.content).slice(0, 80))))
    const responses = seen.find(entry => entry.path.endsWith('/responses') && entry.body.model === model)?.body
    check(`${model} on the Responses road carries ${model.startsWith('anthropic/') ? 'only the top-level automatic control' : 'no cache control'}`, responses !== undefined && (model.startsWith('anthropic/') ? JSON.stringify(responses.cache_control) === '{"type":"ephemeral"}' : responses.cache_control === undefined), JSON.stringify(responses?.cache_control))
    check(`${model} on the Responses road puts no cache_control inside the input`, responses !== undefined && !JSON.stringify(responses.input).includes('cache_control'))
    check(`${model} on the Responses road keeps its instructions and the tool search`, typeof responses?.instructions === 'string' && (responses?.tools ?? []).some(tool => tool.type === 'openrouter:tool_search'), JSON.stringify(responses?.tools?.map(tool => tool.type ?? tool.name)).slice(0, 300))
  }
} finally {
  server.stop(true)
}
console.log(`openrouter cache policy: ${failures} failed`)
process.exit(failures ? 1 : 0)

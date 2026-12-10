#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { ROAD_STREAM_FAULT_POLICY, type CallModelRoute } from '../lib/streamFaultRoads.ts'

const REPO = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', '..'))
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const DIST = resolve(argAfter('--dist') ?? join(REPO, 'dist', 'mercury.mjs'))
const KEEP = process.argv.includes('--keep')
const ONLY_ROAD = argAfter('--road')
const VENDORED_NODE = join(dirname(DIST), 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : 'node'

if (!existsSync(DIST)) {
  console.log(`no bundle at ${DIST}; run bun run build.ts first`)
  process.exit(1)
}

const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `stream-fault-matrix-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

type WireRoad =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'gemini-interactions'
  | 'deepseek'
  | 'melious'
  | 'zai'
  | 'local'

interface WireRoadSpec {
  readonly id: WireRoad
  readonly route: CallModelRoute
  readonly model: string
  readonly env: (base: string) => Record<string, string>
  readonly supportsMalformed?: boolean
}

const WIRE_ROADS: readonly WireRoadSpec[] = [
  { id: 'anthropic', route: 'anthropic', model: 'claude-sonnet-5', env: base => ({ ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: base }) },
  { id: 'openai', route: 'openai', model: 'gpt-6.2-sol', env: base => ({ OPENAI_API_KEY: 'proof-key', MERCURY_OPENAI_API_BASE: base }) },
  { id: 'gemini', route: 'gemini', model: 'gemini-2.5-flash', env: base => ({ GEMINI_API_KEY: 'proof-key', MERCURY_GEMINI_API_BASE: base }), supportsMalformed: true },
  { id: 'gemini-interactions', route: 'gemini', model: 'gemini-4-neon', env: base => ({ GEMINI_API_KEY: 'proof-key', MERCURY_GEMINI_API_BASE: `${base}/v1beta` }) },
  { id: 'deepseek', route: 'deepseek', model: 'deepseek-chat', env: base => ({ DEEPSEEK_API_KEY: 'proof-key', MERCURY_DEEPSEEK_API_BASE: base }) },
  { id: 'melious', route: 'melious', model: 'melious/fixture-chat', env: base => ({ MELIOUS_API_KEY: 'proof-key', MERCURY_MELIOUS_API_BASE: base }) },
  { id: 'zai', route: 'zai', model: 'glm-4.5', env: base => ({ ZAI_API_KEY: 'proof-key', MERCURY_ZAI_API_BASE: base }) },
  { id: 'local', route: 'local', model: 'local/qwen2.5:7b', env: base => ({ MERCURY_LOCAL_BASE_URL: base, MERCURY_LOCAL_PROBE_TARGETS: 'ollama' }) },
]

const ROUTE_DRIVER_FAMILY: Readonly<Record<CallModelRoute, WireRoad>> = {
  anthropic: 'anthropic',
  openai: 'openai',
  zai: 'zai',
  moonshot: 'deepseek',
  deepseek: 'deepseek',
  xai: 'deepseek',
  meta: 'deepseek',
  'openai-compat': 'deepseek',
  openrouter: 'deepseek',
  gemini: 'gemini',
  huggingface: 'deepseek',
  local: 'local',
  mistral: 'deepseek',
  nous: 'deepseek',
  zen: 'deepseek',
  minimax: 'deepseek',
  together: 'deepseek',
  cohere: 'deepseek',
  groq: 'deepseek',
  melious: 'melious',
  orcarouter: 'deepseek',
  cerebras: 'deepseek',
  fireworks: 'deepseek',
  qwen: 'deepseek',
  devin: 'melious',
  bedrock: 'deepseek',
}

const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
const anthropicEvent = (type: string, body: unknown): string => `event: ${type}\n${sse(body)}`

type StepAction =
  | { kind: 'answer'; text: string }
  | { kind: 'answer-with-usage'; text: string; promptTokens: number; completionTokens: number }
  | { kind: 'tool-read'; filePath: string }
  | { kind: 'settled-tool-cut'; filePath: string }
  | { kind: 'eof-empty' }
  | { kind: 'eof-reasoning'; reasoning: string }
  | { kind: 'eof-text'; text: string }
  | { kind: 'eof-tool'; filePath: string }
  | { kind: 'malformed-empty' }
  | { kind: 'cut-reasoning'; reasoning: string }
  | { kind: 'cut-reasoning-billed'; reasoning: string; promptTokens: number; completionTokens: number }
  | { kind: 'cut-text'; text: string; delayMs?: number }
  | { kind: 'http-400'; message: string }
  | { kind: 'http-529' }
  | { kind: 'tcp-rst' }
  | { kind: 'nonstream-rst' }

function sendCompleteAnswer(road: WireRoad, res: ServerResponse, text: string, stream: boolean, seq: number): void {
  if (road === 'anthropic') {
    if (!stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: `msg_ns_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 8, output_tokens: 4 } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(anthropicEvent('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
    res.write(anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    res.write(anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }))
    res.write(anthropicEvent('content_block_stop', { type: 'content_block_stop', index: 0 }))
    res.write(anthropicEvent('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 8, output_tokens: 4 } }))
    res.end(anthropicEvent('message_stop', { type: 'message_stop' }))
    return
  }
  if (road === 'openai') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ type: 'response.created', response: { id: `resp_${seq}` } }))
    res.write(sse({ type: 'response.output_item.added', item: { id: `msg_${seq}`, type: 'message', role: 'assistant', content: [] } }))
    res.write(sse({ type: 'response.output_text.delta', delta: text }))
    res.write(sse({ type: 'response.output_item.done', item: { id: `msg_${seq}`, type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } }))
    res.end(sse({ type: 'response.completed', response: { id: `resp_${seq}`, status: 'completed', usage: { input_tokens: 8, output_tokens: 4 } } }))
    return
  }
  if (road === 'gemini') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 } }))
    return
  }
  if (road === 'gemini-interactions') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ event_type: 'step.start', index: 0, step: { type: 'model_output', content: [] } }))
    res.write(sse({ event_type: 'step.delta', index: 0, delta: { type: 'text', text } }))
    res.write(sse({ event_type: 'step.stop', index: 0 }))
    res.end(sse({ event_type: 'interaction.completed', interaction: { status: 'completed', usage: { total_input_tokens: 8, total_output_tokens: 4 } } }))
    return
  }
  if (road === 'local') {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.write(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: text }, done: false }) + '\n')
    res.end(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 8, eval_count: 4 }) + '\n')
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }))
  res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 } }))
  res.end('data: [DONE]\n\n')
}

function sendToolRead(road: WireRoad, res: ServerResponse, filePath: string, seq: number): void {
  const args = JSON.stringify({ file_path: filePath })
  const callId = `call_read_${seq}`
  if (road === 'anthropic') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(anthropicEvent('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
    res.write(anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: callId, name: 'Read', input: {} } }))
    res.write(anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } }))
    res.write(anthropicEvent('content_block_stop', { type: 'content_block_stop', index: 0 }))
    res.write(anthropicEvent('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { input_tokens: 8, output_tokens: 8 } }))
    res.end(anthropicEvent('message_stop', { type: 'message_stop' }))
    return
  }
  if (road === 'openai') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ type: 'response.created', response: { id: `resp_${seq}` } }))
    res.write(sse({ type: 'response.output_item.added', item: { id: `fc_${seq}`, type: 'function_call', call_id: callId, name: 'Read', arguments: '' } }))
    res.write(sse({ type: 'response.function_call_arguments.delta', item_id: `fc_${seq}`, delta: args }))
    res.write(sse({ type: 'response.output_item.done', item: { id: `fc_${seq}`, type: 'function_call', call_id: callId, name: 'Read', arguments: args } }))
    res.end(sse({ type: 'response.completed', response: { id: `resp_${seq}`, status: 'completed', usage: { input_tokens: 8, output_tokens: 8 } } }))
    return
  }
  if (road === 'gemini') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: { id: callId, name: 'Read', args: { file_path: filePath } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 8 } }))
    return
  }
  if (road === 'gemini-interactions') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ event_type: 'step.start', index: 0, step: { type: 'function_call', id: callId, name: 'Read', arguments: {} } }))
    res.write(sse({ event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: args } }))
    res.write(sse({ event_type: 'step.stop', index: 0 }))
    res.end(sse({ event_type: 'interaction.completed', interaction: { status: 'requires_action', usage: { total_input_tokens: 8, total_output_tokens: 8 } } }))
    return
  }
  if (road === 'local') {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.write(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: '', tool_calls: [{ id: callId, function: { name: 'Read', arguments: { file_path: filePath } } }] }, done: false }) + '\n')
    res.end(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 8, eval_count: 8 }) + '\n')
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: 'Read', arguments: args } }] }, finish_reason: null }] }))
  res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 } }))
  res.end('data: [DONE]\n\n')
}

function sendStep(road: WireRoad, res: ServerResponse, step: StepAction, stream: boolean, seq: number): void {
  if (step.kind === 'answer') { sendCompleteAnswer(road, res, step.text, stream, seq); return }
  if (step.kind === 'answer-with-usage') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: step.text }, finish_reason: null }] }))
    res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: step.promptTokens, completion_tokens: step.completionTokens, total_tokens: step.promptTokens + step.completionTokens } }))
    res.end('data: [DONE]\n\n')
    return
  }
  if (step.kind === 'tool-read') { sendToolRead(road, res, step.filePath, seq); return }
  const destroyLater = () => setTimeout(() => res.destroy(), 25)
  if (step.kind === 'settled-tool-cut') {
    const args = JSON.stringify({ file_path: step.filePath })
    const callId = `call_settled_${seq}`
    res.writeHead(200, { 'content-type': road === 'local' ? 'application/x-ndjson' : 'text/event-stream' })
    if (road === 'anthropic') {
      res.write(anthropicEvent('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
      res.write(anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: callId, name: 'Read', input: {} } }))
      res.write(anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } }))
      res.write(anthropicEvent('content_block_stop', { type: 'content_block_stop', index: 0 }))
    } else if (road === 'openai') {
      res.write(sse({ type: 'response.created', response: { id: `resp_${seq}` } }))
      res.write(sse({ type: 'response.output_item.added', item: { id: `fc_${seq}`, type: 'function_call', call_id: callId, name: 'Read', arguments: '' } }))
      res.write(sse({ type: 'response.function_call_arguments.delta', item_id: `fc_${seq}`, delta: args }))
      res.write(sse({ type: 'response.output_item.done', item: { id: `fc_${seq}`, type: 'function_call', call_id: callId, name: 'Read', arguments: args } }))
    } else if (road === 'gemini') {
      res.write(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: { id: callId, name: 'Read', args: { file_path: step.filePath } } }] } }] }))
    } else if (road === 'gemini-interactions') {
      res.write(sse({ event_type: 'step.start', index: 0, step: { type: 'function_call', id: callId, name: 'Read', arguments: {} } }))
      res.write(sse({ event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: args } }))
      res.write(sse({ event_type: 'step.stop', index: 0 }))
    } else if (road === 'local') {
      res.write(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: '', tool_calls: [{ id: callId, function: { name: 'Read', arguments: { file_path: step.filePath } } }] }, done: false }) + '\n')
    }
    destroyLater()
    return
  }
  if (step.kind === 'http-400') {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { type: 'invalid_request_error', code: 'invalid_request', message: step.message } }))
    return
  }
  if (step.kind === 'http-529') {
    res.writeHead(529, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }))
    return
  }
  if (step.kind === 'eof-empty') {
    res.writeHead(200, { 'content-type': road === 'local' ? 'application/x-ndjson' : 'text/event-stream' })
    res.end()
    return
  }
  if (step.kind === 'malformed-empty') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ thought: true, thoughtSignature: 'sig_malformed', text: '' }] }, finishReason: 'MALFORMED_RESPONSE' }] }))
    return
  }
  if (step.kind === 'eof-text' || step.kind === 'cut-text') {
    const cut = step.kind === 'cut-text'
    res.writeHead(200, { 'content-type': road === 'local' ? 'application/x-ndjson' : 'text/event-stream' })
    if (road === 'anthropic') {
      res.write(anthropicEvent('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
      res.write(anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
      res.write(anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: step.text } }))
    } else if (road === 'openai') {
      res.write(sse({ type: 'response.created', response: { id: `resp_${seq}` } }))
      res.write(sse({ type: 'response.output_text.delta', delta: step.text }))
    } else if (road === 'gemini') {
      res.write(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: step.text }] } }] }))
    } else if (road === 'gemini-interactions') {
      res.write(sse({ event_type: 'step.start', index: 0, step: { type: 'model_output', content: [] } }))
      res.write(sse({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: step.text } }))
    } else if (road === 'local') {
      res.write(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: step.text }, done: false }) + '\n')
    } else {
      res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: step.text }, finish_reason: null }] }))
    }
    if (cut) setTimeout(() => res.destroy(), step.delayMs ?? 25)
    else res.end()
    return
  }
  if (step.kind === 'cut-reasoning' || step.kind === 'eof-reasoning' || step.kind === 'cut-reasoning-billed') {
    const cut = step.kind !== 'eof-reasoning'
    res.writeHead(200, { 'content-type': road === 'local' ? 'application/x-ndjson' : 'text/event-stream' })
    if (road === 'anthropic') {
      res.write(anthropicEvent('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
      res.write(anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }))
      res.write(anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: step.reasoning } }))
    } else if (road === 'openai') {
      res.write(sse({ type: 'response.created', response: { id: `resp_${seq}` } }))
      res.write(sse({ type: 'response.reasoning_summary_text.delta', delta: step.reasoning }))
    } else if (road === 'gemini') {
      res.write(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ thought: true, text: step.reasoning }] } }] }))
    } else if (road === 'gemini-interactions') {
      res.write(sse({ event_type: 'step.start', index: 0, step: { type: 'thought' } }))
      res.write(sse({ event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: step.reasoning } } }))
    } else if (road === 'local') {
      res.write(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: '', thinking: step.reasoning }, done: false }) + '\n')
    } else {
      res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: step.reasoning }, finish_reason: null }] }))
      if (step.kind === 'cut-reasoning-billed') {
        res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [], usage: { prompt_tokens: step.promptTokens, completion_tokens: step.completionTokens, total_tokens: step.promptTokens + step.completionTokens } }))
      }
    }
    if (cut) destroyLater()
    else res.end()
    return
  }
  if (step.kind === 'eof-tool') {
    res.writeHead(200, { 'content-type': road === 'local' ? 'application/x-ndjson' : 'text/event-stream' })
    const partialArgs = `{"file_path":"${step.filePath.slice(0, 6)}`
    if (road === 'anthropic') {
      res.write(anthropicEvent('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
      res.write(anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `call_cut_${seq}`, name: 'Read', input: {} } }))
      res.write(anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: partialArgs } }))
    } else if (road === 'openai') {
      res.write(sse({ type: 'response.created', response: { id: `resp_${seq}` } }))
      res.write(sse({ type: 'response.output_item.added', item: { id: `fc_cut_${seq}`, type: 'function_call', call_id: `call_cut_${seq}`, name: 'Read', arguments: '' } }))
      res.write(sse({ type: 'response.function_call_arguments.delta', item_id: `fc_cut_${seq}`, delta: partialArgs }))
    } else if (road === 'gemini') {
      res.write(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: { name: 'Read', args: { file_path: step.filePath } } }] } }] }))
    } else if (road === 'gemini-interactions') {
      res.write(sse({ event_type: 'step.start', index: 0, step: { type: 'function_call', id: `call_cut_${seq}`, name: 'Read', arguments: {} } }))
      res.write(sse({ event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: partialArgs } }))
    } else if (road === 'local') {
      res.write(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: '', tool_calls: [{ id: `call_cut_${seq}`, function: { name: 'Read', arguments: { file_path: step.filePath } } }] }, done: false }) + '\n')
    } else {
      res.write(sse({ id: `chat_${seq}`, object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_cut_${seq}`, type: 'function', function: { name: 'Read', arguments: partialArgs } }] }, finish_reason: null }] }))
    }
    res.end()
  }
}

interface FixtureHandle {
  base: string
  seen: Array<{ step: string; stream: boolean; path: string; body: string }>
  close: () => Promise<void>
}

async function startFixture(road: WireRoad, steps: readonly StepAction[]): Promise<FixtureHandle> {
  const queue = [...steps]
  const seen: FixtureHandle['seen'] = []
  let seq = 0
  const httpServer = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET' && path.endsWith('/api/version')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ version: '0.5.0' }))
        return
      }
      if (req.method === 'GET' && (path.includes('/models') || path.endsWith('/api/tags'))) {
        res.writeHead(200, { 'content-type': 'application/json' })
        if (path.endsWith('/api/tags')) {
          res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b', model: 'qwen2.5:7b', size: 4_000_000_000, details: { parameter_size: '7B' } }] }))
        } else if (road === 'melious') {
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'fixture-chat', object: 'model', _meta: { type: 'chat', context_length: 128000, max_output_tokens: 8192, capabilities: { function_calling: true } } }] }))
        } else {
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-6.2-sol', slug: 'gpt-6.2-sol', supported_in_api: true }], models: [{ id: 'gpt-6.2-sol', slug: 'gpt-6.2-sol', supported_in_api: true }] }))
        }
        return
      }
      if (req.method === 'POST' && path.endsWith('/api/show')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ capabilities: ['completion', 'tools'], model_info: { 'general.context_length': 32768 } }))
        return
      }
      if (req.method === 'GET' && path.endsWith('/api/ps')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b', context_length: 32768 }] }))
        return
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: Record<string, unknown> = {}
      try { body = JSON.parse(raw) as Record<string, unknown> } catch {}
      if (raw.includes(HANDOFF_ASK_MARK)) {
        sendCompleteAnswer(road, res, 'handoff', body.stream !== false, ++seq)
        return
      }
      const next = queue.shift() ?? { kind: 'answer', text: 'fallback-done' }
      const stream = road === 'anthropic' ? body.stream === true : body.stream !== false
      seen.push({ step: next.kind, stream, path, body: raw })
      if (next.kind === 'tcp-rst' || next.kind === 'nonstream-rst') {
        res.socket?.resetAndDestroy()
        return
      }
      sendStep(road, res, next, stream, ++seq)
    })
  })
  await new Promise<void>(r => httpServer.listen(0, '127.0.0.1', r))
  const httpPort = (httpServer.address() as { port: number }).port

  const hasTcpRst = steps.some(s => s.kind === 'tcp-rst')
  if (!hasTcpRst) {
    return {
      base: `http://127.0.0.1:${httpPort}`,
      seen,
      close: () => new Promise<void>(r => httpServer.close(() => r())),
    }
  }
  const net = await import('node:net')
  const front = createNetServer(client => {
    let decided = false
    let upstream: ReturnType<typeof net.connect> | undefined
    client.on('error', () => {})
    client.on('data', chunk => {
      if (!decided) {
        decided = true
        const head = chunk.toString('utf8', 0, Math.min(chunk.length, 256))
        const isPost = head.startsWith('POST ') && !head.includes('/api/show')
        if (isPost && queue[0]?.kind === 'tcp-rst') {
          queue.shift()
          seen.push({ step: 'tcp-rst', stream: true, path: head.split(' ')[1] ?? '', body: '' })
          client.resetAndDestroy()
          return
        }
        upstream = net.connect(httpPort, '127.0.0.1')
        upstream.on('error', () => { client.destroy() })
        upstream.pipe(client)
        upstream.write(chunk)
        return
      }
      upstream?.write(chunk)
    })
    client.on('close', () => upstream?.destroy())
  })
  await new Promise<void>(r => front.listen(0, '127.0.0.1', r))
  const frontPort = (front.address() as { port: number }).port
  return {
    base: `http://127.0.0.1:${frontPort}`,
    seen,
    close: async () => {
      await new Promise<void>(r => front.close(() => r()))
      await new Promise<void>(r => httpServer.close(() => r()))
    },
  }
}

interface RunResult {
  exit: number | null
  rows: Array<Record<string, unknown>>
  transcript: Array<Record<string, unknown>>
  seen: FixtureHandle['seen']
  stderr: string
}

async function runScenario(
  spec: WireRoadSpec,
  name: string,
  steps: readonly StepAction[],
  extra?: {
    prompt?: string
    seedFile?: { name: string; body: string }
    extraEnv?: Record<string, string>
    extraArgs?: string[]
    beforeRun?: (paths: { cwd: string; config: string }) => void
  },
): Promise<RunResult> {
  const fixture = await startFixture(spec.id, steps)
  const dir = join(SCRATCH, `${spec.id}-${name.replace(/[^a-z0-9-]/gi, '_')}`)
  rmSync(dir, { recursive: true, force: true })
  const cwd = join(dir, 'work')
  const config = join(dir, 'config')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(config, { recursive: true })
  mkdirSync(join(dir, 'os-home'), { recursive: true })
  if (extra?.seedFile) writeFileSync(join(cwd, extra.seedFile.name), extra.seedFile.body)
  seedFirstRun(config, [cwd])
  writeFileSync(join(config, 'settings.json'), '{}')
  extra?.beforeRun?.({ cwd, config })
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(dir, 'os-home'),
    TMPDIR: '/private/tmp/mw',
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    MERCURY_CONFIG_DIR: config,
    MERCURY_DAEMON_DIR: join(dir, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(dir, 'health'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_AUTO_COMPACT: '0',
    MERCURY_BUSY_RETRY_SCALE: '0.01',
    MERCURY_RECONNECT_SCALE: '0.005',
    MERCURY_RECOVERY_BUDGET_MINUTES: '0.08',
    BROWSER: '/usr/bin/true',
    ...spec.env(fixture.base),
    ...(extra?.extraEnv ?? {}),
  }
  const prompt = extra?.prompt ?? 'say ok'
  const res = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', spec.model, '--mode', 'sovereign', '--format', 'rows', ...(extra?.extraArgs ?? []), prompt], {
      cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', c => { stdout += String(c) })
    child.stderr.on('data', c => { stderr += String(c) })
    const timer = setTimeout(() => { child.kill('SIGTERM') }, 35_000)
    child.once('exit', exit => { clearTimeout(timer); done({ exit, stdout, stderr }) })
  })
  await fixture.close()
  const rows = res.stdout.split('\n').filter(l => l.startsWith('{')).flatMap(l => {
    try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] }
  })
  const transcript: Array<Record<string, unknown>> = []
  const projects = join(config, 'projects')
  if (existsSync(projects)) {
    for (const slug of readdirSync(projects)) {
      for (const file of readdirSync(join(projects, slug))) {
        if (!file.endsWith('.jsonl')) continue
        for (const line of readFileSync(join(projects, slug, file), 'utf8').split('\n')) {
          if (line.trim()) try { transcript.push(JSON.parse(line) as Record<string, unknown>) } catch {}
        }
      }
    }
  }
  return { exit: res.exit, rows, transcript, seen: fixture.seen, stderr: res.stderr }
}

const settledRecordsOf = (transcript: readonly Record<string, unknown>[]): Record<string, unknown>[] => {
  const byId = new Map<string, Record<string, unknown>>()
  let seq = 0
  for (const r of transcript) {
    const id = typeof r.recordId === 'string' && r.recordId !== '' ? r.recordId : `anon_${seq++}`
    byId.set(id, r)
  }
  return [...byId.values()]
}

const textOutputsOf = (transcript: readonly Record<string, unknown>[]): string[] =>
  settledRecordsOf(transcript)
    .filter(r => (r.payload as { kind?: string } | undefined)?.kind === 'output')
    .flatMap(r => {
      const p = r.payload as { model?: string; content?: Array<{ kind?: string; text?: string }> }
      const ann = r.annotations as { retracted?: boolean } | undefined
      if (p.model === '<synthetic>' || ann?.retracted === true) return []
      return (p.content ?? []).filter(b => b.kind === 'text' && typeof b.text === 'string').map(b => b.text!)
    })

const rawNonSyntheticTextOutputsOf = (transcript: readonly Record<string, unknown>[]): string[] =>
  settledRecordsOf(transcript)
    .filter(r => (r.payload as { kind?: string } | undefined)?.kind === 'output')
    .flatMap(r => {
      const p = r.payload as { model?: string; content?: Array<{ kind?: string; text?: string }> }
      if (p.model === '<synthetic>') return []
      return (p.content ?? []).filter(b => b.kind === 'text' && typeof b.text === 'string').map(b => b.text!)
    })

const syntheticErrorsOf = (transcript: readonly Record<string, unknown>[]) =>
  transcript.filter(r => {
    const p = r.payload as { kind?: string; model?: string } | undefined
    return p?.kind === 'output' && p.model === '<synthetic>'
  })

const rowTextsOf = (rows: readonly Record<string, unknown>[]): string[] =>
  rows.filter(r => r.type === 'text').map(r => String(r.text ?? ''))

const toolCallRowsOf = (rows: readonly Record<string, unknown>[]): Array<Record<string, unknown>> =>
  rows.filter(r => r.type === 'tool_call')

const retractedMessageIdsOf = (rows: readonly Record<string, unknown>[]): Set<string> =>
  new Set(rows.filter(r => r.type === 'retracted' && typeof r.message_id === 'string').map(r => String(r.message_id)))

const partialMessageIdsOf = (rows: readonly Record<string, unknown>[]): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of rows) {
    if ((r.type === 'block_start' || r.type === 'reasoning_delta' || r.type === 'tool_input_delta' || r.type === 'text_delta') && typeof r.message_id === 'string' && !seen.has(r.message_id)) {
      seen.add(r.message_id)
      out.push(r.message_id)
    }
  }
  return out
}

const thinkingOutputsOf = (transcript: readonly Record<string, unknown>[]): string[] =>
  settledRecordsOf(transcript)
    .filter(r => (r.payload as { kind?: string } | undefined)?.kind === 'output')
    .flatMap(r => {
      const p = r.payload as { model?: string; content?: Array<{ kind?: string; thinking?: string; text?: string }> }
      const ann = r.annotations as { retracted?: boolean } | undefined
      if (p.model === '<synthetic>' || ann?.retracted === true) return []
      return (p.content ?? []).filter(b => b.kind === 'thinking').map(b => String(b.thinking ?? b.text ?? ''))
    })

const SETTLED_TOOL_ROADS: ReadonlySet<WireRoad> = new Set(['anthropic', 'openai', 'gemini', 'gemini-interactions', 'local'])
const WHOLE_TOOL_ON_WIRE_ROADS: ReadonlySet<WireRoad> = new Set(['gemini', 'local'])
const EXPECTED_LEGS_BY_ROAD: Readonly<Record<WireRoad, number>> = {
  anthropic: 8,
  openai: 8,
  gemini: 9,
  'gemini-interactions': 8,
  deepseek: 7,
  melious: 6,
  zai: 7,
  local: 8,
}

const selected = WIRE_ROADS.filter(r => ONLY_ROAD === undefined || r.id === ONLY_ROAD)

for (const spec of selected) {
  const checksBeforeRoad = checks
  const policy = ROAD_STREAM_FAULT_POLICY[spec.route]
  section(`Road: ${spec.id} (route=${spec.route}, model=${spec.model}, policy=${policy.beforeHeaders}/${policy.empty200}/${policy.afterVisible}/${policy.settledToolsOnCut})`)

  {
    const run = await runScenario(spec, 'c1-eof-empty', [{ kind: 'eof-empty' }, { kind: 'eof-empty' }, { kind: 'answer', text: 'c1-ok' }])
    if (policy.empty200 === 'retry') {
      check(`${spec.id} C1 (no-finish empty): recovers on attempt 3 with exit 0`, run.exit === 0 && rowTextsOf(run.rows).join('').includes('c1-ok') && run.seen.length === 3, `exit=${run.exit} seen=${JSON.stringify(run.seen)} rows=${JSON.stringify(rowTextsOf(run.rows))}`)
    } else {
      check(`${spec.id} C1 (no-finish empty, empty200=stop): stops on attempt 1 without re-billing`, run.exit === 1 && run.seen.length === 1, `exit=${run.exit} seen=${JSON.stringify(run.seen)}`)
    }
  }

  {
    const run = await runScenario(spec, 'c2-eof-text-progress', [
      { kind: 'eof-text', text: 'part-one ' },
      { kind: 'eof-text', text: 'part-two ' },
      { kind: 'eof-text', text: 'part-three ' },
      { kind: 'answer', text: 'part-four' },
    ])
    const tx = textOutputsOf(run.transcript)
    const screen = rowTextsOf(run.rows).join('')
    if (policy.afterVisible === 'continue') {
      check(
        `${spec.id} C2 (no-finish after text ×3 with progress — catches m4): continues 3× and keeps each part once in transcript and rows`,
        run.exit === 0 &&
          tx.filter(t => t.includes('part-one')).length === 1 &&
          tx.filter(t => t.includes('part-two')).length === 1 &&
          tx.filter(t => t.includes('part-three')).length === 1 &&
          screen.includes('part-one') &&
          screen.includes('part-two') &&
          screen.includes('part-three') &&
          screen.includes('part-four'),
        `exit=${run.exit} seen=${JSON.stringify(run.seen.map(s => s.step))} tx=${JSON.stringify(tx)} screen=${JSON.stringify(screen)}`,
      )
    } else {
      check(`${spec.id} C2 (afterVisible=stop): stops after partial text without continuation`, run.exit === 1 && run.seen.length === 1, `exit=${run.exit} seen=${JSON.stringify(run.seen.map(s => s.step))}`)
    }
  }

  {
    const filePath = join(SCRATCH, `${spec.id}-c3-eof-tool`, 'work', 'note.txt')
    const run = await runScenario(
      spec,
      'c3-eof-tool',
      WHOLE_TOOL_ON_WIRE_ROADS.has(spec.id)
        ? [{ kind: 'eof-tool', filePath }, { kind: 'answer', text: 'read-ok' }]
        : [{ kind: 'eof-tool', filePath }, { kind: 'tool-read', filePath }, { kind: 'answer', text: 'read-ok' }],
      { prompt: 'read note.txt', seedFile: { name: 'note.txt', body: 'hello-tool\n' }, extraArgs: ['--partial'] },
    )
    if (WHOLE_TOOL_ON_WIRE_ROADS.has(spec.id)) {
      check(
        `${spec.id} C3 (whole tool call before clean EOF): keeps settled call, executes Read once, finishes cleanly`,
        run.exit === 0 &&
          toolCallRowsOf(run.rows).length === 1 &&
          run.seen.length === 2 &&
          rowTextsOf(run.rows).join('').includes('read-ok') &&
          syntheticErrorsOf(run.transcript).length === 0,
        `exit=${run.exit} tools=${toolCallRowsOf(run.rows).length} seen=${JSON.stringify(run.seen.map(s => s.step))} rows=${JSON.stringify(rowTextsOf(run.rows))}`,
      )
    } else if (policy.empty200 === 'retry') {
      const partials = partialMessageIdsOf(run.rows)
      const retracted = retractedMessageIdsOf(run.rows)
      const toolDeltaIds = new Set(run.rows.filter(r => (r.type === 'tool_input_delta' || (r.type === 'block_start' && r.of === 'tool_call')) && typeof r.message_id === 'string').map(r => String(r.message_id)))
      const settledToolIds = new Set(run.rows.filter(r => r.type === 'tool_call' && typeof r.message_id === 'string').map(r => String(r.message_id)))
      const discardedToolDeltaIds = [...toolDeltaIds].filter(id => !settledToolIds.has(id))
      check(
        `${spec.id} C3 (no-finish mid-tool-args): retries streamed, executes Read once, retracts discarded tool deltas`,
        run.exit === 0 &&
          toolCallRowsOf(run.rows).length === 1 &&
          rowTextsOf(run.rows).join('').includes('read-ok') &&
          run.seen.every(s => s.stream) &&
          discardedToolDeltaIds.every(id => retracted.has(id)),
        `exit=${run.exit} tools=${toolCallRowsOf(run.rows).length} partials=${JSON.stringify(partials)} discarded=${JSON.stringify(discardedToolDeltaIds)} retracted=${JSON.stringify([...retracted])}`,
      )
    } else {
      check(`${spec.id} C3 (empty200=stop): stops without retrying tool request`, run.exit === 1 && run.seen.length === 1, `exit=${run.exit} seen=${JSON.stringify(run.seen)}`)
    }
  }

  if (SETTLED_TOOL_ROADS.has(spec.id)) {
    const filePath = join(SCRATCH, `${spec.id}-settled-tool-cut`, 'work', 'settled.txt')
    const run = await runScenario(
      spec,
      'settled-tool-cut',
      [{ kind: 'settled-tool-cut', filePath }, { kind: 'answer', text: 'settled-tool-ok' }],
      { prompt: 'read settled.txt', seedFile: { name: 'settled.txt', body: 'settled-body\n' } },
    )
    const allText = rowTextsOf(run.rows).join('')
    check(
      `${spec.id} settled tool call before socket cut: policy keeps it and Read executes once with no empty-reply or fault row`,
      policy.settledToolsOnCut === 'keep' &&
        run.exit === 0 &&
        toolCallRowsOf(run.rows).length === 1 &&
        run.seen.length === 2 &&
        allText.includes('settled-tool-ok') &&
        !allText.includes('empty reply') &&
        syntheticErrorsOf(run.transcript).length === 0,
      `policy=${policy.settledToolsOnCut} exit=${run.exit} tools=${toolCallRowsOf(run.rows).length} seen=${JSON.stringify(run.seen.map(s => s.step))} text=${JSON.stringify(allText)} synth=${syntheticErrorsOf(run.transcript).length}`,
    )
  }

  if (spec.supportsMalformed) {
    const run = await runScenario(spec, 'c4-malformed', [{ kind: 'malformed-empty' }, { kind: 'answer', text: 'c4-ok' }])
    const tx = textOutputsOf(run.transcript)
    check(
      `${spec.id} C4 (MALFORMED_RESPONSE after reasoning-only): retries cleanly with no bogus roadNote or API Error`,
      run.exit === 0 &&
        run.seen.length === 2 &&
        rowTextsOf(run.rows).join('').includes('c4-ok') &&
        !tx.some(t => t.includes('unmapped finish reason')) &&
        syntheticErrorsOf(run.transcript).length === 0,
      `exit=${run.exit} seen=${JSON.stringify(run.seen)} tx=${JSON.stringify(tx)} synth=${syntheticErrorsOf(run.transcript).length}`,
    )
  }

  {
    const run = await runScenario(
      spec,
      'c5a-cut-reasoning',
      [{ kind: 'cut-reasoning', reasoning: 'discarded-thought-xyz' }, { kind: 'answer', text: 'c5a-ok' }],
      { extraArgs: ['--partial'] },
    )
    if (policy.empty200 === 'retry') {
      const streamCuts = run.transcript.filter(r => (r.payload as { noticeKind?: string } | undefined)?.noticeKind === 'stream_cut')
      const reasoningIds = [...new Set(run.rows.filter(r => r.type === 'reasoning_delta' && typeof r.message_id === 'string').map(r => String(r.message_id)))]
      const retracted = retractedMessageIdsOf(run.rows)
      const unretractedThinking = thinkingOutputsOf(run.transcript)
      check(
        `${spec.id} C5a (socket cut after reasoning-only — Must 3 / m7 / m8): retries without stream_cut, retracts discarded reasoning_delta, zero leaked thinking in transcript`,
        run.exit === 0 &&
          rowTextsOf(run.rows).join('').includes('c5a-ok') &&
          streamCuts.length === 0 &&
          reasoningIds.length >= 1 &&
          reasoningIds.every(id => retracted.has(id)) &&
          !unretractedThinking.some(t => t.includes('discarded-thought-xyz')),
        `exit=${run.exit} seen=${JSON.stringify(run.seen.map(s => s.step))} streamCuts=${streamCuts.length} reasoningIds=${JSON.stringify(reasoningIds)} retracted=${JSON.stringify([...retracted])} unretractedThinking=${JSON.stringify(unretractedThinking)}`,
      )
    }
  }

  {
    const run = await runScenario(spec, 'c5b-cut-text', [
      { kind: 'cut-text', text: 'kept-prefix ' },
      { kind: 'answer', text: 'rest-of-reply' },
    ])
    const tx = rawNonSyntheticTextOutputsOf(run.transcript)
    const screen = rowTextsOf(run.rows)
    if (policy.afterVisible === 'continue') {
      const txHits = tx.filter(t => t.includes('kept-prefix')).length
      const screenHits = screen.join('').split('kept-prefix').length - 1
      const continued = run.seen.length === 2 && run.seen[1]!.body.includes('kept-prefix')
      check(
        `${spec.id} C5b (socket cut after text — Condition 1): kept-prefix appears ONCE in transcript and ONCE in rows, and request 2 continues it`,
        run.exit === 0 && txHits === 1 && screenHits === 1 && continued && screen.join('').includes('rest-of-reply'),
        `exit=${run.exit} txHits=${txHits} screenHits=${screenHits} continued=${continued} seen=${JSON.stringify(run.seen.map(s => ({ step: s.step, path: s.path })))} tx=${JSON.stringify(tx)} screen=${JSON.stringify(screen)}`,
      )
    } else {
      check(`${spec.id} C5b (afterVisible=stop): stops after partial text without retry`, run.exit === 1 && run.seen.length === 1, `exit=${run.exit} seen=${JSON.stringify(run.seen.map(s => s.step))}`)
    }
  }

  {
    const run = await runScenario(spec, 'c6-tcp-rst', [{ kind: 'tcp-rst' }, { kind: 'tcp-rst' }, { kind: 'answer', text: 'c6-ok' }])
    check(
      `${spec.id} C6 (TCP reset / EPIPE ×2 before headers): rides unified ladder past 2nd reset and succeeds`,
      run.exit === 0 && rowTextsOf(run.rows).join('').includes('c6-ok') && run.seen.length >= 3,
      `exit=${run.exit} seen=${JSON.stringify(run.seen)} rows=${JSON.stringify(rowTextsOf(run.rows))}`,
    )
  }

  {
    const run = await runScenario(spec, 'refusal-400', [{ kind: 'http-400', message: 'bad field x' }])
    const synth = syntheticErrorsOf(run.transcript)
    const outcomeResult = (synth[0]?.payload as { outcome?: { result?: string } } | undefined)?.outcome?.result
    check(
      `${spec.id} refusal (HTTP 400): 0 retries and transcript records outcome.result === "error"`,
      run.exit === 1 && run.seen.length === 1 && outcomeResult === 'error',
      `exit=${run.exit} seen=${JSON.stringify(run.seen)} outcomeResult=${String(outcomeResult)}`,
    )
  }

  const roadLegsRun = checks - checksBeforeRoad
  check(
    `${spec.id} ran all ${EXPECTED_LEGS_BY_ROAD[spec.id]} required legs`,
    roadLegsRun === EXPECTED_LEGS_BY_ROAD[spec.id],
    `expected=${EXPECTED_LEGS_BY_ROAD[spec.id]} actual=${roadLegsRun}`,
  )
}

if (ONLY_ROAD === undefined) {
  section('Cross-cutting laws: exhaustive route table, mixed read+EPIPE ladder, patience clock bound, old transcript resume, crewmate path')

  const declared = Object.keys(ROAD_STREAM_FAULT_POLICY) as CallModelRoute[]
  const drivenIds = new Set(WIRE_ROADS.map(w => w.id))
  check(
    'every declared CallModelRoute maps to a driven wire road in the matrix',
    declared.every(route => drivenIds.has(ROUTE_DRIVER_FAMILY[route])),
    declared.filter(route => !drivenIds.has(ROUTE_DRIVER_FAMILY[route])).join(', '),
  )

  const geminiSpec = WIRE_ROADS.find(r => r.id === 'gemini')!
  {
    const run = await runScenario(geminiSpec, 'mixed-read-and-epipe', [
      { kind: 'cut-reasoning', reasoning: 'plan' },
      { kind: 'tcp-rst' },
      { kind: 'tcp-rst' },
      { kind: 'answer', text: 'mixed-recovered' },
    ])
    check(
      'mixed read-failed + TCP RST ×2 shares one ladder and recovers on attempt 4',
      run.exit === 0 && rowTextsOf(run.rows).join('').includes('mixed-recovered') && run.seen.length === 4,
      `exit=${run.exit} seen=${JSON.stringify(run.seen.map(s => s.step))} rows=${JSON.stringify(rowTextsOf(run.rows))}`,
    )
  }

  {
    const run = await runScenario(geminiSpec, 'm10-eof-empty-cap', Array.from({ length: 6 }, () => ({ kind: 'eof-empty' as const })))
    check(
      'clean early end (eof-empty) stops at 3 attempts (catches m10)',
      run.exit === 1 && run.seen.length === 3,
      `exit=${run.exit} reqs=${run.seen.length}`,
    )
  }

  {
    const run = await runScenario(
      geminiSpec,
      'after-thinking-eof-spent',
      Array.from({ length: 5 }, () => ({ kind: 'eof-reasoning' as const, reasoning: 'spent-thought' })),
      { extraArgs: ['--partial'] },
    )
    const reasoningIds = [...new Set(run.rows.filter(r => r.type === 'reasoning_delta' && typeof r.message_id === 'string').map(r => String(r.message_id)))]
    const retracted = retractedMessageIdsOf(run.rows)
    const errText = run.rows.filter(r => r.type === 'error' || r.type === 'text').map(r => String(r.text ?? r.message ?? '')).join(' ')
    check(
      'after-thinking clean-EOF spent stops at 3 tries, retracts all discarded deltas, and does not say "before its first event"',
      run.exit === 1 &&
        run.seen.length === 3 &&
        reasoningIds.length === 3 &&
        reasoningIds.every(id => retracted.has(id)) &&
        !errText.includes('before its first event'),
      `exit=${run.exit} reqs=${run.seen.length} reasoningIds=${reasoningIds.length} retracted=${retracted.size} errText=${errText.slice(0, 300)}`,
    )
  }

  {
    const preRun = await runScenario(
      geminiSpec,
      'regime-pre-header',
      Array.from({ length: 45 }, () => ({ kind: 'tcp-rst' as const })),
      { extraEnv: { MERCURY_RECOVERY_BUDGET_MINUTES: '0.06', MERCURY_RECONNECT_SCALE: '0.003' } },
    )
    const afterRun = await runScenario(
      geminiSpec,
      'regime-after-headers',
      Array.from({ length: 45 }, () => ({ kind: 'cut-reasoning' as const, reasoning: 'stall' })),
      { extraEnv: { MERCURY_RECOVERY_BUDGET_MINUTES: '0.06', MERCURY_RECONNECT_SCALE: '0.003' } },
    )
    check(
      'Must 1: after-headers cut makes ~12-16 retries over 20m ratio (catches r6) and strictly fewer than pre-header cut',
      preRun.exit === 1 &&
        afterRun.exit === 1 &&
        afterRun.seen.length >= 10 &&
        afterRun.seen.length <= 17 &&
        preRun.seen.length >= 20 &&
        afterRun.seen.length < preRun.seen.length,
      `preReqs=${preRun.seen.length} afterReqs=${afterRun.seen.length}`,
    )
  }

  {
    const anthropicSpec = WIRE_ROADS.find(r => r.id === 'anthropic')!
    const anthRun = await runScenario(
      anthropicSpec,
      'single-clock-anthropic-fallback',
      [
        { kind: 'cut-text', text: 'first-kept ' },
        { kind: 'tcp-rst' },
        { kind: 'cut-text', text: 'second-reissue ', delayMs: 1350 },
        { kind: 'cut-text', text: 'third-fallback ', delayMs: 300 },
        ...Array.from({ length: 20 }, () => ({ kind: 'http-529' as const })),
      ],
      { extraEnv: { MERCURY_RECOVERY_BUDGET_MINUTES: '0.03', MERCURY_RECONNECT_SCALE: '0.02', MERCURY_BUSY_RETRY_SCALE: '0.005' } },
    )
    const nonStreamReqs = anthRun.seen.filter(s => s.step === 'http-529' && !s.stream).length
    const anthSynth = syntheticErrorsOf(anthRun.transcript)
    const anthOutcome = (anthSynth[0]?.payload as { outcome?: { result?: string } } | undefined)?.outcome?.result
    check(
      'Must 2 (Anthropic longest path — catches r4): waits + reissue + non-streamed fallback share one clock (nonStreamReqs 1..4, not fresh-clock 7+)',
      anthRun.exit === 1 && nonStreamReqs >= 1 && nonStreamReqs <= 4 && anthOutcome === 'error',
      `exit=${anthRun.exit} nonStreamReqs=${nonStreamReqs} seen=${JSON.stringify(anthRun.seen.map(s => `${s.step}:${s.stream ? 's' : 'ns'}`))} outcome=${String(anthOutcome)}`,
    )

    const deepseekSpec = WIRE_ROADS.find(r => r.id === 'deepseek')!
    const contRun = await runScenario(
      deepseekSpec,
      'single-clock-continuations',
      [
        { kind: 'tcp-rst' },
        { kind: 'cut-text', text: 'first-half ', delayMs: 750 },
        { kind: 'cut-text', text: 'second-half ', delayMs: 750 },
        ...Array.from({ length: 20 }, () => ({ kind: 'tcp-rst' as const })),
      ],
      { extraEnv: { MERCURY_RECOVERY_BUDGET_MINUTES: '0.03', MERCURY_RECONNECT_SCALE: '0.02' } },
    )
    const cutIndices = contRun.seen.map((s, idx) => (s.step === 'cut-text' ? idx : -1)).filter(idx => idx >= 0)
    const secondCutIdx = cutIndices[1] ?? -1
    const postSecondCutResets = secondCutIdx >= 0 ? contRun.seen.slice(secondCutIdx + 1).filter(s => s.step === 'tcp-rst').length : 0
    check(
      'Must 2 (compat continuations — catches r5): clock is shared across 2 continuations (postSecondCutResets 1..5, not fresh-clock 7+)',
      contRun.exit === 1 && secondCutIdx >= 2 && postSecondCutResets >= 1 && postSecondCutResets <= 5,
      `exit=${contRun.exit} secondCutIdx=${secondCutIdx} postSecondCutResets=${postSecondCutResets} seen=${JSON.stringify(contRun.seen.map(s => s.step))}`,
    )
  }

  {
    const zaiSpec = WIRE_ROADS.find(r => r.id === 'zai')!
    const cleanRun = await runScenario(zaiSpec, 'zai-cost-baseline', [
      { kind: 'answer-with-usage', text: 'zai-clean', promptTokens: 2000, completionTokens: 20 },
    ])
    const billedRetryRun = await runScenario(zaiSpec, 'zai-cost-discarded', [
      { kind: 'cut-reasoning-billed', reasoning: 'expensive-discarded-thought', promptTokens: 2000, completionTokens: 4000 },
      { kind: 'answer-with-usage', text: 'zai-after-discard', promptTokens: 2000, completionTokens: 20 },
    ])
    const costOf = (rows: readonly Record<string, unknown>[]): number => {
      const outcomeRow = rows.find(r => r.type === 'outcome')
      const cost = outcomeRow?.cost_usd ?? 0
      return typeof cost === 'number' ? cost : 0
    }
    const cleanCost = costOf(cleanRun.rows)
    const retryCost = costOf(billedRetryRun.rows)
    check(
      'Should 5 (Z.ai): discarded attempt with usage still records billed cost',
      cleanRun.exit === 0 && billedRetryRun.exit === 0 && billedRetryRun.seen.length === 2 && retryCost > cleanCost,
      `cleanExit=${cleanRun.exit} retryExit=${billedRetryRun.exit} cleanCost=${cleanCost} retryCost=${retryCost} outcomeRow=${JSON.stringify(billedRetryRun.rows.find(r => r.type === 'outcome'))}`,
    )
  }

  {
    const resets: StepAction[] = Array.from({ length: 25 }, () => ({ kind: 'tcp-rst' as const }))
    const run = await runScenario(geminiSpec, 'clock-bound', resets, {
      extraEnv: { MERCURY_RECOVERY_BUDGET_MINUTES: '0.01', MERCURY_RECONNECT_SCALE: '0.005' },
    })
    const synth = syntheticErrorsOf(run.transcript)
    const outcomeResult = (synth[0]?.payload as { outcome?: { result?: string } } | undefined)?.outcome?.result
    check(
      'patience clock bounds persistent TCP resets (>2 tries, stops at budget, outcome.result === "error")',
      run.exit === 1 && run.seen.length >= 3 && outcomeResult === 'error',
      `exit=${run.exit} reqs=${run.seen.length} outcomeResult=${String(outcomeResult)}`,
    )
  }

  {
    const dir = join(SCRATCH, 'resume-old-transcript')
    rmSync(dir, { recursive: true, force: true })
    const cwd = join(dir, 'work')
    const config = join(dir, 'config')
    mkdirSync(cwd, { recursive: true })
    mkdirSync(config, { recursive: true })
    mkdirSync(join(dir, 'os-home'), { recursive: true })
    seedFirstRun(config, [cwd])
    writeFileSync(join(config, 'settings.json'), '{}')
    const fixture = await startFixture('gemini', [{ kind: 'http-400', message: 'seed old error' }, { kind: 'answer', text: 'resumed-after-old-error' }])
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: join(dir, 'os-home'),
      TMPDIR: '/private/tmp/mw',
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: config,
      MERCURY_DAEMON_DIR: join(dir, 'daemon'),
      MERCURY_HEALTH_STATE_DIR: join(dir, 'health'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0',
      MERCURY_TURN_RECEIPT: '0',
      MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_AUTO_COMPACT: '0',
      GEMINI_API_KEY: 'proof-key',
      MERCURY_GEMINI_API_BASE: fixture.base,
      BROWSER: '/usr/bin/true',
    }
    const runCmd = (args: string[]) => new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
      const child = spawn(NODE, [DIST, 'run', '--model', 'gemini-2.5-flash', '--mode', 'sovereign', '--format', 'rows', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', c => { stdout += String(c) })
      child.stderr.on('data', c => { stderr += String(c) })
      const timer = setTimeout(() => { child.kill('SIGTERM') }, 35_000)
      child.once('exit', exit => { clearTimeout(timer); done({ exit, stdout, stderr }) })
    })
    await runCmd(['first prompt'])
    let sessionId = ''
    const projects = join(config, 'projects')
    for (const slug of readdirSync(projects)) {
      for (const file of readdirSync(join(projects, slug))) {
        if (!file.endsWith('.jsonl')) continue
        sessionId = file.slice(0, -'.jsonl'.length)
        const full = join(projects, slug, file)
        const downgraded = readFileSync(full, 'utf8')
          .split('\n')
          .filter(l => l.trim() !== '')
          .map(line => {
            const rec = JSON.parse(line) as { payload?: { kind?: string; model?: string; outcome?: unknown } }
            if (rec.payload?.kind === 'output' && rec.payload.model === '<synthetic>') {
              rec.payload.outcome = { result: 'completed', stopReason: 'stop_sequence', stopSequence: '' }
            }
            return JSON.stringify(rec)
          })
          .join('\n') + '\n'
        writeFileSync(full, downgraded)
      }
    }
    const resumed = await runCmd(['--resume', sessionId, 'continue after old error'])
    await fixture.close()
    const rows = resumed.stdout.split('\n').filter(l => l.startsWith('{')).flatMap(l => {
      try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] }
    })
    check(
      'old v1.1.5 transcript with outcome.result="completed" + isApiErrorMessage:true opens and resumes cleanly',
      sessionId !== '' && resumed.exit === 0 && rowTextsOf(rows).join('').includes('resumed-after-old-error'),
      `sessionId=${sessionId} exit=${resumed.exit} rows=${JSON.stringify(rowTextsOf(rows))} stderr=${resumed.stderr.slice(0, 300)}`,
    )
  }

  {
    const crewDir = join(SCRATCH, 'crewmate-recovery')
    rmSync(crewDir, { recursive: true, force: true })
    const cwd = join(crewDir, 'work')
    const config = join(crewDir, 'config')
    mkdirSync(cwd, { recursive: true })
    mkdirSync(config, { recursive: true })
    mkdirSync(join(crewDir, 'os-home'), { recursive: true })
    writeFileSync(join(cwd, 'README.md'), '# crewmate-note\n')
    seedFirstRun(config, [cwd])
    writeFileSync(join(config, 'settings.json'), '{}')
    let parentTurn = 0
    let childAttempt = 0
    let rstLeft = 2
    const httpSrv = createHttpServer((req, res) => {
      const ch: Buffer[] = []
      req.on('data', c => ch.push(c as Buffer))
      req.on('end', () => {
        if (req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ models: [] }))
          return
        }
        const raw = Buffer.concat(ch).toString('utf8')
        if (raw.includes(HANDOFF_ASK_MARK)) { sendCompleteAnswer('gemini', res, 'handoff', true, 99); return }
        const isChild = raw.includes('CREWMATE_TASK_TOKEN') && !raw.includes('dispatch a crewmate')
        if (!isChild) {
          parentTurn++
          if (parentTurn === 1) {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.end(sse({
              candidates: [{
                index: 0,
                content: {
                  role: 'model',
                  parts: [{
                    functionCall: {
                      id: 'call_crew_1',
                      name: 'Crewmate',
                      args: { description: 'check readme', prompt: 'CREWMATE_TASK_TOKEN say crewmate-ok', crewmate_type: 'mercury-crew', model: 'gemini-2.5-flash', run_in_background: false },
                    },
                  }],
                },
                finishReason: 'STOP',
              }],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
            }))
            return
          }
          sendCompleteAnswer('gemini', res, 'lead-got-crewmate-ok', true, 100 + parentTurn)
          return
        }
        childAttempt++
        if (childAttempt === 1) {
          sendStep('gemini', res, { kind: 'cut-reasoning', reasoning: 'crew-think' }, true, childAttempt)
          return
        }
        if (childAttempt === 2) {
          sendStep('gemini', res, { kind: 'malformed-empty' }, true, childAttempt)
          return
        }
        sendCompleteAnswer('gemini', res, 'crewmate-ok', true, childAttempt)
      })
    })
    await new Promise<void>(r => httpSrv.listen(0, '127.0.0.1', r))
    const httpPort = (httpSrv.address() as { port: number }).port
    const net = await import('node:net')
    const front = createNetServer(client => {
      let decided = false
      let upstream: ReturnType<typeof net.connect> | undefined
      client.on('error', () => {})
      client.on('data', chunk => {
        if (!decided) {
          decided = true
          const head = chunk.toString('utf8', 0, Math.min(chunk.length, 256))
          if (head.startsWith('POST ') && childAttempt >= 2 && rstLeft > 0) {
            rstLeft--
            client.resetAndDestroy()
            return
          }
          upstream = net.connect(httpPort, '127.0.0.1')
          upstream.on('error', () => { client.destroy() })
          upstream.pipe(client)
          upstream.write(chunk)
          return
        }
        upstream?.write(chunk)
      })
      client.on('close', () => upstream?.destroy())
    })
    await new Promise<void>(r => front.listen(0, '127.0.0.1', r))
    const frontPort = (front.address() as { port: number }).port
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: join(crewDir, 'os-home'),
      TMPDIR: '/private/tmp/mw',
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: config,
      MERCURY_DAEMON_DIR: join(crewDir, 'daemon'),
      MERCURY_HEALTH_STATE_DIR: join(crewDir, 'health'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0',
      MERCURY_TURN_RECEIPT: '0',
      MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_AUTO_COMPACT: '0',
      MERCURY_BUSY_RETRY_SCALE: '0.01',
      MERCURY_RECONNECT_SCALE: '0.005',
      MERCURY_RECOVERY_BUDGET_MINUTES: '0.08',
      GEMINI_API_KEY: 'proof-key',
      MERCURY_GEMINI_API_BASE: `http://127.0.0.1:${frontPort}`,
      BROWSER: '/usr/bin/true',
    }
    const res = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
      const child = spawn(NODE, [DIST, 'run', '--model', 'gemini-2.5-flash', '--allowed-tools', 'Crewmate', 'Read', '--mode', 'sovereign', '--format', 'rows', 'dispatch a crewmate'], {
        cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', c => { stdout += String(c) })
      child.stderr.on('data', c => { stderr += String(c) })
      const timer = setTimeout(() => { child.kill('SIGTERM') }, 45_000)
      child.once('exit', exit => { clearTimeout(timer); done({ exit, stdout, stderr }) })
    })
    await new Promise<void>(r => front.close(() => r()))
    await new Promise<void>(r => httpSrv.close(() => r()))
    const rows = res.stdout.split('\n').filter(l => l.startsWith('{')).flatMap(l => {
      try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] }
    })
    check(
      'crewmate turn hitting eof-tool + MALFORMED_RESPONSE + TCP RST ×2 recovers and completes to lead',
      res.exit === 0 && childAttempt === 3 && rstLeft === 0 && rowTextsOf(rows).join('').includes('lead-got-crewmate-ok'),
      `exit=${res.exit} childAttempt=${childAttempt} rstLeft=${rstLeft} parentTurn=${parentTurn} rows=${JSON.stringify(rowTextsOf(rows))} stderr=${res.stderr.slice(0, 300)}`,
    )
  }
}

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)

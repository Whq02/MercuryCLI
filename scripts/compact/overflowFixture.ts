import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'

type Dialect = 'anthropic' | 'responses' | 'chat' | 'gemini'
export type ScriptedCall = { id: string; name: string; args: string }
type ScriptedReasoning = { summary: string; encrypted: string }
export type Turn =
  | { text: string; usage?: { input: number; output: number; cost?: number }; finishReason?: string; reasoning?: ScriptedReasoning }
  | { calls: ScriptedCall[]; text?: string; usage?: { input: number; output: number; cost?: number }; reasoning?: ScriptedReasoning; finishReason?: string }
  | { error: { status: number; body: unknown; headers?: Record<string, string> } }
  | { cut: { reasoning?: ScriptedReasoning; text?: string; calls?: ScriptedCall[] } }
  | { drop: true }
  | { refusal: true; text?: string; usage?: { input: number; output: number } }
export type Captured = { dialect: Dialect; path: string; body: Record<string, unknown> }

const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
const evt = (name: string, obj: unknown): string => `event: ${name}\n${sse(obj)}`

function anthropicSse(turn: Exclude<Turn, { error: unknown } | { cut: unknown } | { drop: unknown }>, ordinal: number): string {
  const usage = {
    input_tokens: 'usage' in turn && turn.usage ? turn.usage.input : 8,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 'usage' in turn && turn.usage ? turn.usage.output : 3,
  }
  const out: string[] = [
    evt('message_start', { type: 'message_start', message: { id: `msg_${ordinal}`, type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null, stop_sequence: null, usage } }),
  ]
  if ('refusal' in turn) {
    if (turn.text !== undefined) {
      out.push(evt('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
      out.push(evt('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: turn.text } }))
      out.push(evt('content_block_stop', { type: 'content_block_stop', index: 0 }))
    }
    out.push(evt('message_delta', { type: 'message_delta', delta: { stop_reason: 'refusal', stop_sequence: null }, usage }))
  } else if ('calls' in turn) {
    const said = turn.text === undefined ? 0 : 1
    if (turn.text !== undefined) {
      out.push(evt('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
      out.push(evt('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: turn.text } }))
      out.push(evt('content_block_stop', { type: 'content_block_stop', index: 0 }))
    }
    turn.calls.forEach((call, at) => {
      const index = at + said
      out.push(evt('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } }))
      out.push(evt('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: call.args } }))
      out.push(evt('content_block_stop', { type: 'content_block_stop', index }))
    })
    out.push(evt('message_delta', { type: 'message_delta', delta: { stop_reason: turn.finishReason === 'length' ? 'max_tokens' : 'tool_use', stop_sequence: null }, usage }))
  } else {
    out.push(evt('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    out.push(evt('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: turn.text } }))
    out.push(evt('content_block_stop', { type: 'content_block_stop', index: 0 }))
    out.push(evt('message_delta', { type: 'message_delta', delta: { stop_reason: turn.finishReason ?? 'end_turn', stop_sequence: null }, usage }))
  }
  out.push(evt('message_stop', { type: 'message_stop' }))
  return out.join('')
}

function responsesInputRefusal(body: Record<string, unknown>): string | null {
  const input = Array.isArray(body.input) ? (body.input as Array<Record<string, unknown>>) : []
  const seen = new Set<string>()
  for (let index = 0; index < input.length; index++) {
    const item = input[index]!
    if (item.type !== 'function_call' || typeof item.call_id !== 'string') continue
    if (seen.has(item.call_id)) return `Duplicate function call id ${item.call_id}.`
    seen.add(item.call_id)
    const answered = input.slice(index + 1).some(later => later.type === 'function_call_output' && later.call_id === item.call_id)
    if (!answered) return `No tool output found for function call ${item.call_id}.`
  }
  return null
}

function responsesCutSse(turn: Extract<Turn, { cut: unknown }>, ordinal: number): string {
  const out: string[] = [sse({ type: 'response.created', response: { id: `resp_${ordinal}` } })]
  if (turn.cut.reasoning !== undefined) {
    const itemId = `rs_${ordinal}`
    out.push(sse({ type: 'response.output_item.added', item: { type: 'reasoning', id: itemId, summary: [] } }))
    out.push(sse({ type: 'response.reasoning_summary_text.delta', item_id: itemId, delta: turn.cut.reasoning.summary }))
    out.push(sse({ type: 'response.output_item.done', item: { type: 'reasoning', id: itemId, summary: [{ type: 'summary_text', text: turn.cut.reasoning.summary }], encrypted_content: turn.cut.reasoning.encrypted } }))
  }
  if (turn.cut.text !== undefined) {
    out.push(sse({ type: 'response.output_item.added', item: { type: 'message', id: `msg_${ordinal}`, role: 'assistant', content: [] } }))
    out.push(sse({ type: 'response.output_text.delta', delta: turn.cut.text }))
    out.push(sse({ type: 'response.output_item.done', item: { type: 'message', id: `msg_${ordinal}`, role: 'assistant', content: [{ type: 'output_text', text: turn.cut.text }] } }))
  }
  ;(turn.cut.calls ?? []).forEach((call, index) => {
    const itemId = `fc_${ordinal}_${index}`
    out.push(sse({ type: 'response.output_item.added', item: { type: 'function_call', id: itemId, call_id: call.id, name: call.name, arguments: '' } }))
    out.push(sse({ type: 'response.function_call_arguments.delta', item_id: itemId, delta: call.args }))
    out.push(sse({ type: 'response.output_item.done', item: { type: 'function_call', id: itemId, call_id: call.id, name: call.name, arguments: call.args } }))
  })
  return out.join('')
}

function responsesSse(turn: Exclude<Turn, { error: unknown } | { cut: unknown } | { drop: unknown }>, ordinal: number): string {
  const out: string[] = [sse({ type: 'response.created', response: { id: `resp_${ordinal}` } })]
  if (turn.reasoning !== undefined) {
    const itemId = `rs_${ordinal}`
    out.push(sse({ type: 'response.output_item.added', item: { type: 'reasoning', id: itemId, summary: [] } }))
    out.push(sse({ type: 'response.reasoning_summary_text.delta', item_id: itemId, delta: turn.reasoning.summary }))
    out.push(sse({ type: 'response.output_item.done', item: { type: 'reasoning', id: itemId, summary: [{ type: 'summary_text', text: turn.reasoning.summary }], encrypted_content: turn.reasoning.encrypted } }))
  }
  if ('calls' in turn) {
    if (turn.text !== undefined) {
      out.push(sse({ type: 'response.output_text.delta', delta: turn.text }))
      out.push(sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: turn.text }] } }))
    }
    turn.calls.forEach((call, index) => {
      const itemId = `fc_${ordinal}_${index}`
      out.push(sse({ type: 'response.output_item.added', item: { type: 'function_call', id: itemId, call_id: call.id, name: call.name, arguments: '' } }))
      out.push(sse({ type: 'response.function_call_arguments.delta', item_id: itemId, delta: call.args }))
      out.push(sse({ type: 'response.output_item.done', item: { type: 'function_call', id: itemId, call_id: call.id, name: call.name, arguments: call.args } }))
    })
  } else if (!('refusal' in turn)) {
    out.push(sse({ type: 'response.output_text.delta', delta: turn.text }))
    out.push(sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: turn.text }] } }))
  }
  const input = 'usage' in turn && turn.usage ? turn.usage.input : 8
  const output = 'usage' in turn && turn.usage ? turn.usage.output : 3
  const cost = 'usage' in turn && turn.usage && typeof turn.usage.cost === 'number' ? { cost: turn.usage.cost } : {}
  out.push(sse({ type: 'response.completed', response: { id: `resp_${ordinal}`, usage: { input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: 0 }, ...cost } } }))
  return out.join('')
}

function chatSse(turn: Exclude<Turn, { error: unknown } | { cut: unknown } | { drop: unknown }>): string {
  const out: string[] = []
  const input = 'usage' in turn && turn.usage ? turn.usage.input : 8
  const output = 'usage' in turn && turn.usage ? turn.usage.output : 3
  const cost = 'usage' in turn && turn.usage && typeof turn.usage.cost === 'number' ? { cost: turn.usage.cost } : {}
  const usage = { prompt_tokens: input, completion_tokens: output, total_tokens: input + output, ...cost }
  if ('calls' in turn) {
    if (turn.text !== undefined) out.push(sse({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: turn.text }, finish_reason: null }] }))
    turn.calls.forEach((call, index) => {
      out.push(sse({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { ...(index === 0 ? { role: 'assistant' } : {}), tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.args } }] }, finish_reason: null }] }))
    })
    out.push(sse({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: turn.finishReason ?? 'tool_calls' }], usage }))
  } else if (!('refusal' in turn)) {
    out.push(sse({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: turn.text }, finish_reason: null }] }))
    out.push(sse({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: turn.finishReason ?? 'stop' }], usage }))
  }
  out.push('data: [DONE]\n\n')
  return out.join('')
}

function geminiSse(turn: Exclude<Turn, { error: unknown } | { cut: unknown } | { drop: unknown }>): string {
  const input = 'usage' in turn && turn.usage ? turn.usage.input : 8
  const output = 'usage' in turn && turn.usage ? turn.usage.output : 3
  const usageMetadata = { promptTokenCount: input, candidatesTokenCount: output, totalTokenCount: input + output }
  if ('calls' in turn) {
    return sse({ candidates: [{ index: 0, content: { role: 'model', parts: [...(turn.text !== undefined ? [{ text: turn.text }] : []), ...turn.calls.map((call, index) => ({ functionCall: { id: call.id, name: call.name, args: JSON.parse(call.args) as Record<string, unknown> }, ...(index === 0 ? { thoughtSignature: 'fixture-signature' } : {}) }))] }, finishReason: 'STOP' }], usageMetadata })
  }
  if ('refusal' in turn) {
    return sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: turn.text ?? '' }] }, finishReason: 'SAFETY' }], usageMetadata })
  }
  return [
    sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: turn.text }] } }] }),
    sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '' }] }, finishReason: turn.finishReason === undefined ? 'STOP' : turn.finishReason.toUpperCase() }], usageMetadata }),
  ].join('')
}

const OPENAI_MODELS_BODY = {
  models: [
    {
      slug: 'gpt-5.6-sol',
      display_name: 'GPT-5.6-Sol',
      supported_reasoning_levels: [{ effort: 'low', description: 'low' }, { effort: 'high', description: 'high' }],
      default_reasoning_level: 'low',
      visibility: 'list',
      priority: 1,
      context_window: 272_000,
      input_modalities: ['text', 'image'],
      supported_in_api: true,
    },
  ],
}

interface OverflowFixture {
  base: string
  captured: Captured[]
  asks: Captured[]
  inputRule: boolean
  refusals: Array<{ request: number; message: string }>
  script(turns: Turn[] | ((request: Captured) => Turn)): void
  env: Record<string, string>
  close(): Promise<void>
}

export async function startOverflowFixture(options: { stream?: (request: Captured, response: ServerResponse) => boolean; openaiModels?: unknown } = {}): Promise<OverflowFixture> {
  const captured: Captured[] = []
  const asks: Captured[] = []
  const refusals: OverflowFixture['refusals'] = []
  const control = { inputRule: false }
  let turns: Turn[] | ((request: Captured) => Turn) = [{ text: 'idle' }]
  let ordinal = 0
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      } catch {
        body = {}
      }
      if (req.method === 'GET' && path.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          path.startsWith('/openai/')
            ? JSON.stringify(options.openaiModels ?? OPENAI_MODELS_BODY)
            : path.startsWith('/xai/') ? JSON.stringify({ object: 'list', data: [{ id: 'grok-4.7', object: 'model', owned_by: 'xai', created: 3 }] })
            : path.startsWith('/meta/') ? JSON.stringify({ object: 'list', data: [{ id: 'muse-spark-1.3', object: 'model', owned_by: 'meta', created: 3 }] })
            : path.startsWith('/moonshot/') ? JSON.stringify({ object: 'list', data: [{ id: 'kimi-k3', object: 'model', owned_by: 'moonshot' }] }) : JSON.stringify({ object: 'list', data: [{ id: 'fixture-local', object: 'model', owned_by: 'fixture' }] }),
        )
        return
      }
      const dialect: Dialect | undefined = path.endsWith('/v1/messages')
        ? 'anthropic'
        : path.endsWith('/responses')
          ? 'responses'
          : path.endsWith('/chat/completions')
            ? 'chat'
            : path.endsWith(':streamGenerateContent')
              ? 'gemini'
              : undefined
      if (req.method === 'POST' && dialect !== undefined && JSON.stringify(body ?? null).includes(HANDOFF_ASK_MARK)) {
        asks.push({ dialect, path, body })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(dialect === 'anthropic' ? anthropicSse({ text: 'The note for the next session.' }, 10_000 + asks.length) : dialect === 'responses' ? responsesSse({ text: 'The note for the next session.' }, 10_000 + asks.length) : dialect === 'gemini' ? geminiSse({ text: 'The note for the next session.' }) : chatSse({ text: 'The note for the next session.' }))
        return
      }
      if (req.method === 'POST' && dialect !== undefined) {
        captured.push({ dialect, path, body })
        if (options.stream?.({ dialect, path, body }, res)) return
        if (control.inputRule && dialect === 'responses') {
          const refusal = responsesInputRefusal(body)
          if (refusal !== null) {
            refusals.push({ request: captured.length, message: refusal })
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: refusal, type: 'invalid_request_error', param: 'input', code: null } }))
            return
          }
        }
        const turn = typeof turns === 'function' ? turns({ dialect, path, body }) : turns[ordinal] ?? { text: 'script exhausted' }
        const n = ordinal++
        if ('drop' in turn) {
          req.socket.destroy()
          return
        }
        if ('error' in turn) {
          res.writeHead(turn.error.status, { 'content-type': 'application/json', ...(turn.error.headers ?? {}) })
          res.end(JSON.stringify(turn.error.body))
          return
        }
        if ('cut' in turn) {
          if (dialect !== 'responses') {
            res.writeHead(500, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'a cut stream is scripted for the Responses dialect only' } }))
            return
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.end(responsesCutSse(turn, n))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(dialect === 'anthropic' ? anthropicSse(turn, n) : dialect === 'responses' ? responsesSse(turn, n) : dialect === 'gemini' ? geminiSse(turn) : chatSse(turn))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const base = `http://127.0.0.1:${port}`
  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: base,
    ANTHROPIC_AUTH_TOKEN: 'fixture-token',
    MERCURY_LOCAL_BASE_URL: base,
    MERCURY_COMPAT_BASE_URL: `${base}/v1`,
    MERCURY_COMPAT_API_KEY: 'fixture-compat-key',
    MERCURY_MOONSHOT_API_BASE: `${base}/moonshot/v1`,
    MERCURY_MOONSHOT_OAUTH_BASE: `${base}/moonshot/oauth`,
    MOONSHOT_API_KEY: 'fixture-moonshot-key',
    MERCURY_DEEPSEEK_API_BASE: `${base}/deepseek`,
    DEEPSEEK_API_KEY: 'fixture-deepseek-key',
    MERCURY_XAI_API_BASE: `${base}/xai/v1`,
    XAI_API_KEY: 'fixture-xai-key',
    MERCURY_META_API_BASE: `${base}/meta/v1`,
    MERCURY_ZEN_API_BASE: `${base}/zen/v1`,
    MERCURY_ZEN_GO_API_BASE: `${base}/zen/go/v1`,
    MODEL_API_KEY: 'fixture-meta-key',
    MERCURY_OPENROUTER_API_BASE: `${base}/openrouter/api/v1`,
    MERCURY_OPENROUTER_AUTH_BASE: `${base}/openrouter/auth`,
    OPENROUTER_API_KEY: 'fixture-openrouter-key',
    MERCURY_GEMINI_API_BASE: `${base}/gemini/v1beta`,
    MERCURY_GEMINI_OAUTH_AUTH_BASE: `${base}/gemini/oauth/auth`,
    MERCURY_GEMINI_OAUTH_TOKEN_BASE: `${base}/gemini/oauth/token`,
    GEMINI_API_KEY: 'fixture-gemini-key',
    MERCURY_HUGGINGFACE_API_BASE: `${base}/hf/v1`,
    MERCURY_HUGGINGFACE_HUB_BASE: `${base}/hf/hub`,
    HF_TOKEN: 'fixture-hf-token',
    MERCURY_ZAI_API_BASE: `${base}/zai/v4`,
    ZAI_API_KEY: 'fixture-zai-key',
    MERCURY_OPENAI_API_BASE: `${base}/openai/v1`,
    MERCURY_OPENAI_CHATGPT_BASE: `${base}/openai/chatgpt`,
    MERCURY_OPENAI_AUTH_BASE: `${base}/openai/auth`,
    OPENAI_API_KEY: 'fixture-openai-key',
  }
  return {
    base,
    captured,
    asks,
    get inputRule(): boolean {
      return control.inputRule
    },
    set inputRule(value: boolean) {
      control.inputRule = value
    },
    refusals,
    env,
    script(next: Turn[] | ((request: Captured) => Turn)): void {
      turns = next
      ordinal = 0
    },
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve())
      }),
  }
}

export const OVERFLOW_LANES: ReadonlyArray<{ lane: string; model: string; dialect: Dialect }> = [
  { lane: 'anthropic', model: 'claude-opus-4-8', dialect: 'anthropic' },
  { lane: 'openai', model: 'gpt-5.6-sol', dialect: 'responses' },
  { lane: 'zai', model: 'glm-5.2', dialect: 'chat' },
  { lane: 'moonshot', model: 'kimi-k3', dialect: 'chat' },
  { lane: 'deepseek', model: 'deepseek-v4-pro', dialect: 'chat' },
  { lane: 'xai', model: 'grok-4.7', dialect: 'chat' },
  { lane: 'meta', model: 'muse-spark-1.3', dialect: 'chat' },
  { lane: 'openai-compat', model: 'compat/fixture-model', dialect: 'chat' },
  { lane: 'openrouter', model: 'openrouter/fixture/model', dialect: 'chat' },
  { lane: 'gemini', model: 'gemini-3-pro', dialect: 'gemini' },
  { lane: 'huggingface', model: 'huggingface/fixture-org/fixture-model', dialect: 'chat' },
  { lane: 'local', model: 'local/fixture-local', dialect: 'chat' },
]

export const OVERFLOW_WIRE_SHAPES: Record<string, { status: number; body: unknown; expect: { shape: string; actual?: number; limit?: number } }> = {
  anthropic: {
    status: 400,
    body: { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 213462 tokens > 200000 maximum' } },
    expect: { shape: 'prompt-too-long', actual: 213_462, limit: 200_000 },
  },
  openai: {
    status: 400,
    body: { error: { message: 'Your input exceeds the context window of this model. Please adjust your input and try again.', type: 'invalid_request_error', param: 'input', code: 'context_length_exceeded' } },
    expect: { shape: 'context-length-exceeded' },
  },
  zai: {
    status: 400,
    body: { error: { code: '1210', message: 'The number of tokens in the prompt exceeds the maximum context length of the model' } },
    expect: { shape: 'context-size' },
  },
  moonshot: {
    status: 400,
    body: { error: { message: 'Invalid request: Your request exceeded model token limit: 262144', type: 'invalid_request_error' } },
    expect: { shape: 'token-limit', limit: 262_144 },
  },
  deepseek: {
    status: 400,
    body: { error: { message: "This model's maximum context length is 131072 tokens. However, you requested 140123 tokens (135123 in the messages, 5000 in the completion). Please reduce the length of the messages or completion.", type: 'invalid_request_error', param: null, code: 'invalid_request_error' } },
    expect: { shape: 'context-length-exceeded', actual: 140_123, limit: 131_072 },
  },
  xai: {
    status: 400,
    body: { error: { message: 'Fixture input exceeds the context window of this model.', type: 'invalid_request_error', code: 'context_length_exceeded' } },
    expect: { shape: 'context-length-exceeded' },
  },
  meta: {
    status: 400,
    body: { error: { message: "You passed 1200064 input tokens and requested 1 output tokens. However, the model's context length is only 1048576 tokens, resulting in a maximum input length of 1048575 tokens. Please reduce the length of the input prompt", type: 'invalid_request_error', code: null, param: null } },
    expect: { shape: 'context-length-exceeded', actual: 1_200_064, limit: 1_048_575 },
  },
  'openai-compat': {
    status: 400,
    body: { object: 'error', message: "This model's maximum context length is 32768 tokens. However, you requested 35000 tokens (34000 in the messages, 1000 in the completion). Please reduce the length of the messages or completion.", type: 'BadRequestError', param: null, code: 400 },
    expect: { shape: 'context-length-exceeded', actual: 35_000, limit: 32_768 },
  },
  openrouter: {
    status: 400,
    body: { error: { message: "This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens (135000 of text input, 5000 in the output). Please reduce the length of either one, or use the \"middle-out\" transform to compress your prompt automatically.", code: 400 } },
    expect: { shape: 'context-length-exceeded', actual: 140_000, limit: 131_072 },
  },
  gemini: {
    status: 400,
    body: { error: { code: 400, message: 'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).', status: 'INVALID_ARGUMENT' } },
    expect: { shape: 'input-token-limit', actual: 1_200_000, limit: 1_048_576 },
  },
  huggingface: {
    status: 422,
    body: { error: 'Input validation error: `inputs` tokens + `max_new_tokens` must be <= 32768. Given: 40000 `inputs` tokens and 1024 `max_new_tokens`', error_type: 'validation' },
    expect: { shape: 'input-validation', actual: 40_000, limit: 32_768 },
  },
  local: {
    status: 400,
    body: { error: { code: 400, message: 'the request exceeds the available context size. try increasing the context size or enable context shift', type: 'invalid_request_error' } },
    expect: { shape: 'context-size' },
  },
}

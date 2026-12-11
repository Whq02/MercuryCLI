#!/usr/bin/env bun
import { appendFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export const FAKE_LMSTUDIO_MODEL = 'qwen/qwen3.5-9b'
export const FAKE_LMSTUDIO_REPLY = 'ready'
export const FAKE_LMSTUDIO_DEFAULT_CONTEXT = 4096
export const FAKE_LMSTUDIO_TRAINED_CONTEXT = 262_144
export const FAKE_LMSTUDIO_WEIGHTS_BYTES = 6_594_474_711
export const FAKE_LMSTUDIO_BYTES_PER_TOKEN = 131_072

export interface FakeLmStudioInstance {
  id: string
  model: string
  contextLength: number
  loadedBy: 'seed' | 'load' | 'jit'
}

export interface FakeLmStudioRequest {
  method: string
  path: string
  body: unknown
  servedBy?: string
  status: number
}

export interface FakeLmStudioOptions {
  models?: readonly string[]
  loaded?: ReadonlyArray<{ model: string; contextLength: number }>
  memoryBytes?: number
  defaultContext?: number
  onRequest?: (entry: FakeLmStudioRequest) => void
}

export interface FakeLmStudioState {
  instances: FakeLmStudioInstance[]
  requests: FakeLmStudioRequest[]
}

export interface FakeLmStudio {
  handle(method: string, path: string, rawBody: string, response: ServerResponse): void
  state: FakeLmStudioState
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function parseBody(raw: string): unknown {
  if (raw.trim() === '') return undefined
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

export function fakeLmStudioInstanceBytes(contextLength: number): number {
  return FAKE_LMSTUDIO_WEIGHTS_BYTES + contextLength * FAKE_LMSTUDIO_BYTES_PER_TOKEN
}

export function createFakeLmStudio(options: FakeLmStudioOptions = {}): FakeLmStudio {
  const models = options.models ?? [FAKE_LMSTUDIO_MODEL]
  const defaultContext = options.defaultContext ?? FAKE_LMSTUDIO_DEFAULT_CONTEXT
  const state: FakeLmStudioState = { instances: [], requests: [] }

  const nextInstanceId = (model: string): string => {
    const taken = new Set(state.instances.map(instance => instance.id))
    if (!taken.has(model)) return model
    for (let n = 2; ; n++) if (!taken.has(`${model}:${n}`)) return `${model}:${n}`
  }
  const place = (model: string, contextLength: number, loadedBy: FakeLmStudioInstance['loadedBy']): FakeLmStudioInstance | undefined => {
    const used = state.instances.reduce((sum, instance) => sum + fakeLmStudioInstanceBytes(instance.contextLength), 0)
    if (options.memoryBytes !== undefined && used + fakeLmStudioInstanceBytes(contextLength) > options.memoryBytes) return undefined
    const instance = { id: nextInstanceId(model), model, contextLength, loadedBy }
    state.instances.push(instance)
    return instance
  }
  for (const seed of options.loaded ?? []) place(seed.model, seed.contextLength, 'seed')

  const modelRow = (key: string): Record<string, unknown> => ({
    type: 'llm',
    publisher: key.split('/')[0] ?? 'fixture',
    key,
    display_name: key.split('/').at(-1) ?? key,
    architecture: 'qwen35',
    quantization: { name: 'Q4_K_M', bits_per_weight: 4 },
    size_bytes: FAKE_LMSTUDIO_WEIGHTS_BYTES,
    params_string: '9B',
    loaded_instances: state.instances.filter(instance => instance.model === key).map(instance => ({ id: instance.id, config: { context_length: instance.contextLength, eval_batch_size: 512, parallel: 4, flash_attention: true, offload_kv_cache_to_gpu: true } })),
    max_context_length: FAKE_LMSTUDIO_TRAINED_CONTEXT,
    format: 'gguf',
    capabilities: { vision: false, trained_for_tool_use: true },
    description: null,
  })

  function handle(method: string, path: string, rawBody: string, response: ServerResponse): void {
    const parsed = parseBody(rawBody)
    const body = rec(parsed)
    const entry: FakeLmStudioRequest = { method, path, body: parsed, status: 200 }
    const note = (): void => {
      state.requests.push(entry)
      options.onRequest?.(entry)
    }
    const json = (status: number, answer: unknown): void => {
      entry.status = status
      note()
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(answer))
    }
    const refuse = (status: number, type: string, message: string): void => json(status, { error: { message, type, param: null, code: null } })
    const route = `${method} ${path}`

    if (route === 'GET /api/v1/models') return json(200, { models: models.map(modelRow) })
    if (route === 'GET /v1/models') return json(200, { object: 'list', data: models.map(key => ({ id: key, object: 'model', owned_by: 'organization_owner' })) })
    if (method === 'POST' && body === undefined) return refuse(400, 'invalid_request', 'the request body is not a JSON object')

    if (route === 'POST /api/v1/models/load') {
      const key = typeof body!.model === 'string' ? body!.model : ''
      if (!models.includes(key)) return refuse(404, 'model_not_found', `Model ${key} not found`)
      const contextLength = typeof body!.context_length === 'number' ? body!.context_length : defaultContext
      const instance = place(key, contextLength, 'load')
      if (instance === undefined) return refuse(500, 'model_load_failed', `Failed to load model ${key}: insufficient system resources for a ${contextLength}-token context`)
      entry.servedBy = instance.id
      return json(200, { type: 'llm', instance_id: instance.id, load_time_seconds: 0.01, status: 'loaded' })
    }
    if (route === 'POST /api/v1/models/unload') {
      const id = typeof body!.instance_id === 'string' ? body!.instance_id : ''
      const at = state.instances.findIndex(instance => instance.id === id)
      if (at < 0) return refuse(404, 'model_not_found', `No loaded instance ${id}`)
      state.instances.splice(at, 1)
      entry.servedBy = id
      return json(200, { instance_id: id })
    }
    if (route === 'POST /v1/chat/completions') {
      const asked = typeof body!.model === 'string' ? body!.model : ''
      const instance = state.instances.find(row => row.id === asked) ?? state.instances.find(row => row.model === asked) ?? (models.includes(asked) ? place(asked, defaultContext, 'jit') : undefined)
      if (instance === undefined) return refuse(404, 'model_not_found', `Model ${asked} is not loaded`)
      entry.servedBy = instance.id
      note()
      const chunk = (delta: Record<string, unknown>, finish: string | null, extra: Record<string, unknown> = {}): string =>
        `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: asked, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.write(chunk({ role: 'assistant', content: FAKE_LMSTUDIO_REPLY }, null))
      response.write(chunk({}, 'stop', { usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 } }))
      response.end('data: [DONE]\n\n')
      return
    }
    refuse(404, 'not_found', `Unexpected endpoint or method. (${method} ${path})`)
  }

  return { handle, state }
}

export function serveFakeLmStudio(fixture: FakeLmStudio, port = 0, host = '127.0.0.1'): Promise<{ server: Server; port: number; root: string }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk as Buffer))
    request.on('end', () => fixture.handle((request.method ?? 'GET').toUpperCase(), (request.url ?? '/').split('?')[0] ?? '/', Buffer.concat(chunks).toString('utf8'), response))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const address = server.address()
      const bound = typeof address === 'object' && address !== null ? address.port : port
      resolve({ server, port: bound, root: `http://${host}:${bound}` })
    })
  })
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(name)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const log = flag('--log')
  const loaded = argv.flatMap((arg, at) => (arg === '--loaded' ? [argv[at + 1] ?? ''] : [])).map(spec => {
    const [model, context] = spec.split('@')
    return { model: model ?? '', contextLength: Number(context ?? FAKE_LMSTUDIO_DEFAULT_CONTEXT) }
  })
  const memory = flag('--memory-bytes')
  const fixture = createFakeLmStudio({
    loaded,
    ...(memory !== undefined ? { memoryBytes: Number(memory) } : {}),
    onRequest: entry => {
      if (log !== undefined) appendFileSync(log, `${JSON.stringify({ ...entry, instances: fixture.state.instances.map(instance => `${instance.id}@${instance.contextLength}`) })}\n`)
    },
  })
  const bound = await serveFakeLmStudio(fixture, Number(flag('--port') ?? 0))
  console.log(bound.root)
}

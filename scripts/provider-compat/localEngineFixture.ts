export interface EngineFixtureRow {
  role: string
  content?: unknown
  reasoning_content?: unknown
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>
  tool_call_id?: string
}

export interface EngineFixtureReply {
  reasoning?: string
  text?: string
  call?: { name: string; arguments: Record<string, unknown> }
}

export interface LocalEngineFixture {
  root: string
  model: string
  requests: EngineFixtureRow[][]
  reply(next: EngineFixtureReply): void
  holdNext(ms: number): void
  stop(): void
}

const words = (text: string): number => (text.match(/[A-Za-z0-9_]+|[^A-Za-z0-9_\s]/g) ?? []).length

export function startLocalEngineFixture(options: { model: string; window?: number }): LocalEngineFixture {
  const window = options.window ?? 65536
  const requests: EngineFixtureRow[][] = []
  const replies: EngineFixtureReply[] = []
  let calls = 0
  let nextHoldMs = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request) {
      const path = new URL(request.url).pathname
      if (path === '/health') return Response.json({ status: 'ok', model: options.model, memory: { active: 1024 }, version: '1.0.0', backend: 'cpu', device: 'a fixture', served_by: 'mercury-llamacpp' })
      if (path === '/v1/models') return Response.json({ object: 'list', data: [{ id: options.model, object: 'model', owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: window, reasoning: { default_enabled: true, supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none'] } }] })
      if (path !== '/v1/chat/completions') return new Response('{}', { status: 404 })
      const body = JSON.parse(await request.text()) as { messages?: EngineFixtureRow[] }
      const rows = body.messages ?? []
      requests.push(rows)
      const next = replies.shift() ?? { text: 'done' }
      const holdMs = nextHoldMs
      nextHoldMs = 0
      if (holdMs > 0) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, holdMs)
          request.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            resolve()
          }, { once: true })
        })
      }
      if (request.signal.aborted) return new Response('', { status: 499 })
      const chunk = (delta: Record<string, unknown>, finish: string | null = null): string => `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: options.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      const prompt = rows.reduce((sum, row) => sum + words(typeof row.content === 'string' ? row.content : JSON.stringify(row.content ?? '')), 0)
      const reasoning = words(next.reasoning ?? '')
      const completion = reasoning + words(next.text ?? '') + (next.call === undefined ? 0 : words(JSON.stringify(next.call.arguments)))
      const stream = [
        chunk({ role: 'assistant' }),
        ...(next.reasoning !== undefined ? [chunk({ reasoning_content: next.reasoning })] : []),
        ...(next.text !== undefined ? [chunk({ content: next.text })] : []),
        ...(next.call !== undefined ? [chunk({ tool_calls: [{ index: 0, id: `call_${String(++calls).padStart(24, '0')}`, type: 'function', function: { name: next.call.name, arguments: JSON.stringify(next.call.arguments) } }] })] : []),
        chunk({}, next.call !== undefined ? 'tool_calls' : 'stop'),
        `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: options.model, choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: reasoning } } })}\n\n`,
        'data: [DONE]\n\n',
      ]
      return new Response(stream.join(''), { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  return {
    root: `http://127.0.0.1:${server.port}`,
    model: options.model,
    requests,
    reply: next => {
      replies.push(next)
    },
    holdNext: ms => {
      nextHoldMs = ms
    },
    stop: () => {
      server.stop(true)
    },
  }
}

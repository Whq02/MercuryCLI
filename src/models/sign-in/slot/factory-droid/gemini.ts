import type { Message } from '../../../../engine/message-shapes/message.js'
import { streamGeminiContent } from '../../../roads/gemini/geminiClient.js'
import { codeAssistSchema } from '../../../roads/gemini/geminiCodec.js'
import type { CompatStreamEvent, CompatStreamOptions } from '../../../roads/openaicompat/compatChatClient.js'
import type { SignInIo } from '../signIn.js'
import { DROID, routingHeaders, sessionOf, upstreamOf, type InferenceRegion } from './turn.js'

type Row = Record<string, unknown>

const LEVELS: Readonly<Record<string, string>> = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH' }

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(record) : []
}

function droidBody(text: string, model: string, effort: unknown): string {
  const body = record(JSON.parse(text))
  const said = rows(record(body.systemInstruction).parts).flatMap(part => (typeof part.text === 'string' ? [part.text] : []))
  const { maxOutputTokens: _omitted, thinkingConfig: _replaced, ...generation } = record(body.generationConfig)
  const tools = rows(body.tools).map(tool => ({ functionDeclarations: rows(tool.functionDeclarations).map(({ parametersJsonSchema, ...declared }) => ({ ...declared, parameters: codeAssistSchema(parametersJsonSchema) })) }))
  return JSON.stringify({
    model,
    ...body,
    systemInstruction: { parts: [{ text: [DROID, ...said].join('\n') }] },
    generationConfig: { temperature: 1, topP: 0.95, topK: 64, ...generation, thinkingConfig: { includeThoughts: true, thinkingLevel: (typeof effort === 'string' ? LEVELS[effort] : undefined) ?? 'HIGH' } },
    ...(tools.length > 0 ? { tools } : {}),
  })
}

export async function* droidGemini(options: CompatStreamOptions, messages: readonly Message[], io: SignInIo, at: { api: string; region: InferenceRegion; headers: Readonly<Record<string, string>> }): AsyncGenerator<CompatStreamEvent> {
  const model = options.request.model
  let upstream: string
  try {
    upstream = upstreamOf(model, at.region)
  } catch (error) {
    yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'factory-region', message: error instanceof Error ? error.message : String(error), retryable: false } }
    return
  }
  const session = await sessionOf(options.request.extra?.prompt_cache_key)
  const answered = messages.some(message => message.type === 'assistant')
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    for (const [name, value] of Object.entries({ ...at.headers, ...routingHeaders(upstream, session, answered) })) headers.set(name, value)
    return io.fetch(input, { ...init, headers, ...(typeof init?.body === 'string' ? { body: droidBody(init.body, model, options.request.extra?.reasoning_effort) } : {}) })
  }) as typeof fetch
  yield* streamGeminiContent({ ...options, url: `${at.api}/api/llm/g/v1/generate`, messages, fetchImpl: send, fetchOwnsRedirects: true, onTurn: () => undefined })
}

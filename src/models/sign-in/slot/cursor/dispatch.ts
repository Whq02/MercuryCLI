import type { CompatCompletedToolCall, CompatStreamEvent, CompatUsage } from '../../../roads/openaicompat/compatChatClient.js'
import { decodeValue, fields, join, message, numberOf, one, ProtoError, text, textOf, uint, type Field, type Json } from './proto.js'

const HANDOFF = 'Tool call received and handed off to the external client for execution. Do not retry or call it again; end the turn. The result will be provided in the next request.'
const NOT_SERVED = 'not implemented by this client'
const EXEC_ENVELOPE: ReadonlySet<number> = new Set([1, 15, 19, 55])

interface Call {
  index: number
  id: string
  name: string
  streamed: string
  args?: { [key: string]: Json }
}

export interface Turn {
  write(clientMessage: Uint8Array): void
  context: Uint8Array
  blobs: Map<string, Uint8Array>
}

function object(value: Json | undefined): { [key: string]: Json } | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
}

function parsed(raw: string): Json | undefined {
  try {
    return JSON.parse(raw) as Json
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

function argValue(data: Uint8Array): Json {
  let value: Json
  try {
    value = decodeValue(data)
  } catch (error) {
    if (!(error instanceof ProtoError || error instanceof TypeError)) throw error
    const words = new TextDecoder().decode(data)
    return parsed(words.trim()) ?? words
  }
  if (typeof value !== 'string') return value
  const first = value.trimStart()[0]
  return first === '{' || first === '[' || first === '"' ? (parsed(value.trim()) ?? value) : value
}

function argsOf(mcpArgs: Uint8Array): { [key: string]: Json } {
  const args: { [key: string]: Json } = {}
  for (const entry of fields(mcpArgs).filter(field => field.no === 2 && field.wire === 2)) args[textOf(one(entry.data, 1))] = argValue(one(entry.data, 2)?.data ?? new Uint8Array(0))
  return args
}

function merged(streamed: { [key: string]: Json } | undefined, completion: { [key: string]: Json }): { [key: string]: Json } {
  const out: { [key: string]: Json } = { ...streamed }
  for (const [key, value] of Object.entries(completion)) {
    const before = out[key]
    if (typeof value === 'string' && before !== null && typeof before === 'object') continue
    out[key] = value
  }
  return out
}

export function serverReader(turn: Turn) {
  const calls = new Map<string, Call>()
  const byEnvelope = new Map<string, Call>()
  const serverBlobs = new Map<string, Uint8Array>()
  let checkpoint: Uint8Array | undefined
  let usage: CompatUsage | undefined
  let counted = 0
  let visible = false
  let ended = false

  const open = (envelope: string, toolCall: Uint8Array | undefined, out: CompatStreamEvent[]): Call | undefined => {
    const known = envelope === '' ? undefined : byEnvelope.get(envelope)
    if (known !== undefined) return known
    const mcp = toolCall === undefined ? undefined : one(toolCall, 15)
    if (mcp === undefined || toolCall === undefined) return undefined
    const args = one(mcp.data, 1)?.data ?? new Uint8Array(0)
    const id = textOf(one(args, 3)) || textOf(one(toolCall, 57)) || envelope || crypto.randomUUID()
    const call = calls.get(id) ?? { index: calls.size, id, name: textOf(one(args, 5)) || textOf(one(args, 1)), streamed: '' }
    if (envelope !== '') byEnvelope.set(envelope, call)
    if (!calls.has(id)) {
      calls.set(id, call)
      visible = true
      out.push({ type: 'tool-call-fragment', index: call.index, id, name: call.name, argumentsFragment: '' })
    }
    return call
  }

  const interaction = (update: Uint8Array, out: CompatStreamEvent[]): void => {
    for (const field of fields(update)) {
      if (field.no === 1) {
        const words = textOf(one(field.data, 1))
        if (words !== '') {
          visible = true
          out.push({ type: 'text-delta', text: words })
        }
      } else if (field.no === 4) {
        const words = textOf(one(field.data, 1))
        if (words !== '') {
          visible = true
          out.push({ type: 'reasoning-delta', text: words })
        }
      } else if (field.no === 2 || field.no === 3 || field.no === 7) {
        const call = open(textOf(one(field.data, 1)), one(field.data, 2)?.data, out)
        if (call === undefined) continue
        if (field.no === 7) {
          const snapshot = textOf(one(field.data, 3))
          const chunk = snapshot.startsWith(call.streamed) ? snapshot.slice(call.streamed.length) : snapshot
          if (chunk === '') continue
          call.streamed += chunk
          out.push({ type: 'tool-call-fragment', index: call.index, id: call.id, name: call.name, argumentsFragment: chunk })
        } else if (field.no === 3) {
          const args = one(one(one(field.data, 2)?.data ?? new Uint8Array(0), 15)?.data ?? new Uint8Array(0), 1)?.data
          if (args !== undefined) call.args = merged(call.args ?? object(parsed(call.streamed)), argsOf(args))
        }
      } else if (field.no === 8) counted += numberOf(one(field.data, 1))
      else if (field.no === 14) {
        const count = (no: number): number => numberOf(one(field.data, no))
        usage = { inputTokens: count(1), outputTokens: count(2) || counted, cachedInputTokens: count(3), cacheWriteInputTokens: count(4) }
      }
    }
  }

  const exec = (request: Uint8Array, out: CompatStreamEvent[]): void => {
    const id = numberOf(one(request, 1))
    const execId = textOf(one(request, 15))
    const reply = (no: number, body: Uint8Array): void => turn.write(message(2, join(uint(1, id), text(15, execId), message(no, body))))
    const asked = fields(request).find(field => !EXEC_ENVELOPE.has(field.no) && field.wire === 2)
    if (asked?.no === 10) return reply(10, message(1, message(1, turn.context)))
    if (asked?.no === 11) {
      const call = open('', message(15, message(1, asked.data)), out)
      if (call !== undefined) call.args = merged(call.args ?? object(parsed(call.streamed)), argsOf(asked.data))
      return reply(11, message(1, message(1, message(1, text(1, HANDOFF)))))
    }
    turn.write(message(5, message(2, join(uint(1, id), text(2, `this kind of step is ${NOT_SERVED}`), text(4, 'unknown_exec_variant')))))
    turn.write(message(5, message(1, uint(1, id))))
  }

  const kv = (request: Uint8Array): void => {
    const id = uint(1, numberOf(one(request, 1)))
    const get = one(request, 2)
    const set = one(request, 3)
    if (get !== undefined) {
      const blob = turn.blobs.get(Buffer.from(one(get.data, 1)?.data ?? new Uint8Array(0)).toString('hex'))
      turn.write(message(3, join(id, message(2, blob === undefined ? new Uint8Array(0) : message(1, blob)))))
    } else if (set !== undefined) {
      const key = Buffer.from(one(set.data, 1)?.data ?? new Uint8Array(0)).toString('hex')
      const data = Uint8Array.from(one(set.data, 2)?.data ?? new Uint8Array(0))
      turn.blobs.set(key, data)
      serverBlobs.set(key, data)
      turn.write(message(3, join(id, message(3, new Uint8Array(0)))))
    }
  }

  const query = (asked: Uint8Array): void => {
    const id = uint(1, numberOf(one(asked, 1)))
    const kind = fields(asked).find((field: Field) => field.no !== 1 && field.wire === 2)?.no
    if (kind === undefined || kind === 8) return
    const answer =
      kind === 3 ? message(1, message(3, text(1, `Interactive questions are ${NOT_SERVED}`)))
      : kind === 4 ? message(2, text(1, `Mode switches are ${NOT_SERVED}`))
      : kind === 7 ? message(1, message(2, text(1, `Plan files are ${NOT_SERVED}`)))
      : message(1, new Uint8Array(0))
    turn.write(message(6, join(id, message(kind, answer))))
  }

  return {
    read(payload: Uint8Array): CompatStreamEvent[] {
      const out: CompatStreamEvent[] = []
      for (const field of fields(payload)) {
        if (field.no === 1) interaction(field.data, out)
        else if (field.no === 2) exec(field.data, out)
        else if (field.no === 3) checkpoint = Uint8Array.from(field.data)
        else if (field.no === 4) kv(field.data)
        else if (field.no === 7) query(field.data)
      }
      if (usage !== undefined) ended = true
      return out
    },
    visible: () => visible,
    ended: () => ended,
    usage: (): CompatUsage | undefined => usage ?? (counted > 0 ? { inputTokens: 0, outputTokens: counted, cachedInputTokens: 0, cacheWriteInputTokens: 0 } : undefined),
    checkpoint: () => checkpoint,
    serverBlobs: () => serverBlobs,
    completed: (): CompatCompletedToolCall[] =>
      [...calls.values()]
        .filter(call => call.name !== '')
        .map(call => {
          const args = call.args ?? object(parsed(call.streamed.trim() === '' ? '{}' : call.streamed))
          return args === undefined ? { index: call.index, id: call.id, name: call.name, argumentsRaw: call.streamed, malformed: true } : { index: call.index, id: call.id, name: call.name, argumentsRaw: JSON.stringify(args), arguments: args, malformed: false }
        }),
  }
}

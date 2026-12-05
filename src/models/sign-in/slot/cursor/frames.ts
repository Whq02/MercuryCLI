import type { CompatFault } from '../../../roads/openaicompat/compatChatClient.js'
import { one, ProtoError, textOf, numberOf } from './proto.js'

export const END_STREAM = 0x02
const COMPRESSED = 0x01
const HEADER = 5
const DETAILS = new Set(['aiserver.v1.ErrorDetails', 'type.googleapis.com/aiserver.v1.ErrorDetails'])
const STATUS_OF_CODE: ReadonlyMap<number, number> = new Map(
  Object.entries({
    401: [1, 2, 3, 11, 12, 18, 38, 42, 65],
    403: [4, 23, 46, 47, 48, 49, 54, 58, 64],
    404: [5, 6, 33, 39, 61],
    413: [20, 43],
    429: [7, 8, 9, 10, 14, 22, 28, 34, 35, 41, 44, 45, 50, 51],
  }).flatMap(([status, codes]) => codes.map(code => [code, Number(status)] as const)),
)
const RETRYABLE_CODES: ReadonlySet<number> = new Set([13, 25, 55, 56, 57, 59, 63])
const CONVERSATION_TOO_LONG = 43
const USER_ABORTED = 21
const PROVIDER_ERROR = 57
const STATUS_OF_CONNECT: Readonly<Record<string, number>> = {
  canceled: 499,
  unknown: 500,
  invalid_argument: 400,
  deadline_exceeded: 504,
  not_found: 404,
  already_exists: 409,
  permission_denied: 403,
  resource_exhausted: 429,
  failed_precondition: 400,
  aborted: 409,
  out_of_range: 400,
  unimplemented: 501,
  internal: 500,
  unavailable: 503,
  data_loss: 500,
  unauthenticated: 401,
}

export interface Frame {
  flags: number
  payload: Uint8Array
}

export class FrameError extends Error {}

export function framed(payload: Uint8Array, flags = 0): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(HEADER + payload.length)
  out[0] = flags
  new DataView(out.buffer).setUint32(1, payload.length, false)
  out.set(payload, HEADER)
  return out
}

export function frameReader(): { push(chunk: Uint8Array): Frame[]; pending(): boolean } {
  let held = new Uint8Array(0)
  return {
    pending: () => held.length > 0,
    push: chunk => {
      const joined = new Uint8Array(held.length + chunk.length)
      joined.set(held)
      joined.set(chunk, held.length)
      const out: Frame[] = []
      let at = 0
      while (joined.length - at >= HEADER) {
        const length = new DataView(joined.buffer, joined.byteOffset + at + 1, 4).getUint32(0, false)
        if (joined.length - at - HEADER < length) break
        const flags = joined[at]!
        if ((flags & COMPRESSED) !== 0) throw new FrameError('Cursor sent a compressed frame, which this client did not ask for')
        out.push({ flags, payload: joined.slice(at + HEADER, at + HEADER + length) })
        at += HEADER + length
      }
      held = joined.slice(at)
      return out
    },
  }
}

export function unframed(data: Uint8Array): Uint8Array {
  if (data.length < HEADER) return data
  const length = new DataView(data.buffer, data.byteOffset + 1, 4).getUint32(0, false)
  return data.length >= HEADER + length && (data[0]! & (COMPRESSED | END_STREAM)) === 0 ? data.subarray(HEADER, HEADER + length) : data
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function details(error: Record<string, unknown>): { code: number; title: string; detail: string; retryable?: boolean } | undefined {
  for (const entry of Array.isArray(error.details) ? error.details : []) {
    const detail = record(entry)
    if (detail === undefined || !DETAILS.has(String(detail.type)) || typeof detail.value !== 'string' || detail.value === '') continue
    try {
      const bytes = Uint8Array.from(Buffer.from(detail.value, 'base64'))
      const custom = one(bytes, 2)?.data ?? new Uint8Array(0)
      const retryable = one(custom, 4)
      return { code: numberOf(one(bytes, 1)), title: textOf(one(custom, 1)).trim(), detail: textOf(one(custom, 2)).trim(), ...(retryable !== undefined ? { retryable: retryable.int !== 0n } : {}) }
    } catch (failure) {
      if (!(failure instanceof ProtoError || failure instanceof TypeError)) throw failure
    }
  }
  return undefined
}

export function connectFault(error: Record<string, unknown>, httpStatus: number | undefined, inStream: boolean): CompatFault {
  const where = inStream ? { inStream: true as const } : {}
  const structured = details(error)
  if (structured !== undefined) {
    const words = [structured.title, structured.detail].filter(Boolean).join(': ') || `error ${structured.code}`
    const message = `Cursor refused the turn (${structured.code}): ${words}`
    if (structured.code === USER_ABORTED) return { kind: 'cancelled', code: 'cancelled', message, retryable: false, ...where }
    if (structured.code === CONVERSATION_TOO_LONG) return { kind: 'api-error', code: 'context_length_exceeded', message, retryable: false, status: 413, ...where }
    const retryable = structured.retryable ?? RETRYABLE_CODES.has(structured.code)
    const status = STATUS_OF_CODE.get(structured.code) ?? (retryable ? 503 : 400)
    return { kind: 'api-error', code: structured.code === PROVIDER_ERROR ? 'conversation-rejected' : `cursor-${structured.code}`, message, retryable: retryable || status === 429, status, ...where }
  }
  const code = typeof error.code === 'string' && error.code !== '' ? error.code : 'unknown'
  const status = STATUS_OF_CONNECT[code] ?? httpStatus ?? 500
  const message = `Cursor answered ${code}${typeof error.message === 'string' && error.message !== '' ? `: ${error.message}` : ''}`
  return { kind: 'api-error', code: code === 'resource_exhausted' ? 'conversation-rejected' : `connect-${code}`, message, retryable: status === 429 || status === 503 || status === 504, status, ...where }
}

export function endStreamFault(payload: Uint8Array): CompatFault | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { kind: 'truncated-stream', code: 'damaged-end', message: 'Cursor ended the stream with an end frame that is not JSON', retryable: false, inStream: true }
  }
  const error = record(record(parsed)?.error)
  return error === undefined ? undefined : connectFault(error, undefined, true)
}

export async function httpFault(response: Response): Promise<CompatFault> {
  const body = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    parsed = undefined
  }
  const error = record(parsed)
  const nested = record(error?.error)
  if (error !== undefined && (typeof error.code === 'string' || Array.isArray(error.details))) return connectFault(error, response.status, false)
  const said = typeof nested?.message === 'string' ? nested.message : body.trim().slice(0, 300)
  return {
    kind: 'http-error',
    code: `http-${response.status}`,
    message: `Cursor answered HTTP ${response.status}${said !== '' ? `: ${said}` : ''}`,
    retryable: response.status === 408 || response.status === 429 || response.status >= 500,
    status: response.status,
  }
}

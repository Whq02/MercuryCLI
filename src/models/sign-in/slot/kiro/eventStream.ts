import { crc32 } from 'node:zlib'
import { passedOver } from '../../../../platform/errors/passedOver.js'

export interface Frame {
  headers: Record<string, string>
  payload: Uint8Array
}

export class FrameError extends Error {
  constructor(
    message: string,
    readonly truncated = false,
  ) {
    super(`Kiro's event stream is damaged: ${message}`)
  }
}

const PRELUDE = 8
const HEADERS_AT = 12
const SMALLEST = 16
const LARGEST = 24 * 1024 * 1024
const LARGEST_HEADERS = 128 * 1024
const TEXT = new TextDecoder()

function declaredLength(prelude: Uint8Array): number {
  const view = new DataView(prelude.buffer, prelude.byteOffset, HEADERS_AT)
  if ((crc32(prelude.subarray(0, PRELUDE)) >>> 0) !== view.getUint32(PRELUDE)) throw new FrameError('a frame prelude fails its checksum')
  const total = view.getUint32(0)
  const headers = view.getUint32(4)
  if (total < SMALLEST || total > LARGEST) throw new FrameError(`a frame claims ${total} bytes`)
  if (headers > LARGEST_HEADERS || headers > total - SMALLEST) throw new FrameError(`a frame claims ${headers} bytes of headers`)
  return total
}

function bigValue(bytes: Uint8Array): bigint {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  return bytes.length === 8 && (bytes[0]! & 0x80) !== 0 ? value - (1n << 64n) : value
}

function headersOf(block: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {}
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength)
  const need = (at: number, length: number): void => {
    if (at + length > block.length) throw new FrameError('a header runs past its block')
  }
  let at = 0
  while (at < block.length) {
    const nameLength = view.getUint8(at)
    at += 1
    need(at, nameLength + 1)
    const name = TEXT.decode(block.subarray(at, at + nameLength))
    at += nameLength
    const type = view.getUint8(at)
    at += 1
    const width = [0, 0, 1, 2, 4, 8, -1, -1, 8, 16][type]
    if (width === undefined) throw new FrameError(`a header has the unknown type ${type}`)
    if (width === -1) {
      need(at, 2)
      const length = view.getUint16(at)
      at += 2
      need(at, length)
      const bytes = block.subarray(at, at + length)
      out[name] = type === 7 ? TEXT.decode(bytes) : Buffer.from(bytes).toString('base64')
      at += length
      continue
    }
    need(at, width)
    if (type === 0 || type === 1) out[name] = type === 0 ? 'true' : 'false'
    else if (type === 2) out[name] = String(view.getInt8(at))
    else if (type === 3) out[name] = String(view.getInt16(at))
    else if (type === 4) out[name] = String(view.getInt32(at))
    else if (type === 5) out[name] = bigValue(block.subarray(at, at + 8)).toString()
    else if (type === 8) {
      const date = new Date(Number(bigValue(block.subarray(at, at + 8))))
      if (Number.isNaN(date.getTime())) throw new FrameError(`the header ${name} holds a time out of range`)
      out[name] = date.toISOString()
    } else {
      const hex = Buffer.from(block.subarray(at, at + 16)).toString('hex')
      out[name] = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
    at += width
  }
  return out
}

function frameOf(bytes: Uint8Array): Frame {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const total = bytes.length
  if ((crc32(bytes.subarray(0, total - 4)) >>> 0) !== view.getUint32(total - 4)) throw new FrameError('a frame fails its checksum')
  const headers = view.getUint32(4)
  return { headers: headersOf(bytes.subarray(HEADERS_AT, HEADERS_AT + headers)), payload: bytes.subarray(HEADERS_AT + headers, total - 4) }
}

export async function* frames(source: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<Frame> {
  const reader = source.getReader()
  const stop = (): void => void reader.cancel().catch(passedOver)
  if (signal?.aborted === true) stop()
  else signal?.addEventListener('abort', stop, { once: true })
  const prelude = new Uint8Array(HEADERS_AT)
  let preludeFilled = 0
  let pending: Uint8Array | undefined
  let pendingFilled = 0
  let completed = false
  try {
    while (true) {
      const { value: chunk, done } = await reader.read()
      if (done) break
      let offset = 0
      while (offset < chunk.length) {
        if (pending !== undefined) {
          const taken = Math.min(pending.length - pendingFilled, chunk.length - offset)
          pending.set(chunk.subarray(offset, offset + taken), pendingFilled)
          pendingFilled += taken
          offset += taken
          if (pendingFilled < pending.length) break
          const whole = pending
          pending = undefined
          yield frameOf(whole)
          continue
        }
        const available = chunk.length - offset
        if (preludeFilled > 0 || available < HEADERS_AT) {
          const taken = Math.min(HEADERS_AT - preludeFilled, available)
          prelude.set(chunk.subarray(offset, offset + taken), preludeFilled)
          preludeFilled += taken
          offset += taken
          if (preludeFilled < HEADERS_AT) break
          preludeFilled = 0
          pending = new Uint8Array(declaredLength(prelude))
          pending.set(prelude)
          pendingFilled = HEADERS_AT
          continue
        }
        const total = declaredLength(chunk.subarray(offset, offset + HEADERS_AT))
        if (available >= total) {
          yield frameOf(chunk.subarray(offset, offset + total))
          offset += total
          continue
        }
        pending = new Uint8Array(total)
        pendingFilled = 0
      }
    }
    if (pending !== undefined || preludeFilled > 0) throw new FrameError('the reply ended inside a frame', true)
    completed = true
  } finally {
    signal?.removeEventListener('abort', stop)
    if (!completed) await reader.cancel().catch(passedOver)
    reader.releaseLock()
  }
}

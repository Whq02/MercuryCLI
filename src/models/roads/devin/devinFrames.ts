import { gunzipSync } from 'node:zlib'
import { isRecord } from '../../../platform/primitives/isRecord.js'
import { safeParseJSON } from '../../../platform/storage/json.js'

const CONNECT_COMPRESSED = 1
const CONNECT_END_STREAM = 2
const CONNECT_HEADER_BYTES = 5
const CONNECT_FRAME_LIMIT_BYTES = 16 * 1024 * 1024

interface ConnectFrame {
  endStream: boolean
  payload: Buffer
}

export function connectFrame(payload: Uint8Array): Buffer {
  const header = Buffer.alloc(CONNECT_HEADER_BYTES)
  header.writeUInt32BE(payload.length, 1)
  return Buffer.concat([header, payload])
}

export class ConnectFrameReader {
  private tail: Buffer = Buffer.alloc(0)

  push(chunk: Uint8Array): ConnectFrame[] {
    this.tail = this.tail.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.tail, chunk])
    const frames: ConnectFrame[] = []
    while (this.tail.length >= CONNECT_HEADER_BYTES) {
      const flags = this.tail[0]!
      const length = this.tail.readUInt32BE(1)
      if (length > CONNECT_FRAME_LIMIT_BYTES) throw new Error(`a Connect frame announces ${length} bytes, past the ${CONNECT_FRAME_LIMIT_BYTES}-byte limit`)
      const end = CONNECT_HEADER_BYTES + length
      if (this.tail.length < end) break
      const body = this.tail.subarray(CONNECT_HEADER_BYTES, end)
      frames.push({ endStream: (flags & CONNECT_END_STREAM) !== 0, payload: (flags & CONNECT_COMPRESSED) !== 0 ? gunzipSync(body) : body })
      this.tail = this.tail.subarray(end)
    }
    return frames
  }
}

export interface ConnectError {
  code: string
  message: string
  coded: boolean
}

function connectErrorOf(value: unknown): ConnectError | undefined {
  if (!isRecord(value)) return undefined
  const code = typeof value.code === 'string' ? value.code : ''
  const message = typeof value.message === 'string' ? value.message : ''
  return code === '' && message === '' ? undefined : { code: code || 'unknown', message, coded: code !== '' }
}

export function connectStreamError(payload: Uint8Array): ConnectError | undefined {
  const trailer = safeParseJSON(Buffer.from(payload).toString('utf8'), false)
  return isRecord(trailer) ? connectErrorOf(trailer.error) : undefined
}

export function connectUnaryError(body: string): ConnectError | undefined {
  const parsed = safeParseJSON(body, false)
  return connectErrorOf(isRecord(parsed) && isRecord(parsed.error) ? parsed.error : parsed)
}

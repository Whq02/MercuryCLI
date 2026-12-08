
import type { Writable } from 'node:stream'

export type JsonRpcId = number | string | null

export interface JsonRpcMessage {
  jsonrpc: '2.0'
  id?: JsonRpcId
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export const RPC_PARSE_ERROR = -32700
export const RPC_METHOD_NOT_FOUND = -32601
export const RPC_INTERNAL_ERROR = -32603
export const RPC_SERVER_NOT_INITIALIZED = -32002

export function createFrameWriter(output: Writable): (msg: JsonRpcMessage) => void {
  return msg => {
    const body = Buffer.from(JSON.stringify(msg), 'utf8')
    output.write(`Content-Length: ${body.length}\r\n\r\n`)
    output.write(body)
  }
}

const MAX_HEADER_BYTES = 16 * 1024
const MAX_BODY_BYTES = 64 * 1024 * 1024
const HEADER_END = '\r\n\r\n'

export function createFrameReader(
  onMessage: (msg: JsonRpcMessage) => void,
  onProtocolError: (err: Error) => void,
): (chunk: Buffer) => void {
  let queue: Buffer[] = []
  let queued = 0
  let expected: number | null = null

  const take = (count: number): Buffer => {
    const parts: Buffer[] = []
    let need = count
    while (need > 0) {
      const head = queue[0]!
      if (head.length <= need) {
        parts.push(head)
        queue.shift()
        need -= head.length
      } else {
        parts.push(head.subarray(0, need))
        queue[0] = head.subarray(need)
        need = 0
      }
    }
    queued -= count
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts, count)
  }
  const refuse = (message: string): void => {
    onProtocolError(new Error(message))
    queue = []
    queued = 0
  }

  return chunk => {
    queue.push(chunk)
    queued += chunk.length
    for (;;) {
      if (expected === null) {
        const head = queue.length === 1 ? queue[0]! : Buffer.concat(queue, Math.min(queued, MAX_HEADER_BYTES + HEADER_END.length))
        const headerEnd = head.indexOf(HEADER_END)
        if (headerEnd === -1 || headerEnd > MAX_HEADER_BYTES) {
          if (queued >= MAX_HEADER_BYTES + HEADER_END.length) refuse(`no end of header within ${MAX_HEADER_BYTES} bytes`)
          return
        }
        const header = head.subarray(0, headerEnd).toString('ascii')
        const match = /content-length:\s*(\d+)/i.exec(header)
        if (!match || !match[1]) {
          refuse('missing Content-Length header')
          return
        }
        const length = Number(match[1])
        if (length > MAX_BODY_BYTES) {
          refuse(`Content-Length ${match[1]} is over the ${MAX_BODY_BYTES}-byte cap`)
          return
        }
        take(headerEnd + HEADER_END.length)
        expected = length
      }
      if (queued < expected) return
      const body = take(expected).toString('utf8')
      expected = null
      let parsed: JsonRpcMessage
      try {
        parsed = JSON.parse(body) as JsonRpcMessage
      } catch {
        onProtocolError(new Error('unparseable JSON-RPC body'))
        continue
      }
      try {
        onMessage(parsed)
      } catch (error) {
        onProtocolError(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }
}

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import type { CapturedRequest } from './fixtureApi.ts'

export type Picture = { readonly media_type: string; readonly data: string; readonly bytes: number; readonly sha: string }
export type PictureBlock = { readonly type: 'image'; readonly media_type: string; readonly data: string }
export type PictureSeen = { readonly request: number; readonly media: string; readonly bytes: number; readonly sha: string }
export type Clip = { readonly media_type: 'audio/wav'; readonly data: string; readonly bytes: number }

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const STORED_BLOCK = 65_535
const NEEDLE_BYTES = 192

function chunk(kind: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(kind, 4, 'latin1')
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, sum])
}

function noise(seed: number, into: Buffer): void {
  let state = seed >>> 0
  for (let at = 0; at < into.length; at++) {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    into[at] = (mixed ^ (mixed >>> 14)) & 0xff
  }
}

export function seeded(seed: number): (below: number) => number {
  const drawn = Buffer.alloc(4)
  let turn = seed
  return below => {
    noise(turn++, drawn)
    return drawn.readUInt32BE(0) % below
  }
}

const shaOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

export function pictureOf(bytes: Buffer, media_type: string): Picture {
  return { media_type, data: bytes.toString('base64'), bytes: bytes.length, sha: shaOf(bytes) }
}

const pngBytes = (width: number, height: number): number => {
  const raw = (1 + width * 3) * height
  return 8 + 25 + 12 + 2 + raw + 5 * Math.ceil(raw / STORED_BLOCK) + 4 + 12
}

export function noisePng(width: number, height: number, seed: number): Picture {
  const row = 1 + width * 3
  const raw = Buffer.alloc(row * height)
  noise(seed, raw)
  for (let line = 0; line < height; line++) raw[line * row] = 0
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return pictureOf(Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]), 'image/png')
}

export function largestNoisePng(bytes: number, side: number, seed: number): Picture {
  let width = Math.min(side, Math.floor(Math.sqrt(bytes / 3)))
  while (width > 1 && pngBytes(width, width) > bytes) width--
  return noisePng(width, width, seed)
}

export function smallestNoisePngOver(bytes: number, seed: number): Picture {
  let width = Math.ceil(Math.sqrt(bytes / 3))
  while (pngBytes(width, width) <= bytes) width++
  return noisePng(width, width, seed)
}

const TINY_JPEG =
  'ffd8ffdb004300140e0f120f0d14121012171514181e32211e1c1c1e3d2c2e243249404c4b47404645505a736250556d5645466488656d777b8182814e608d978c7d96737e817cffdb0043011517171e1a1e3b21213b7c5346537c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7cffc00011080008000803011100021101031101ffc40014000100000000000000000000000000000000ffc40014100100000000000000000000000000000000ffc40014010100000000000000000000000000000002ffc40014110100000000000000000000000000000000ffda000c03010002110311003f0018bfffd9'
const TURNED_EXIF = '4578696600004d4d002a00000008000101120003000000010006000000000000'

export const tinyJpeg = (): Picture => pictureOf(Buffer.from(TINY_JPEG, 'hex'), 'image/jpeg')

export function jpegWithSegment(picture: Picture, marker: number, body: Buffer): Picture {
  const bytes = Buffer.from(picture.data, 'base64')
  return pictureOf(Buffer.concat([bytes.subarray(0, 2), Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body, bytes.subarray(2)]), picture.media_type)
}

export const jpegWithExif = (picture: Picture): Picture => jpegWithSegment(picture, 0xe1, Buffer.from(TURNED_EXIF, 'hex'))

export function jpegWithoutScan(picture: Picture): Picture {
  const bytes = Buffer.from(picture.data, 'base64')
  let at = 2
  while (bytes[at + 1] !== 0xda) at += 2 + bytes.readUInt16BE(at + 2)
  return pictureOf(Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff, 0xd9])]), picture.media_type)
}

export function pngWithChunk(picture: Picture, kind: string, body: string): Picture {
  const bytes = Buffer.from(picture.data, 'base64')
  const afterHeader = PNG_SIGNATURE.length + 25
  return pictureOf(Buffer.concat([bytes.subarray(0, afterHeader), chunk(kind, Buffer.from(body, 'latin1')), bytes.subarray(afterHeader)]), picture.media_type)
}

export function pngWithEndBody(picture: Picture, body: string): Picture {
  const bytes = Buffer.from(picture.data, 'base64')
  return pictureOf(Buffer.concat([bytes.subarray(0, bytes.length - 12), chunk('IEND', Buffer.from(body, 'latin1'))]), picture.media_type)
}

export function pngWithoutPicture(picture: Picture): Picture {
  const bytes = Buffer.from(picture.data, 'base64')
  return pictureOf(Buffer.concat([bytes.subarray(0, PNG_SIGNATURE.length + 25), bytes.subarray(bytes.length - 12)]), picture.media_type)
}

export const withBytesAfter = (picture: Picture, extra: string): Picture => pictureOf(Buffer.concat([Buffer.from(picture.data, 'base64'), Buffer.from(extra, 'latin1')]), picture.media_type)

export const gifStub = (): Picture => pictureOf(Buffer.from('4749463839610100010080000093a7c15be28d2c00000000010001000002024401003b', 'hex'), 'image/gif')

export const pictureBlock = (picture: Picture): PictureBlock => ({ type: 'image', media_type: picture.media_type, data: picture.data })

export function toneClip(seconds: number, hertz = 440): Clip {
  const rate = 16_000
  const samples = Math.round(seconds * rate)
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0, 'latin1')
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write('WAVEfmt ', 8, 'latin1')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'latin1')
  wav.writeUInt32LE(samples * 2, 40)
  for (let n = 0; n < samples; n++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hertz * n) / rate) * 12_000), 44 + n * 2)
  return { media_type: 'audio/wav', data: wav.toString('base64'), bytes: wav.length }
}

type Block = { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown }; content?: unknown }

function picturesOf(content: unknown, request: number): PictureSeen[] {
  if (!Array.isArray(content)) return []
  return (content as Block[]).flatMap(block => {
    if (block?.type === 'tool_result') return picturesOf(block.content, request)
    if (block?.type !== 'image' || block.source?.type !== 'base64' || typeof block.source.data !== 'string') return []
    const bytes = Buffer.from(block.source.data, 'base64')
    return [{ request, media: String(block.source.media_type), bytes: bytes.length, sha: shaOf(bytes) }]
  })
}

export function picturesAsked(requests: readonly CapturedRequest[]): PictureSeen[] {
  return requests.flatMap((request, n) => {
    const messages = (request.body as { messages?: Array<{ role?: unknown; content?: unknown }> } | null)?.messages
    return Array.isArray(messages) ? messages.flatMap(message => (message.role === 'user' ? picturesOf(message.content, n) : [])) : []
  })
}

export function filesHolding(root: string, payloads: ReadonlyArray<{ readonly data: string }>): string[] {
  const needles = payloads.flatMap(payload => {
    const whole = Buffer.from(payload.data, 'base64')
    if (whole.length < NEEDLE_BYTES * 2) return [whole, Buffer.from(payload.data, 'latin1')]
    return [0, Math.floor(whole.length / 6) * 3].flatMap(from => [whole.subarray(from, from + NEEDLE_BYTES), Buffer.from(payload.data.slice((from / 3) * 4, ((from + NEEDLE_BYTES) / 3) * 4), 'latin1')])
  })
  const found: string[] = []
  const stillThere = <T>(read: () => T): T | null => {
    try {
      return read()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
  const walk = (dir: string): void => {
    for (const entry of stillThere(() => readdirSync(dir, { withFileTypes: true })) ?? []) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        const held = stillThere(() => readFileSync(path))
        if (held !== null && needles.some(needle => held.includes(needle))) found.push(path.slice(root.length + 1).replaceAll('\\', '/'))
      }
    }
  }
  if (existsSync(root)) walk(root)
  return found.sort()
}

function masked(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  const length = payload.length < 126 ? Buffer.from([0x80 | payload.length]) : payload.length < 65_536 ? Buffer.from([0x80 | 126, payload.length >> 8, payload.length & 0xff]) : Buffer.concat([Buffer.from([0x80 | 127, 0, 0, 0, 0]), Buffer.alloc(4)])
  if (payload.length >= 65_536) length.writeUInt32BE(payload.length, 5)
  const mask = randomBytes(4)
  for (let at = 0; at < payload.length; at++) payload[at] = payload[at]! ^ mask[at % 4]!
  return Buffer.concat([Buffer.from([0x81]), length, mask, payload])
}

export type RawPhone = {
  readonly heard: Array<Record<string, unknown>>
  ended(): { readonly code: number; readonly reason: string } | 'cut' | null
  say(frame: Record<string, unknown>): void
  sayPart(frame: Record<string, unknown>, part: number): Promise<{ readonly written: number; readonly whole: number }>
  saySlowly(frame: Record<string, unknown>, parts: number, gapMs: number): Promise<number>
  hangUp(): void
}

export function rawPhone(origin: string, published: string, hello: Record<string, unknown>): Promise<RawPhone | null> {
  return new Promise(opened => {
    const at = new URL(origin)
    const socket = net.connect(Number(at.port), at.hostname)
    const heard: Array<Record<string, unknown>> = []
    let pending = Buffer.alloc(0)
    let upgraded = false
    let ended: { code: number; reason: string } | 'cut' | null = null
    const written = (bytes: Buffer): Promise<void> => new Promise(flushed => socket.write(bytes, () => flushed()))
    const made: RawPhone = {
      heard,
      ended: () => ended,
      say: frame => void socket.write(masked(JSON.stringify(frame))),
      async sayPart(frame, part) {
        const whole = masked(JSON.stringify(frame))
        const cut = Math.floor(whole.length * part)
        await written(whole.subarray(0, cut))
        socket.destroy()
        return { written: cut, whole: whole.length }
      },
      async saySlowly(frame, parts, gapMs) {
        const whole = masked(JSON.stringify(frame))
        const from = performance.now()
        for (let n = 0; n < parts; n++) {
          await written(whole.subarray(Math.floor((whole.length * n) / parts), Math.floor((whole.length * (n + 1)) / parts)))
          if (n < parts - 1) await new Promise(waited => setTimeout(waited, gapMs))
        }
        return Math.round(performance.now() - from)
      },
      hangUp: () => socket.destroy(),
    }
    const read = (): void => {
      for (;;) {
        if (pending.length < 2) return
        const short = pending[1]! & 0x7f
        const head = short === 126 ? 4 : short === 127 ? 10 : 2
        if (pending.length < head) return
        const length = short === 126 ? pending.readUInt16BE(2) : short === 127 ? pending.readUInt32BE(6) : short
        if (pending.length < head + length) return
        const body = pending.subarray(head, head + length)
        const kind = pending[0]! & 0x0f
        pending = pending.subarray(head + length)
        if (kind === 8) ended = { code: body.length >= 2 ? body.readUInt16BE(0) : 1005, reason: body.subarray(2).toString('utf8') }
        if (kind !== 1) continue
        heard.push(JSON.parse(body.toString('utf8')) as Record<string, unknown>)
        if (heard.length === 1) opened(made)
      }
    }
    socket.on('error', () => undefined)
    socket.on('close', () => {
      ended ??= 'cut'
      if (heard.length === 0) opened(null)
    })
    socket.on('connect', () => socket.write(`GET /door HTTP/1.1\r\nHost: ${new URL(published).host}\r\nOrigin: ${published}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`))
    socket.on('data', (data: Buffer) => {
      pending = Buffer.concat([pending, data])
      if (!upgraded) {
        const head = pending.indexOf('\r\n\r\n')
        if (head < 0) return
        if (!pending.subarray(0, head).toString('latin1').startsWith('HTTP/1.1 101')) return void socket.destroy()
        upgraded = true
        pending = pending.subarray(head + 4)
        socket.write(masked(JSON.stringify(hello)))
      }
      read()
    })
  })
}

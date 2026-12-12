import wire from './companionWire.json' with { type: 'json' }
import { isOneOf } from '../../platform/primitives/isOneOf.js'

type Wire = typeof wire
type Shape<T> = T extends readonly (infer U)[] ? Shape<U>[] : T extends string ? string : T extends number ? number : T extends boolean ? boolean : T extends object ? { [K in keyof T as K extends `${string}?` ? never : K]: Shape<T[K]> } & { [K in keyof T as K extends `${infer Name}?` ? Name : never]?: Shape<T[K]> } : never
type Messages<T> = { [K in keyof T]: { type: K } & Shape<T[K]> }[keyof T]

export type ToBar = Messages<Wire['toBar']>
export type FromBar = Messages<Wire['fromBar']>
export type CompanionLine = Shape<Wire['toBar']['lines']['items'][number]>

export const COMPANION_EDGES = ['top', 'bottom', 'left', 'right'] as const
export type CompanionEdge = (typeof COMPANION_EDGES)[number]
export interface CompanionRest {
  edge: CompanionEdge
  fraction: number
}
export const COMPANION_REST_DEFAULT: CompanionRest = { edge: 'bottom', fraction: 0.5 }

export const COMPANION_MAX_FRAME_BYTES = wire.maxFrameBytes
export const COMPANION_MAX_TEXT_BYTES = wire.maxTextBytes
export const COMPANION_MARK = wire.mark
export const COMPANION_KEY_MATCH_MS = wire.keyMatchMs

const FROM_BAR: Record<string, Record<string, unknown>> = wire.fromBar

function sameKind(sample: unknown, value: unknown): boolean {
  if (typeof sample === 'number') return typeof value === 'number' && Number.isFinite(value)
  return typeof sample === typeof value
}

export function restOf(value: { edge?: unknown; fraction?: unknown } | null | undefined): CompanionRest | null {
  if (value === null || value === undefined) return null
  if (typeof value.edge !== 'string' || !isOneOf(COMPANION_EDGES, value.edge)) return null
  if (typeof value.fraction !== 'number' || !(value.fraction >= 0 && value.fraction <= 1)) return null
  return { edge: value.edge, fraction: value.fraction }
}

export function readFromBar(line: string): FromBar | { refused: string } {
  if (Buffer.byteLength(line) > COMPANION_MAX_FRAME_BYTES) return { refused: `a frame of ${Buffer.byteLength(line)} bytes is over ${COMPANION_MAX_FRAME_BYTES}` }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return { refused: 'a frame is not JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { refused: 'a frame is not an object' }
  const frame = parsed as Record<string, unknown>
  if (frame.v !== wire.version) return { refused: `a frame speaks version ${String(frame.v)}, not ${wire.version}` }
  const type = frame.type
  const sample = typeof type === 'string' && Object.hasOwn(FROM_BAR, type) ? FROM_BAR[type]! : null
  if (sample === null) return { refused: `no message ${JSON.stringify(type)} comes from the bar` }
  const fields = Object.keys(frame).filter(key => key !== 'v' && key !== 'type')
  if (fields.length !== Object.keys(sample).length || fields.some(key => !Object.hasOwn(sample, key) || !sameKind(sample[key], frame[key]))) {
    return { refused: `${type} carries ${fields.join(', ') || 'nothing'}; it carries ${Object.keys(sample).join(', ') || 'nothing'}` }
  }
  if (type === 'send') {
    if (!Number.isSafeInteger(frame.id) || (frame.id as number) < 1) return { refused: 'send carries an id that is not a positive whole number' }
    if (Buffer.byteLength(frame.text as string) > COMPANION_MAX_TEXT_BYTES) return { refused: `send carries more than ${COMPANION_MAX_TEXT_BYTES} bytes` }
  }
  if (type === 'rest' && restOf(frame) === null) return { refused: 'rest names no edge or a fraction outside 0 to 1' }
  const { v: _version, ...message } = frame
  return message as FromBar
}

function cutToBytes(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text
  let out = ''
  let used = 0
  for (const char of text) {
    const size = Buffer.byteLength(char)
    if (used + size > bytes) break
    out += char
    used += size
  }
  return out
}

export function frameOf(message: ToBar): string {
  const fitted = message.type === 'lines' ? { ...message, items: message.items.map(item => ({ mine: item.mine, text: cutToBytes(item.text, COMPANION_MAX_TEXT_BYTES) })) } : message
  return `${JSON.stringify({ v: wire.version, ...fitted })}\n`
}

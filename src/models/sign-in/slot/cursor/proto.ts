const UTF8 = new TextEncoder()
const TEXT = new TextDecoder('utf-8', { fatal: true })

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export interface Field {
  no: number
  wire: number
  int: bigint
  data: Uint8Array
}

export class ProtoError extends Error {}

function varint(value: bigint): number[] {
  let left = BigInt.asUintN(64, value)
  const out: number[] = []
  while (left > 0x7fn) {
    out.push(Number((left & 0x7fn) | 0x80n))
    left >>= 7n
  }
  out.push(Number(left))
  return out
}

function tagged(no: number, wire: number, body: readonly number[] | Uint8Array): Uint8Array {
  const head = varint(BigInt((no << 3) | wire))
  const out = new Uint8Array(head.length + body.length)
  out.set(head)
  out.set(body, head.length)
  return out
}

export function join(...pieces: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0))
  let at = 0
  for (const piece of pieces) {
    out.set(piece, at)
    at += piece.length
  }
  return out
}

export function message(no: number, body: Uint8Array): Uint8Array {
  const length = varint(BigInt(body.length))
  return tagged(no, 2, join(Uint8Array.from(length), body))
}

export function text(no: number, value: string | undefined): Uint8Array {
  return value === undefined || value === '' ? new Uint8Array(0) : message(no, UTF8.encode(value))
}

export function bytes(no: number, value: Uint8Array): Uint8Array {
  return message(no, value)
}

export function uint(no: number, value: number | bigint): Uint8Array {
  return BigInt(value) === 0n ? new Uint8Array(0) : tagged(no, 0, varint(BigInt(value)))
}

export function flag(no: number, value: boolean | undefined): Uint8Array {
  return value === true ? tagged(no, 0, [1]) : new Uint8Array(0)
}

function double(no: number, value: number): Uint8Array {
  const body = new Uint8Array(8)
  new DataView(body.buffer).setFloat64(0, value, true)
  return tagged(no, 1, body)
}

export function raw(field: Field): Uint8Array {
  if (field.wire === 0) return tagged(field.no, 0, varint(field.int))
  if (field.wire === 2) return message(field.no, field.data)
  return tagged(field.no, field.wire, field.data)
}

export function fields(data: Uint8Array): Field[] {
  const out: Field[] = []
  let at = 0
  const read = (): bigint => {
    let value = 0n
    for (let shift = 0n; ; shift += 7n) {
      if (at >= data.length || shift > 63n) throw new ProtoError('a protobuf number runs past its message')
      const byte = data[at++]!
      value |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) return value
    }
  }
  while (at < data.length) {
    const tag = read()
    const no = Number(tag >> 3n)
    const wire = Number(tag & 7n)
    if (no === 0) throw new ProtoError('a protobuf field numbered 0')
    if (wire === 0) out.push({ no, wire, int: read(), data: new Uint8Array(0) })
    else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4
      if (at + size > data.length) throw new ProtoError('a fixed protobuf field runs past its message')
      out.push({ no, wire, int: 0n, data: data.subarray(at, at + size) })
      at += size
    } else if (wire === 2) {
      const size = Number(read())
      if (at + size > data.length) throw new ProtoError('a protobuf field runs past its message')
      out.push({ no, wire, int: 0n, data: data.subarray(at, at + size) })
      at += size
    } else throw new ProtoError(`a protobuf field of wire type ${wire}`)
  }
  return out
}

export function all(data: Uint8Array, no: number): Field[] {
  return fields(data).filter(field => field.no === no)
}

export function one(data: Uint8Array, no: number): Field | undefined {
  return all(data, no).at(-1)
}

export function textOf(field: Field | undefined): string {
  return field === undefined || field.wire !== 2 ? '' : TEXT.decode(field.data)
}

export function numberOf(field: Field | undefined): number {
  return field === undefined || field.wire !== 0 ? 0 : Number(field.int)
}

export function encodeValue(value: Json): Uint8Array {
  if (value === null) return tagged(1, 0, [0])
  if (typeof value === 'number') return double(2, value)
  if (typeof value === 'string') return message(3, UTF8.encode(value))
  if (typeof value === 'boolean') return tagged(4, 0, [value ? 1 : 0])
  if (Array.isArray(value)) return message(6, join(...value.map(item => message(1, encodeValue(item)))))
  return message(5, join(...Object.entries(value).map(([key, item]) => message(1, join(message(1, UTF8.encode(key)), message(2, encodeValue(item)))))))
}

export function decodeValue(data: Uint8Array): Json {
  let value: Json = null
  for (const field of fields(data)) {
    if (field.no === 2 && field.wire === 1) value = new DataView(field.data.buffer, field.data.byteOffset, 8).getFloat64(0, true)
    else if (field.no === 3 && field.wire === 2) value = TEXT.decode(field.data)
    else if (field.no === 4 && field.wire === 0) value = field.int !== 0n
    else if (field.no === 5 && field.wire === 2) {
      const object: { [key: string]: Json } = {}
      for (const entry of all(field.data, 1)) object[textOf(one(entry.data, 1))] = decodeValue(one(entry.data, 2)?.data ?? new Uint8Array(0))
      value = object
    } else if (field.no === 6 && field.wire === 2) value = all(field.data, 1).map(item => decodeValue(item.data))
    else if (field.no === 1) value = null
  }
  return value
}

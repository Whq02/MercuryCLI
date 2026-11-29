export type ProtoField =
  | { field: number; wire: 'varint'; value: number }
  | { field: number; wire: 'bytes' | 'fixed64' | 'fixed32'; value: Buffer }

function varint(value: number): Buffer {
  const bytes: number[] = []
  let rest = value
  while (rest >= 128) {
    bytes.push((rest % 128) | 128)
    rest = Math.floor(rest / 128)
  }
  bytes.push(rest)
  return Buffer.from(bytes)
}

function tag(field: number, wireType: number): Buffer {
  return varint(field * 8 + wireType)
}

export function protoVarint(field: number, value: number): Buffer {
  return value === 0 ? Buffer.alloc(0) : Buffer.concat([tag(field, 0), varint(value)])
}

export function protoBool(field: number, value: boolean): Buffer {
  return protoVarint(field, value ? 1 : 0)
}

export function protoDouble(field: number, value: number): Buffer {
  if (value === 0) return Buffer.alloc(0)
  const body = Buffer.alloc(8)
  body.writeDoubleLE(value, 0)
  return Buffer.concat([tag(field, 1), body])
}

export function protoMessage(field: number, body: Uint8Array): Buffer {
  return Buffer.concat([tag(field, 2), varint(body.length), body])
}

export function protoString(field: number, text: string): Buffer {
  return text === '' ? Buffer.alloc(0) : protoMessage(field, Buffer.from(text, 'utf8'))
}

export function* protoFields(bytes: Uint8Array): Generator<ProtoField> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  const readVarint = (): number => {
    let value = 0
    for (let shift = 0; shift < 70; shift += 7) {
      if (at >= buffer.length) break
      const byte = buffer[at++]!
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
    }
    throw new Error(`protobuf: a varint runs past byte ${at} of ${buffer.length}`)
  }
  const take = (length: number): Buffer => {
    if (at + length > buffer.length) throw new Error(`protobuf: a field of ${length} bytes at ${at} runs past the ${buffer.length} bytes of its message`)
    at += length
    return buffer.subarray(at - length, at)
  }
  while (at < buffer.length) {
    const key = readVarint()
    const field = Math.floor(key / 8)
    const wireType = key % 8
    if (wireType === 0) yield { field, wire: 'varint', value: readVarint() }
    else if (wireType === 1) yield { field, wire: 'fixed64', value: take(8) }
    else if (wireType === 2) yield { field, wire: 'bytes', value: take(readVarint()) }
    else if (wireType === 5) yield { field, wire: 'fixed32', value: take(4) }
    else throw new Error(`protobuf: wire type ${wireType} of field ${field} at byte ${at} is not read`)
  }
}

export function protoPackedVarints(field: number, values: readonly number[]): Buffer {
  return values.length === 0 ? Buffer.alloc(0) : protoMessage(field, Buffer.concat(values.map(varint)))
}

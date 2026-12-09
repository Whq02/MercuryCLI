import path from 'node:path'

type TarEntry = { path: string; type: string; body: Uint8Array; link: string }

function field(header: Uint8Array, start: number, length: number): string {
  let end = start
  while (end < start + length && header[end] !== 0) end++
  return new TextDecoder().decode(header.subarray(start, end))
}

function* tarEntries(buffer: Uint8Array): Generator<TarEntry> {
  const decoder = new TextDecoder()
  let offset = 0
  let extended: Record<string, string> = {}
  let longName: string | null = null
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156] ?? 48)
    const headerSize = parseInt(field(header, 124, 12).trim() || '0', 8)
    const size = type !== 'x' && type !== 'g' && type !== 'L' && extended.size !== undefined ? Number(extended.size) : headerSize
    const body = buffer.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'x' || type === 'g') {
      const records: Record<string, string> = {}
      let at = 0
      while (at < body.length) {
        let space = at
        while (space < body.length && body[space] !== 0x20) space++
        const length = Number(decoder.decode(body.subarray(at, space)))
        if (!Number.isFinite(length) || length <= 0) break
        const record = decoder.decode(body.subarray(space + 1, at + length - 1))
        const equals = record.indexOf('=')
        records[record.slice(0, equals)] = record.slice(equals + 1)
        at += length
      }
      if (type === 'x') extended = records
      continue
    }
    if (type === 'L') {
      longName = decoder.decode(body).replace(/\0+$/, '')
      continue
    }
    const prefix = field(header, 345, 155)
    const name = field(header, 0, 100)
    yield { path: extended.path ?? longName ?? (prefix === '' ? name : `${prefix}/${name}`), type, body, link: extended.linkpath ?? field(header, 157, 100) }
    extended = {}
    longName = null
  }
}

export function tarFileMembers(buffer: Uint8Array): Array<{ path: string; body: Uint8Array }> {
  const entries = [...tarEntries(buffer)]
  const bodies = new Map(entries.filter(entry => entry.type === '0').map(entry => [entry.path, entry.body]))
  const out: Array<{ path: string; body: Uint8Array }> = []
  for (const entry of entries) {
    if (entry.type === '0') out.push({ path: entry.path, body: entry.body })
    if (entry.type !== '1' && entry.type !== '2') continue
    const target = entry.type === '1' ? entry.link : path.posix.normalize(path.posix.join(path.posix.dirname(entry.path), entry.link))
    const body = bodies.get(target)
    if (body !== undefined) out.push({ path: entry.path, body })
  }
  return out
}

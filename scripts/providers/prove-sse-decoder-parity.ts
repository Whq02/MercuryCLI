#!/usr/bin/env bun
import { StringDecoder } from 'node:string_decoder'
import { SseDecoder, type SseDecodeResult } from '../../src/models/roads/sseDecoder.js'

const H = 'change SseDecoder.push or SseDecoder.flush in src/models/roads/sseDecoder.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

class ReferenceSseDecoder {
  private tail = ''
  private dataLines: string[] = []
  private eventType: string | undefined
  private readonly decoder = new StringDecoder('utf8')

  push(chunk: Buffer | string): SseDecodeResult[] {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    const out: SseDecodeResult[] = []
    let rest = this.tail + text
    for (;;) {
      const nl = rest.indexOf('\n')
      if (nl === -1) break
      const line = rest.slice(0, nl).replace(/\r$/, '')
      rest = rest.slice(nl + 1)
      this.consumeLine(line, out)
    }
    this.tail = rest
    return out
  }

  private consumeLine(line: string, out: SseDecodeResult[]): void {
    if (line === '') {
      if (this.dataLines.length > 0) {
        out.push({
          kind: 'event',
          event: {
            data: this.dataLines.join('\n'),
            ...(this.eventType !== undefined ? { event: this.eventType } : {}),
          },
        })
      }
      this.dataLines = []
      this.eventType = undefined
      return
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.dataLines.push(value)
    else if (field === 'event') this.eventType = value
  }

  flush(): SseDecodeResult[] {
    const finalText = this.decoder.end()
    const out: SseDecodeResult[] = []
    if (finalText) {
      const line = (this.tail + finalText).replace(/\r$/, '')
      this.tail = ''
      if (line !== '') this.consumeLine(line, out)
    } else if (this.tail !== '') {
      this.consumeLine(this.tail.replace(/\r$/, ''), out)
      this.tail = ''
    }
    if (this.dataLines.length > 0) {
      out.push({
        kind: 'fault',
        reason: 'dangling-event',
        preview: this.dataLines.join('\n').slice(0, 200),
      })
      this.dataLines = []
      this.eventType = undefined
    }
    return out
  }
}

function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

const WIRES: Array<[string, string]> = [
  ['plain LF events', 'data: {"a":1}\n\ndata: {"b":2}\n\n'],
  ['CRLF wire', 'event: delta\r\ndata: one\r\n\r\ndata: two\r\n\r\n'],
  ['comment + multi-data join', ': keepalive\ndata: l1\ndata: l2\nevent: ping\n\n'],
  ['empty heartbeats between events', '\n\n\ndata: x\n\n\n\n'],
  ['lone CR inside a line survives', 'data: a\rb\n\n'],
  ['field without colon + unknown fields', 'data\nid: 7\nretry: 100\ndata: tail\n\n'],
  ['unicode payload', 'data: héllo⚡🌊 → done\n\ndata: 終わり\n\n'],
  ['dangling event at EOF', 'data: {"a":1}\n\ndata: half-an-eve'],
  ['dangling with CR tail', 'data: x\n\ndata: y\r'],
  ['long line spanning many chunks', `data: ${'x'.repeat(4096)}\n\ndata: end\n\n`],
  ['a long line of no field, then events', `<html>${'x'.repeat(4096)}</html>\ndata: after\n\n`],
  ['a long comment and a long unknown field', `: ${'k'.repeat(900)}\nretry: ${'9'.repeat(900)}\ndata: kept\n\n`],
  ['a long line of no field between data lines', `data: a\n${'{"error":"x"}'.repeat(40)}\ndata: b\n\n`],
  ['lines one character off a field name', 'datax: 1\nevents: 2\ndata:x\nevent:y\n data: 3\n\n'],
  ['bare fields with CR tails', 'data\r\nevent\r\ndata\r\r\nevent\r\r\ndata\rb\n\n'],
  ['a long line of no field with CRs inside', `data: a\nxx\r\rxxxxxxxx\r\r\n\r\ndata: b\r\n\r\n`],
  ['a body that is no event stream, no newline at all', '{"error":{"message":"The model is overloaded","code":503}}'],
  ['a line of no field left open at EOF after an event', 'data: x\n\n<html><body>Bad Gateway'],
  ['a bare field left open at EOF', 'data: x\n\nevent\r'],
  ['a line of no field cut inside a multi-byte character at EOF', 'data: x\n\nnot a field ⚡'],
]

function drive(
  wire: Buffer,
  cuts: number[],
): { live: SseDecodeResult[]; ref: SseDecodeResult[] } {
  const live = new SseDecoder()
  const ref = new ReferenceSseDecoder()
  const liveOut: SseDecodeResult[] = []
  const refOut: SseDecodeResult[] = []
  let prev = 0
  for (const cut of [...cuts, wire.length]) {
    const piece = wire.subarray(prev, cut)
    prev = cut
    if (piece.length === 0) continue
    liveOut.push(...live.push(piece))
    refOut.push(...ref.push(piece))
  }
  liveOut.push(...live.flush())
  refOut.push(...ref.flush())
  return { live: liveOut, ref: refOut }
}

section('P1 · canonical wires, three deterministic fragmentations each')
for (const [label, text] of WIRES) {
  const wire = Buffer.from(text, 'utf8')
  const byteCuts = Array.from({ length: wire.length }, (_v, i) => i + 1)
  const rand = lcg(wire.length * 2654435761)
  const randomCuts = Array.from(
    new Set(
      Array.from({ length: Math.max(1, Math.floor(wire.length / 3)) }, () =>
        Math.max(1, Math.floor(rand() * wire.length)),
      ),
    ),
  ).sort((a, b) => a - b)
  let ok = true
  let detail = ''
  for (const [cutLabel, cuts] of [
    ['whole', [] as number[]],
    ['byte-at-a-time', byteCuts],
    ['seeded-random', randomCuts],
  ] as const) {
    const { live, ref } = drive(wire, cuts as number[])
    if (JSON.stringify(live) !== JSON.stringify(ref)) {
      ok = false
      detail = `${cutLabel}: live=${JSON.stringify(live).slice(0, 200)} ref=${JSON.stringify(ref).slice(0, 200)}`
      break
    }
  }
  check(`parity: ${label}`, ok, detail ? `${detail}; ${H}` : detail)
}

section('P2 · the CR/LF chunk-boundary law (a CR split from its LF)')
{
  const live = new SseDecoder()
  const ref = new ReferenceSseDecoder()
  const a = [...live.push('data: x\r'), ...live.push('\ndata: y\r\n'), ...live.push('\r\n')]
  const b = [...ref.push('data: x\r'), ...ref.push('\ndata: y\r\n'), ...ref.push('\r\n')]
  a.push(...live.flush())
  b.push(...ref.flush())
  check('split-CR parity', JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify({ a, b }).slice(0, 300)}; fix CR handling across chunk boundaries in src/models/roads/sseDecoder.ts SseDecoder.push`)
  const first = a[0] as { kind: string; event?: { data: string } }
  check('the split CR was stripped, the payload joined', first.kind === 'event' && first.event?.data === 'x\ny', `${JSON.stringify(a).slice(0, 200)}; fix CR stripping and data-line joining in src/models/roads/sseDecoder.ts SseDecoder.push`)
}

section('P3 · multi-byte UTF-8 split across chunk boundaries (parity + intact)')
{
  const wire = Buffer.from('data: héllo⚡🌊\n\n', 'utf8')
  for (let cut = 1; cut < wire.length; cut++) {
    const { live, ref } = drive(wire, [cut])
    if (JSON.stringify(live) !== JSON.stringify(ref)) {
      check(`utf8 parity at cut ${cut}`, false, `${JSON.stringify({ live, ref }).slice(0, 300)}; fix multi-byte UTF-8 chunk handling in src/models/roads/sseDecoder.ts SseDecoder.push`)
      break
    }
    if (cut === wire.length - 1) check('utf8 parity at every cut point', true)
  }
}

section('P4 · seeded wires over the field alphabet, seeded fragmentations')
{
  const ALPHABET = ['data', 'event', ':', ' ', '\r', '\n', '\n', 'x', 'd', 'e', 'ata', 'vent', 'xxxxxxxx', '⚡']
  const rand = lcg(20261207)
  let wires = 0
  let apart = ''
  for (; wires < 4000 && apart === ''; wires++) {
    let text = ''
    for (let at = 0, n = 1 + Math.floor(rand() * 40); at < n; at++) text += ALPHABET[Math.floor(rand() * ALPHABET.length)]!
    const wire = Buffer.from(text, 'utf8')
    const cuts = Array.from(new Set(Array.from({ length: Math.floor(rand() * 8) }, () => Math.floor(rand() * wire.length)))).sort((a, b) => a - b)
    const { live, ref } = drive(wire, cuts)
    if (JSON.stringify(live) !== JSON.stringify(ref)) apart = `${JSON.stringify(text)} cut at ${JSON.stringify(cuts)}: live=${JSON.stringify(live).slice(0, 200)} ref=${JSON.stringify(ref).slice(0, 200)}`
  }
  check(`parity on ${wires} seeded wires`, apart === '', `${apart}; ${H}`)
}

section('P5 · a line that can carry no field is not held while it arrives')
{
  const settle = (): number => {
    Bun.gc(true)
    return process.memoryUsage().heapUsed
  }
  const PIECE = 'x'.repeat(64 * 1024)
  const PIECES = 1024
  const live = new SseDecoder()
  const floor = settle()
  const started = performance.now()
  for (let at = 0; at < PIECES; at++) live.push(PIECE)
  const took = performance.now() - started
  const held = settle() - floor
  check(
    `a ${(PIECE.length * PIECES) / 1048576} MiB body with no newline is not held by the decoder (${Math.round(held / 1048576)} MiB held, ${Math.round(took)} ms)`,
    held < 4 * 1048576 && took < 5_000,
    `a line longer than a bare field name that opens with neither "data:" nor "event:" can never yield an event: SseDecoder.push in src/models/roads/sseDecoder.ts passes over it as it arrives`,
  )
  const after = [...live.push('\ndata: after the flood\n\n'), ...live.flush()]
  check('the stream decodes again from the next line', JSON.stringify(after) === JSON.stringify([{ kind: 'event', event: { data: 'after the flood' } }]), `${JSON.stringify(after).slice(0, 200)}; ${H}`)
}

console.log('\n' + '='.repeat(60))
console.log(` ${checks} checks, ${failures} failures`)
console.log('='.repeat(60))
process.exit(failures > 0 ? 1 : 0)

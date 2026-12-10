#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = process.argv[2]
if (!source) {
  console.error('usage: bun scripts/ui/lib/gen-emoji-properties.ts <path/to/emoji-data.txt>')
  process.exit(2)
}

const text = readFileSync(source, 'utf8')
const versionLine = /^# Version: (\S+)/m.exec(text)
if (!versionLine) {
  console.error('the file carries no "# Version:" header line — is this emoji-data.txt?')
  process.exit(2)
}
const version = versionLine[1]!

type Range = [number, number]
const byProperty = new Map<string, Range[]>()
for (const raw of text.split('\n')) {
  const line = raw.split('#')[0]!.trim()
  if (line === '') continue
  const [codepoints, property] = line.split(';').map(part => part.trim())
  if (!codepoints || !property) continue
  const [lo, hi] = codepoints.includes('..')
    ? (codepoints.split('..').map(h => parseInt(h, 16)) as Range)
    : [parseInt(codepoints, 16), parseInt(codepoints, 16)]
  const list = byProperty.get(property) ?? []
  list.push([lo!, hi!])
  byProperty.set(property, list)
}

function canonical(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: Range[] = []
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1]
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi)
    else out.push([lo, hi])
  }
  return out
}

const emoji = canonical(byProperty.get('Emoji') ?? [])
const presentation = canonical(byProperty.get('Emoji_Presentation') ?? [])
if (emoji.length === 0 || presentation.length === 0) {
  console.error('no Emoji / Emoji_Presentation rows found')
  process.exit(2)
}
const count = (ranges: Range[]): number => ranges.reduce((n, [lo, hi]) => n + (hi - lo + 1), 0)
const hex = (cp: number): string => '0x' + cp.toString(16).toUpperCase().padStart(4, '0')
const rows = (ranges: Range[]): string => {
  const cells = ranges.map(([lo, hi]) => `[${hex(lo)}, ${hex(hi)}]`)
  const lines: string[] = []
  for (let i = 0; i < cells.length; i += 6) lines.push('  ' + cells.slice(i, i + 6).join(', ') + ',')
  return lines.join('\n')
}

const out = `export const EMOJI_DATA_UNICODE_VERSION = '${version}'

export const TEXT_PRESENTATION_SELECTOR = 0xfe0e
export const EMOJI_PRESENTATION_SELECTOR = 0xfe0f

export const EMOJI_RANGES: ReadonlyArray<readonly [number, number]> = [
${rows(emoji)}
]

export const EMOJI_PRESENTATION_RANGES: ReadonlyArray<readonly [number, number]> = [
${rows(presentation)}
]

function inRanges(ranges: ReadonlyArray<readonly [number, number]>, codePoint: number): boolean {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const [from, to] = ranges[mid]!
    if (codePoint < from) hi = mid - 1
    else if (codePoint > to) lo = mid + 1
    else return true
  }
  return false
}

export function hasEmojiProperty(codePoint: number): boolean {
  return inRanges(EMOJI_RANGES, codePoint)
}

export function hasEmojiPresentation(codePoint: number): boolean {
  return inRanges(EMOJI_PRESENTATION_RANGES, codePoint)
}
`

const target = join(dirname(fileURLToPath(import.meta.url)), 'emojiProperties.ts')
writeFileSync(target, out)
console.log(`wrote ${target}: Unicode ${version}, Emoji ${count(emoji)} cps / ${emoji.length} ranges, Emoji_Presentation ${count(presentation)} cps / ${presentation.length} ranges`)

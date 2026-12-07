import { flippedPolarity, POLARITY_WORDS, polaritySides, type PolaritySides } from './mnemePolarity.js'
import { stemLookupToken } from './mnemeStemmer.js'
import { sentencesOf, wordsOf } from './mnemeText.js'

export const CONSOLIDATE_SIMILARITY_THRESHOLD = 0.8
const PROTECTED_WINDOW = 4

function shingleTokens(text: string): string[] {
  return (text.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}\p{N}]+(?:['./_-][\p{L}\p{N}]+)*/gu) ?? []).map(stemLookupToken)
}

function shingles(tokens: readonly string[]): Set<string> {
  const width = Math.min(3, tokens.length)
  const out = new Set<string>()
  if (width === 0) return out
  for (let i = 0; i <= tokens.length - width; i++) out.add(tokens.slice(i, i + width).join('\u0000'))
  return out
}

function sharedShare(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const word of a) if (b.has(word)) shared++
  return shared / (a.size + b.size - shared)
}

export function shingleSimilarity(left: string, right: string): number {
  return sharedShare(shingles(shingleTokens(left)), shingles(shingleTokens(right)))
}

export function properNames(text: string): string[] {
  const names: string[] = []
  for (const sentence of sentencesOf(text)) {
    const words = sentence.split(/\s+/)
    for (const word of words.slice(1)) {
      const core = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      if (core.length > 1 && /^\p{Lu}[\p{L}\p{N}'’-]*$/u.test(core)) names.push(core.toLowerCase())
    }
  }
  return names
}

function protectedAmong(tokens: readonly string[], text: string): string[] {
  const words = tokens.flatMap((word, at) => {
    if (/^(no|not|never|without|cannot|neither|nor)$/.test(word) || /n't$/.test(word)) return [tokens.slice(at, at + PROTECTED_WINDOW).join(' ')]
    return /[0-9/_.-]/.test(word) ? [word] : []
  })
  return [...words, ...properNames(text)].sort()
}

export function protectedWords(text: string): string[] {
  return protectedAmong(shingleTokens(text), text)
}

function polarityWindows(tokens: readonly string[]): Map<string, string> {
  const windows = new Map<string, string[]>()
  tokens.forEach((word, at) => {
    if (!POLARITY_WORDS.has(word)) return
    windows.set(word, [...(windows.get(word) ?? []), tokens.slice(at, at + PROTECTED_WINDOW).join(' ')])
  })
  return new Map([...windows].map(([word, list]) => [word, list.sort().join('\u0000')]))
}

export interface MergeProfile {
  protectedKey: string
  sides: PolaritySides
  windows: ReadonlyMap<string, string>
  shingles: ReadonlySet<string>
}

export function mergeProfile(text: string): MergeProfile {
  const tokens = shingleTokens(text)
  return { protectedKey: protectedAmong(tokens, text).join('\u0000'), sides: polaritySides(wordsOf(text)), windows: polarityWindows(tokens), shingles: shingles(tokens) }
}

function polarityApart(left: MergeProfile, right: MergeProfile): boolean {
  if (flippedPolarity(left.sides, right.sides) !== null) return true
  for (const [word, mine] of left.windows) {
    const other = right.windows.get(word)
    if (other !== undefined && other !== mine) return true
  }
  return false
}

export function polarityKeepsApart(left: string, right: string): boolean {
  return polarityApart(mergeProfile(left), mergeProfile(right))
}

export function profilesMerge(left: MergeProfile, right: MergeProfile): boolean {
  if (left.protectedKey !== right.protectedKey) return false
  if (polarityApart(left, right)) return false
  return sharedShare(left.shingles, right.shingles) >= CONSOLIDATE_SIMILARITY_THRESHOLD
}

export function mergeSimilar(left: string, right: string): boolean {
  return profilesMerge(mergeProfile(left), mergeProfile(right))
}

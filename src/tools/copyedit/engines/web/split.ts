import { proseParts, type ProsePart } from '../../prose.js'

export const DEFAULT_MAX_WORDS = 115

const CLAUSE_BREAK = /([;:,]\s+|\s+[—–-]\s+)/

export function wordCount(text: string): number {
  const trimmed = text.trim()
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length
}

function splitByTokens(tokens: string[], maxWords: number, trailingGap: string): ProsePart[] {
  const out: ProsePart[] = []
  let heldText = ''
  let heldGap = ''
  for (let i = 0; i < tokens.length; i += 2) {
    const piece = tokens[i] ?? ''
    const gap = tokens[i + 1] ?? ''
    if (piece === '') {
      if (out.length > 0) out[out.length - 1]!.gap += gap
      else heldGap += gap
      continue
    }
    const candidate = heldText === '' ? piece : `${heldText}${heldGap}${piece}`
    if (heldText !== '' && wordCount(candidate) <= maxWords) {
      heldText = candidate
      heldGap = gap
      continue
    }
    if (heldText !== '') out.push({ text: heldText, gap: heldGap })
    heldText = piece
    heldGap = gap
  }
  if (heldText !== '') out.push({ text: heldText, gap: heldGap + trailingGap })
  else if (out.length > 0) out[out.length - 1]!.gap += trailingGap
  return out
}

function splitLongPart(part: ProsePart, maxWords: number): ProsePart[] {
  const byClause = splitByTokens(part.text.split(CLAUSE_BREAK), maxWords, part.gap)
  const out: ProsePart[] = []
  for (const clause of byClause) {
    if (wordCount(clause.text) <= maxWords) {
      out.push(clause)
      continue
    }
    out.push(...splitByTokens(clause.text.split(/(\s+)/), maxWords, clause.gap))
  }
  return out
}

export function splitForScribbr(text: string, maxWords = DEFAULT_MAX_WORDS): ProsePart[] {
  const limit = Math.max(1, Math.floor(maxWords))
  const initial = proseParts(text, candidate => wordCount(candidate) <= limit)
  const out: ProsePart[] = []
  for (const part of initial) {
    if (wordCount(part.text) <= limit) {
      out.push(part)
      continue
    }
    out.push(...splitLongPart(part, limit))
  }
  return out
}

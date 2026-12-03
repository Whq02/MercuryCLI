interface ProsePart {
  text: string
  gap: string
}

export const DEFAULT_MAX_WORDS = 115

const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|Mr|Mrs|Ms|Dr|Prof|St|No|Inc|Ltd|Co|Jr|Sr|[A-Z])\.$/
const SENTENCE_END = /[.!?…]+["'”’)\]]*(\s+)(?=[^\sa-z])|[。！？]+["'”’」』)\]]*(\s*)(?=\S)/gu
const CLAUSE_BREAK = /([;:,]\s+|\s+[—–-]\s+)/

export function lettersAndDigits(text: string): string {
  return text.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase()
}

export function wordCount(text: string): number {
  const trimmed = text.trim()
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length
}

function sentencesOf(paragraph: string): ProsePart[] {
  const parts: ProsePart[] = []
  let from = 0
  for (const match of paragraph.matchAll(SENTENCE_END)) {
    const gap = match[1] ?? match[2] ?? ''
    const end = match.index + match[0].length - gap.length
    if (ABBREVIATION.test(paragraph.slice(from, end))) continue
    parts.push({ text: paragraph.slice(from, end), gap })
    from = end + gap.length
  }
  if (from < paragraph.length) parts.push({ text: paragraph.slice(from), gap: '' })
  return parts
}

function proseParts(text: string, fits: (candidate: string) => boolean): ProsePart[] {
  const parts: ProsePart[] = []
  const paragraphs = text.split(/(\s*\n\s*)/)
  for (let index = 0; index < paragraphs.length; index += 2) {
    const paragraph = paragraphs[index]!
    const breakAfter = paragraphs[index + 1] ?? ''
    if (paragraph === '') {
      if (parts.length > 0) parts[parts.length - 1]!.gap += breakAfter
      continue
    }
    let held: ProsePart | undefined
    for (const sentence of sentencesOf(paragraph)) {
      if (held !== undefined && fits(held.text + held.gap + sentence.text)) {
        held = { text: held.text + held.gap + sentence.text, gap: sentence.gap }
        continue
      }
      if (held !== undefined) parts.push(held)
      held = sentence
    }
    if (held !== undefined) parts.push({ text: held.text, gap: held.gap + breakAfter })
  }
  return parts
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

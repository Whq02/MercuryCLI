export interface ProsePart {
  text: string
  gap: string
}

const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|Mr|Mrs|Ms|Dr|Prof|St|No|Inc|Ltd|Co|Jr|Sr|[A-Z])\.$/
const SENTENCE_END = /[.!?…]+["'”’)\]]*(\s+)(?=[^\sa-z])|[。！？]+["'”’」』)\]]*(\s*)(?=\S)/gu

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

export function proseParts(text: string, fits: (candidate: string) => boolean): ProsePart[] {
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

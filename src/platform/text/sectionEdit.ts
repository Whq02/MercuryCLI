import type { EndingChange } from '../files/file.js'
import { straightenQuotes } from './curlyQuotes.js'

type SectionPlan =
  | { ok: true; updated: string; start: number; end: number; sectionText: string; endingChange: EndingChange }
  | { ok: false; message: string }

const HEADING = /^ {0,3}(#{1,6})(?:[\t ]+|$)/

export function sectionHeadings(content: string): { line: number; level: number; heading: string }[] {
  const rows = content.replace(/^\uFEFF/, '').split('\n')
  const headings: { line: number; level: number; heading: string }[] = []
  let fence: { char: string; length: number } | null = null
  let paragraphStart: number | null = null
  rows.forEach((text, index) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/s.exec(text)
    if (fence !== null) {
      if (marker && marker[1]![0] === fence.char && marker[1]!.length >= fence.length && /^[ \t]*$/.test(marker[2]!)) fence = null
      paragraphStart = null
      return
    }
    if (marker && (marker[1]![0] !== '`' || !marker[2]!.includes('`'))) {
      fence = { char: marker[1]![0]!, length: marker[1]!.length }
      paragraphStart = null
      return
    }
    const atx = HEADING.exec(text)
    if (atx) {
      headings.push({ line: index + 1, level: atx[1]!.length, heading: text.trim().replace(/[\t ]+#+[\t ]*$/, '') })
      paragraphStart = null
      return
    }
    const setext = /^ {0,3}(=+|-+)[\t ]*$/.exec(text)
    if (setext && paragraphStart !== null) headings.push({ line: paragraphStart, level: setext[1]![0] === '=' ? 1 : 2, heading: rows.slice(paragraphStart - 1, index).join('\n').trim() })
    if (text.trim() === '' || setext || /^(?: {4}|\t)/.test(text)) paragraphStart = null
    else paragraphStart ??= index + 1
  })
  return headings
}

export function planAppend(content: string, text: string): string {
  text = text.replaceAll('\r\n', '\n')
  const terminated = text.endsWith('\n') ? text : text + '\n'
  if (content === '') return terminated
  if (content.endsWith('\n')) return content + terminated
  return content + '\n' + terminated.slice(0, -1)
}

export function sectionHeadingOf(heading: string): string {
  return heading.trim().replace(/[\t ]+#+[\t ]*$/, '')
}

export function findSection(content: string, heading: string): { ok: true; start: number; end: number } | { ok: false; message: string } {
  const wanted = sectionHeadingOf(heading)
  const level = HEADING.exec(wanted)
  if (!level) {
    return { ok: false, message: `section must be a Markdown heading line (\"## Name\", up to six #), got: ${JSON.stringify(heading)}` }
  }
  const lines = content.split('\n')
  if (content.endsWith('\n')) lines.pop()
  const headings = sectionHeadings(content)
  const exact = headings.filter(row => row.heading === wanted)
  const wantedStraight = straightenQuotes(wanted)
  const hits = (exact.length > 0 ? exact : headings.filter(row => straightenQuotes(row.heading) === wantedStraight)).map(row => row.line)
  if (hits.length === 0) {
    return { ok: false, message: `section heading not found in the file: ${JSON.stringify(wanted)}` }
  }
  if (hits.length > 1) {
    return { ok: false, message: `the heading ${JSON.stringify(wanted)} occurs ${hits.length} times (lines ${hits.join(', ')}) — make it unique before editing by section` }
  }
  const start = hits[0]!
  const depth = level[1]!.length
  const end = (headings.find(row => row.line > start && row.level <= depth)?.line ?? lines.length + 1) - 1
  return { ok: true, start, end }
}

export function planSectionEdit(
  content: string,
  heading: string,
  op: { replace: string } | { append: string },
): SectionPlan {
  const found = findSection(content, heading)
  if (!found.ok) return found
  const hadTrailingNL = content.endsWith('\n')
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const lines = content.slice(bom.length).split('\n')
  if (hadTrailingNL) lines.pop()
  const sectionLines = lines.slice(found.start - 1, found.end)
  const sectionText = sectionLines.join('\n')
  const bodyLines = (text: string): string[] => {
    if (text === '') return []
    text = text.replaceAll('\r\n', '\n')
    const body = text.endsWith('\n') ? text.slice(0, -1) : text
    return body.split('\n')
  }
  const additions = bodyLines('replace' in op ? op.replace : op.append)
  const endingChange = { start: found.start - 1, removed: found.end - found.start + 1, added: additions.length }
  if ('replace' in op) {
    lines.splice(endingChange.start, endingChange.removed, ...additions)
  } else {
    if (op.append === '') return { ok: false, message: 'append is empty — there is nothing to add to the section' }
    let last = found.end
    while (last > found.start && lines[last - 1]!.trim() === '') last--
    endingChange.start = last
    endingChange.removed = 0
    lines.splice(last, 0, ...additions)
  }
  const updated = lines.length === 0 ? '' : lines.join('\n') + (hadTrailingNL ? '\n' : '')
  return { ok: true, updated: bom + updated, start: found.start, end: found.end, sectionText, endingChange }
}

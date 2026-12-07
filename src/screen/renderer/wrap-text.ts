import sliceAnsi from '../../platform/text/sliceAnsi.js'
import { lineWidth } from './line-width-cache.js'
import { RecentCache } from './recent-cache.js'
import { stringWidth } from './stringWidth.js'
import { wrapAnsi } from './wrapAnsi.js'

const ELLIPSIS = '…'
const WRAPPED_TEXTS = 4096
const WRAPPED_UNITS = 1 << 21
const JOINER_RE = /[\u200C\u200D]/
const wrappedTexts = new RecentCache<string>(WRAPPED_TEXTS, WRAPPED_UNITS, (key, wrapped) => key.length + wrapped.length)

function leadingSlice(text: string, width: number): string {
  if (width <= 0) return ''
  let out = sliceAnsi(text, 0, width)
  if (stringWidth(out) > width) out = sliceAnsi(text, 0, width - 1)
  return out
}

function trailingSlice(text: string, width: number): string {
  if (width <= 0) return ''
  const total = stringWidth(text)
  let out = sliceAnsi(text, total - width)
  if (stringWidth(out) > width) out = sliceAnsi(text, total - width + 1)
  return out
}


function stripSoftBreakIndent(line: string): string {
  let i = 0
  let kept = ''
  while (i < line.length) {
    const ch = line[i]!
    if (ch === ' ') {
      i++
      continue
    }
    if (ch === '\x1b') {
      const m = /^\x1b(?:\[[0-9;?]*[A-Za-z]|\]8;;[^\x07\x1b]*(?:\x07|\x1b\\))/.exec(
        line.slice(i),
      )
      if (m) {
        kept += m[0]
        i += m[0].length
        continue
      }
    }
    break
  }
  return kept + line.slice(i)
}

function stripSoftWrapLeadingSpaces(input: string, wrapped: string): string {
  if (!wrapped.includes('\n')) return wrapped
  const paragraphWidths = input.split('\n').map(lineWidth)
  const lines = wrapped.split('\n')
  const out: string[] = []
  let paragraph = 0
  let consumed = 0
  for (const line of lines) {
    out.push(consumed > 0 ? stripSoftBreakIndent(line) : line)
    consumed += lineWidth(line)
    if (paragraph < paragraphWidths.length && consumed >= paragraphWidths[paragraph]!) {
      consumed = 0
      paragraph++
    }
  }
  return out.join('\n')
}

export function truncateParts(
  text: string,
  maxWidth: number,
  wrapType: string,
): { lead: string; ellipsis: boolean; trail: string } | null {
  if (!wrapType.startsWith('truncate')) return null
  if (maxWidth < 1) return { lead: '', ellipsis: false, trail: '' }
  if (maxWidth === 1) return { lead: '', ellipsis: true, trail: '' }
  if (stringWidth(text) <= maxWidth) return null
  const room = maxWidth - 1
  if (wrapType === 'truncate-start') return { lead: '', ellipsis: true, trail: trailingSlice(text, room) }
  if (wrapType === 'truncate-middle') {
    const lead = leadingSlice(text, Math.floor(room / 2))
    return { lead, ellipsis: true, trail: trailingSlice(text, room - stringWidth(lead)) }
  }
  return { lead: leadingSlice(text, room), ellipsis: true, trail: '' }
}

function wrapped(text: string, maxWidth: number, wrapType: string): string {
  if (wrapType === 'wrap') return stripSoftWrapLeadingSpaces(text, wrapAnsi(text, maxWidth, { hard: true, trim: false }))
  if (wrapType === 'wrap-trim') return wrapAnsi(text, maxWidth, { hard: true, trim: true })
  const parts = truncateParts(text, maxWidth, wrapType)
  return parts === null ? text : parts.lead + (parts.ellipsis ? ELLIPSIS : '') + parts.trail
}

export default function wrapText(
  text: string,
  maxWidth: number,
  wrapType: string,
): string {
  const key = `${wrapType}\u0000${maxWidth}\u0000${text}`
  const known = wrappedTexts.get(key)
  if (known !== undefined) return known
  const fresh = wrapped(text, maxWidth, wrapType)
  if (!JOINER_RE.test(text)) wrappedTexts.set(key, fresh)
  return fresh
}

import { cutForModel } from '../../platform/text/cutOutput.js'

const MAX_FETCH_PAGE_CHARS = 38_000

export function pageSlice(markdown: string, from = 0, maxBytes = Infinity): { text: string; notice: string; end: number } {
  if (!Number.isSafeInteger(from) || from < 0 || from > markdown.length) {
    throw new Error(`from must be a whole character offset from 0 through ${markdown.length}.`)
  }
  if (from > 0 && /[\uDC00-\uDFFF]/.test(markdown.charAt(from)) && /[\uD800-\uDBFF]/.test(markdown.charAt(from - 1))) {
    throw new Error(`from splits a character; use from: ${from - 1}.`)
  }
  const remainder = markdown.slice(from)
  const cut = cutForModel(remainder, {
    maxChars: MAX_FETCH_PAGE_CHARS,
    maxBytes: Number.isFinite(maxBytes) ? maxBytes : undefined,
    headShare: 1,
    preserveHeadRaw: true,
  })
  const end = cut.cut ? from + cut.headEndIndex : markdown.length
  const text = markdown.slice(from, end)
  const estimate = Math.ceil(text.length / 4)
  const continuation = end < markdown.length
    ? `the page continues; ${end} of ${markdown.length} characters reached — call again with from: ${end}`
    : 'end of page'
  return { text, end, notice: `[Page text: characters ${from}–${end}; ${text.length} of ${markdown.length} characters shown; about ${estimate} tokens estimated from characters/4 (code runs higher); ${continuation}.]` }
}

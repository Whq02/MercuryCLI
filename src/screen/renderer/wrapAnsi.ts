import { type AnsiCode, ansiCodesToString, reduceAnsiCodes, tokenize, undoAnsiCodes } from '@alcalzone/ansi-tokenize'
import ansiRegex from 'ansi-regex'
import stripAnsi from 'strip-ansi'
import bundledWrapAnsi from 'wrap-ansi'
import { getGraphemeSegmenter } from '../../platform/text/textSegments.js'
import { stringWidth } from './stringWidth.js'

type WrapAnsiOptions = {
  hard?: boolean
  wordWrap?: boolean
  trim?: boolean
}

const CLUSTER_WIDTH_RE = /[\p{Mark}\p{Emoji_Modifier}\p{Regional_Indicator}\u200C\u200D]/u

function splitOverflow(line: string, columns: number, out: string[]): void {
  const escapes = line.matchAll(ansiRegex())
  let escape = escapes.next()
  let styles: AnsiCode[] = []
  let link: AnsiCode | undefined
  let prefix = ''
  let start = 0
  let skipped = 0
  let width = 0
  for (const { segment, index } of getGraphemeSegmenter().segment(stripAnsi(line))) {
    const cells = stringWidth(segment)
    if (width > 0 && cells > 0 && width + cells > columns) {
      while (!escape.done && escape.value.index < index + skipped) {
        const code = escape.value[0]
        for (const token of tokenize(code)) {
          if (token.type !== 'ansi') continue
          if (token.code.startsWith('\x1b]8;')) link = token.code === token.endCode ? undefined : token
          else styles.push(token)
        }
        skipped += code.length
        escape = escapes.next()
      }
      styles = reduceAnsiCodes(styles)
      const end = index + skipped
      out.push(prefix + line.slice(start, end) + (link?.endCode ?? '') + ansiCodesToString(undoAnsiCodes(styles)))
      prefix = ansiCodesToString(styles) + (link?.code ?? '')
      start = end
      width = 0
    }
    width += cells
  }
  out.push(prefix + line.slice(start))
}

export function wrapAnsi(
  input: string,
  columns: number,
  options?: WrapAnsiOptions,
): string {
  const wrapped = bundledWrapAnsi(input, columns, options)

  const isHard = Boolean(options?.hard) || options?.wordWrap === false
  if (!Number.isFinite(columns) || columns < 1 || !isHard || !CLUSTER_WIDTH_RE.test(input)) return wrapped

  const out: string[] = []
  for (const line of wrapped.split('\n')) {
    if (stringWidth(line) > columns) splitOverflow(line, columns, out)
    else out.push(line)
  }
  return out.join('\n')
}

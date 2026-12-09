import { addAnchoredLineNumbers, formatLineAnchor } from '../../engines/change-transaction/lineAnchors.js'
import { addLineNumbers } from '../../../platform/files/file.js'
import { cutForModel, readFileCall } from '../../../platform/text/cutOutput.js'
import { RESULT_ROOM_WORDS } from '../../../engine/run/resultRoom.js'
import type { OverCapNote, TextFile } from './schema.js'

export function overCapNextWords(next: OverCapNote['next'], outlined = false): string {
  return `Read(${outlined ? 'outline: true, ' : ''}offset: ${next.offset}, limit: ${next.limit}) continues from there, or search for specific content instead of reading the whole file.`
}

export const MAX_DISPLAY_LINE_CHARS = 2000

export function numberedReadContent(content: string, startLine: number, anchored: boolean, lossless = false, filePath?: string): string {
  const numbered = anchored
    ? addAnchoredLineNumbers({ content, startLine })
    : addLineNumbers({ content, startLine })
  if (lossless) return numbered
  return numbered.split('\n').map((line, idx) => {
    const match = /^(\d+(?:#[0-9a-f]+)?\t)([\s\S]*)$/.exec(line)
    if (!match || match[2]!.length <= MAX_DISPLAY_LINE_CHARS) return line
    const raw = match[2]!
    const lineNum = startLine + idx
    const cut = cutForModel(raw, {
      mode: 'line',
      maxChars: MAX_DISPLAY_LINE_CHARS,
      noun: 'line',
      road: filePath === undefined ? undefined : readFileCall(filePath, { offset: lineNum, limit: 1, lossless: true }),
    })
    return `${match[1]}${cut.text}`
  }).join('\n')
}

export function numberedWindow(file: TextFile, anchored: boolean): string {
  if (file.content === '' && file.numLines === 1) return `${anchored ? formatLineAnchor(file.startLine, '') : file.startLine}\t`
  const numbered = numberedReadContent(file.content, file.startLine, anchored, file.lossless, file.filePath)
  const phantomPiece = file.content.endsWith('\n') && file.content.split('\n').length === file.numLines + 1
  return phantomPiece ? numbered.slice(0, numbered.lastIndexOf('\n')) : numbered
}

export function windowSpan(file: TextFile): string {
  const last = file.startLine + file.numLines - 1
  return file.numLines === 1 ? `line ${file.startLine}` : `lines ${file.startLine}-${last}`
}

export function cutMark(file: TextFile, outlined = false): string {
  const last = file.startLine + file.numLines - 1
  if (file.startLine <= 1 && last >= file.totalLines) return ''
  if (last >= file.totalLines) return `\n[${windowSpan(file)} of ${file.totalLines} — the end of the file]`
  const limit = Math.min(file.numLines, file.totalLines - last)
  return `\n[${windowSpan(file)} of ${file.totalLines} — Read(${outlined ? 'outline: true, ' : ''}offset: ${last + 1}, limit: ${limit}) continues from there]`
}

export function overCapWords(file: TextFile, outlined = false): string {
  const note = file.overCap!
  const below = outlined ? (file.numLines === 1 ? 'is outlined below' : 'are outlined below') : file.numLines === 1 ? 'is below and counts as read' : 'are below and count as read'
  const shown = `${windowSpan(file)} of ${file.totalLines} ${below}`
  const cap = note.room === true
    ? `exceeds the room left in the context (${note.maxTokens} tokens — ${RESULT_ROOM_WORDS}; read in pieces)`
    : `exceeds maximum allowed tokens (${note.maxTokens})`
  return `${outlined ? 'Outline' : 'File content'} (${note.tokens} tokens) ${cap}: ${shown}; ${overCapNextWords(note.next, outlined)}`
}

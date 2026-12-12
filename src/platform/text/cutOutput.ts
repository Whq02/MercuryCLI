import ansiRegex from 'ansi-regex'
import { formatFileSize } from './format.js'
import { sliceHeadAtGrapheme, sliceTailAtGrapheme } from './textSegments.js'

export const CREWMATE_RESULT_CAP_CHARS = 16_000
export const CREWMATE_RESULT_FLOOR_CHARS = 2_000
export const CREWMATE_RESULT_HEAD_SHARE = 0.8

export const BG_SHELL_OUTPUT_CAP_CHARS = 4_000
export const BG_SHELL_OUTPUT_HEAD_SHARE = 0.3
export const BG_SHELL_COMMAND_CAP_CHARS = 200

export const PERSISTED_PREVIEW_CHARS = 4_000
export const PERSISTED_PREVIEW_HEAD_SHARE = 0.3
export const PERSISTED_PREVIEW_LINE_CAP_CHARS = 400

export const ERROR_SPILL_THRESHOLD_CHARS = 10_000

export const BOARD_POST_CAP_CHARS = 16_000
export const BOARD_BATCH_CAP_CHARS = 32_000

export const ENVELOPE_SUMMARY_CAP_CHARS = 2_000
export const ENVELOPE_PROSE_SUMMARY_CAP_CHARS = 500
export const ENVELOPE_ITEM_CAP_CHARS = 500
export const ENVELOPE_CHECK_CAP_CHARS = 200
export const ENVELOPE_CITED_SOURCE_CAP_CHARS = 2_000

export const MONITOR_BATCH_LINES_CAP = 40
export const MONITOR_BATCH_CHARS_CAP = 4_000
export const MONITOR_LINE_CAP_CHARS = 400

export const READ_SAFE_WHOLE_BYTES = 262_144
export const READ_SLICE_LIMIT = 200

export interface CutMarkerSpec {
  omitted: string
  shown?: string
  total?: string
  noun?: string
  road?: string
  note?: string
}

export interface CutPointInfo {
  headEndIndex: number
  tailStartIndex: number
  headLines: number
  tailLines: number
  totalLines: number
  omittedChars: number
  omittedLines: number
  omittedBytes: number
  shownChars: number
  totalChars: number
}

export interface CutForModelOptions {
  maxChars: number
  mode?: 'block' | 'line'
  headShare?: number
  maxLineChars?: number
  maxBytes?: number
  noun?: string
  road?: string | ((info: CutPointInfo) => string)
  note?: string
  totalBytes?: number
  preserveHeadRaw?: boolean
}

export interface CutForModelResult {
  text: string
  head: string
  tail: string
  cut: boolean
  headEndIndex: number
  tailStartIndex: number
  shownChars: number
  omittedChars: number
  omittedLines: number
  totalChars: number
  totalLines: number
  marker: string
}

const FENCE_LINE = /^\s*(`{3,}|~{3,})(.*)$/
const WORD_BREAK_CHAR = /[\s,;:()[\]{}/\\|—–-]/

type FenceState = {
  open: boolean
  char: string
  length: number
  openedLineStart: number
}

export function readFileCall(
  filePath: string,
  opts?: {
    bytes?: number
    offset?: number
    limit?: number
    lossless?: boolean
  },
): string {
  const quoted = JSON.stringify(filePath)
  if (opts?.lossless === true) {
    return `Read(file_path: ${quoted}, offset: ${opts.offset ?? 1}, limit: ${opts.limit ?? 1}, lossless: true)`
  }
  const needsSlice =
    opts?.offset !== undefined ||
    opts?.limit !== undefined ||
    opts?.bytes === undefined ||
    opts.bytes > READ_SAFE_WHOLE_BYTES
  if (needsSlice) {
    return `Read(file_path: ${quoted}, offset: ${opts?.offset ?? 1}, limit: ${opts?.limit ?? READ_SLICE_LIMIT})`
  }
  return `Read(file_path: ${quoted})`
}

export function formatCutMarker(spec: CutMarkerSpec): string {
  const span = spec.shown !== undefined && spec.total !== undefined ? ` (${spec.shown} of ${spec.total} shown)` : ''
  const notePart = spec.note ? `; ${spec.note}` : ''
  const roadPart = spec.road ? ` — ${spec.noun ? `full ${spec.noun}: ` : ''}${spec.road}` : ''
  return `[… ${spec.omitted} omitted${span}${notePart}${roadPart}]`
}

function countNewlines(text: string): number {
  let count = 0
  let pos = text.indexOf('\n')
  while (pos !== -1) {
    count++
    pos = text.indexOf('\n', pos + 1)
  }
  return count
}

function lineCountOf(text: string): number {
  if (text.length === 0) return 0
  const nl = countNewlines(text)
  return text.endsWith('\n') ? nl : nl + 1
}

const LINK_CONTROL = /^(?:\u001b\]|\u009d)8;[^;]*;([\s\S]*?)(?:\u0007|\u001b\\|\u009c)$/

function safeEdge(text: string, index: number, side: 'head' | 'tail', raw = false): number {
  const snap = (at: number): number => side === 'head'
    ? sliceHeadAtGrapheme(text, at).length
    : text.length - sliceTailAtGrapheme(text, text.length - at).length
  const edge = snap(index)
  if (edge === 0 || edge === text.length || !/[\u001b\u009b\u009d]/.test(text)) return edge
  let linkStart: number | undefined
  for (const match of text.matchAll(ansiRegex())) {
    const start: number = linkStart ?? match.index
    if (start >= edge) break
    const link = raw ? LINK_CONTROL.exec(match[0]) : null
    if (link?.[1]) {
      linkStart = start
      continue
    }
    if (linkStart !== undefined && link === null) continue
    linkStart = undefined
    const end = match.index + match[0].length
    if (edge < end) return snap(side === 'head' ? start : end)
  }
  return linkStart === undefined ? edge : side === 'head' ? linkStart : text.length
}

function snapWordEnd(text: string, maxChars: number, minFraction: number): number {
  const graphemeBound = sliceHeadAtGrapheme(text, maxChars).length
  if (graphemeBound >= text.length) return text.length
  const floor = Math.floor(graphemeBound * minFraction)
  for (let i = graphemeBound; i > floor; i--) {
    if (text[i] === ' ' || text[i] === '\t' || text[i] === '\n') {
      let trimmed = i
      while (trimmed > floor && (text[trimmed - 1] === ' ' || text[trimmed - 1] === '\t')) trimmed--
      if (trimmed > floor) return trimmed
    }
  }
  for (let i = graphemeBound; i > floor; i--) {
    if (WORD_BREAK_CHAR.test(text[i - 1] ?? '') && !WORD_BREAK_CHAR.test(text[i] ?? '')) return i
  }
  return graphemeBound
}

function snapSentenceOrWordEnd(text: string, maxChars: number): number {
  const graphemeBound = sliceHeadAtGrapheme(text, maxChars).length
  if (graphemeBound >= text.length) return text.length
  const sentenceFloor = Math.floor(graphemeBound * 0.6)
  for (let i = graphemeBound; i > sentenceFloor; i--) {
    const ch = text[i - 1]
    const next = text[i]
    if ((ch === '.' || ch === '!' || ch === '?' || ch === ';') && (next === ' ' || next === '\n' || next === undefined)) {
      return i
    }
  }
  return snapWordEnd(text, graphemeBound, 0.7)
}

function snapWordStart(text: string, minStart: number, maxStart: number): number {
  if (minStart <= 0) return 0
  const clampedMin = text.length - sliceTailAtGrapheme(text, text.length - minStart).length
  const limit = Math.min(text.length, Math.max(clampedMin, maxStart))
  for (let i = clampedMin; i < limit; i++) {
    if (text[i] === ' ' || text[i] === '\t') {
      let next = i + 1
      while (next < limit && (text[next] === ' ' || text[next] === '\t')) next++
      if (next < limit) return next
    }
  }
  return clampedMin
}

function fenceStateOf(text: string): FenceState {
  let open = false
  let char = ''
  let length = 0
  let openedLineStart = 0
  let offset = 0
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const match = FENCE_LINE.exec(line)
    if (match !== null) {
      const marker = match[1]!
      const rest = match[2] ?? ''
      if (!open) {
        if (marker[0] === '`' && rest.includes('`')) {
          offset += line.length + 1
          continue
        }
        open = true
        char = marker[0]!
        length = marker.length
        openedLineStart = offset
      } else if (marker[0] === char && marker.length >= length && rest.trim() === '') {
        open = false
        char = ''
        length = 0
        openedLineStart = 0
      }
    }
    offset += line.length + 1
  }
  return { open, char, length, openedLineStart }
}

function findBlockHeadEnd(text: string, maxChars: number, maxBytes?: number): number {
  let limit = sliceHeadAtGrapheme(text, maxChars).length
  if (maxBytes !== undefined && Buffer.byteLength(text.slice(0, limit), 'utf8') > maxBytes) {
    let low = 0
    let high = limit
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) low = mid
      else high = mid - 1
    }
    limit = sliceHeadAtGrapheme(text, low).length
  }
  if (limit >= text.length) return text.length
  const paraFloor = Math.floor(limit * 0.7)
  const paraIdx = text.lastIndexOf('\n\n', Math.max(0, limit - 2))
  if (paraIdx >= paraFloor) return paraIdx
  const lineFloor = Math.floor(limit * 0.45)
  const lineIdx = text.lastIndexOf('\n', limit)
  if (lineIdx >= lineFloor) return lineIdx
  return snapSentenceOrWordEnd(text, limit)
}

function findBlockTailStart(text: string, minIndex: number, budget: number): number {
  const rawStart = Math.max(minIndex, text.length - budget)
  if (rawStart >= text.length) return text.length
  const graphemeStart = Math.max(minIndex, text.length - sliceTailAtGrapheme(text, text.length - rawStart).length)
  const newlineCap = Math.min(text.length, graphemeStart + Math.floor(budget * 0.5))
  const nl = text.indexOf('\n', graphemeStart)
  if (nl !== -1 && nl < newlineCap) return nl + 1
  return snapWordStart(text, graphemeStart, graphemeStart + Math.floor(budget * 0.25))
}

function labelsOnCutLines(lines: string[], limit: number): string[] {
  if (!lines.some(line => line.length > limit)) return lines
  const plain = lines.slice()
  let open: { index: number; start: number; length: number; cut: boolean } | undefined
  for (const [index, line] of lines.entries()) {
    if (open && line.length > limit) open.cut = true
    if (!/[\u001b\u009d]/.test(line)) continue
    for (const control of line.matchAll(ansiRegex())) {
      const link = LINK_CONTROL.exec(control[0])
      if (!link) continue
      const start = control.index - (line.length - plain[index]!.length)
      if (link[1]) {
        open = { index, start, length: control[0].length, cut: line.length > limit }
        continue
      }
      if (open?.cut) {
        const last = plain[index]!
        plain[index] = last.slice(0, start) + last.slice(start + control[0].length)
        const first = plain[open.index]!
        plain[open.index] = first.slice(0, open.start) + first.slice(open.start + open.length)
      }
      open = undefined
    }
  }
  return plain
}

export function cutLinesForModel(lines: string[], maxChars: number, road: (index: number) => string | undefined): string[] {
  return labelsOnCutLines(lines, maxChars).map((line, index) => {
    const source = lines[index]!
    if (source.length <= maxChars && line === source) return line
    return lineModeCut(source, { maxChars, noun: 'line', road: road(index) }, line).text
  })
}

function cutLinkControl(text: string, side: 'head' | 'tail'): RegExpExecArray | undefined {
  if (!/[\u001b\u009d]/.test(text)) return undefined
  let open: RegExpExecArray | undefined
  for (const match of text.matchAll(ansiRegex())) {
    const link = LINK_CONTROL.exec(match[0])
    if (!link) continue
    if (side === 'tail') return link[1] ? undefined : match
    open = link[1] ? match : undefined
  }
  return open
}

function clampLinesInBlock(text: string, maxLineChars: number | undefined, side?: 'head' | 'tail') {
  const control = side === undefined ? undefined : cutLinkControl(text, side)
  let omittedChars = control?.[0].length ?? 0
  let omittedBytes = control ? Buffer.byteLength(control[0]) : 0
  if (control) text = text.slice(0, control.index) + text.slice(control.index + omittedChars)
  let firstClampedLine: number | undefined
  if (maxLineChars !== undefined && maxLineChars > 0 && text.length > maxLineChars) {
    const raw = text.split('\n')
    const lines = labelsOnCutLines(raw, maxLineChars).map((line, index) => {
      const source = raw[index]!
      if (line.length <= maxLineChars && line === source) return line
      const notice = (n: number) => formatCutMarker({ omitted: `${n.toLocaleString('en-US')} chars` })
      const room = Math.max(0, maxLineChars - notice(source.length).length - 1)
      const end = safeEdge(line, snapWordEnd(line, room, 0.7), 'head')
      const omitted = source.length - end
      firstClampedLine ??= index
      omittedChars += omitted
      omittedBytes += Buffer.byteLength(source) - Buffer.byteLength(line.slice(0, end))
      const marker = notice(omitted)
      if (end === 0) return marker.length <= maxLineChars ? marker : '…'
      return `${line.slice(0, end)} ${marker}`
    })
    if (omittedChars > 0) text = lines.join('\n')
  }
  return { text, omittedChars, omittedBytes, firstClampedLine }
}

function completeHeadLines(source: string, head: string, firstClampedLine: number | undefined): number {
  if (firstClampedLine !== undefined) return firstClampedLine
  const atBreak = source[head.length] === '\n' || source.startsWith('\r\n', head.length)
  return atBreak ? lineCountOf(head) : countNewlines(head)
}

function omittedLabel(info: CutPointInfo, useBytes: boolean): string {
  const sizePart = useBytes ? formatFileSize(info.omittedBytes) : `${info.omittedChars.toLocaleString('en-US')} chars`
  return info.omittedLines > 1 ? `${sizePart} (${info.omittedLines.toLocaleString('en-US')} lines)` : sizePart
}

function lineModeCut(text: string, options: CutForModelOptions, visible = labelsOnCutLines([text], options.maxChars)[0]!): CutForModelResult {
  const totalLines = lineCountOf(text)
  if (text.length <= options.maxChars && text === visible) {
    return {
      text,
      head: text,
      tail: '',
      cut: false,
      headEndIndex: text.length,
      tailStartIndex: text.length,
      shownChars: text.length,
      omittedChars: 0,
      omittedLines: 0,
      totalChars: text.length,
      totalLines,
      marker: '',
    }
  }
  const candidate = visible.slice(0, snapSentenceOrWordEnd(visible, options.maxChars)).trimEnd()
  const end = safeEdge(visible, candidate.length, 'head')
  const head = visible.slice(0, end)
  const omittedChars = text.length - head.length
  const omittedBytes =
    options.totalBytes !== undefined
      ? Math.max(0, options.totalBytes - Buffer.byteLength(head, 'utf8'))
      : Buffer.byteLength(text) - Buffer.byteLength(head)
  const info: CutPointInfo = {
    headEndIndex: end,
    tailStartIndex: text.length,
    headLines: lineCountOf(head),
    tailLines: 0,
    totalLines,
    omittedChars,
    omittedLines: totalLines - lineCountOf(head),
    omittedBytes,
    shownChars: head.length,
    totalChars: text.length,
  }
  const road = typeof options.road === 'function' ? options.road(info) : options.road
  const marker = formatCutMarker({
    omitted: `${omittedChars.toLocaleString('en-US')} chars`,
    shown: head.length.toLocaleString('en-US'),
    total: text.length.toLocaleString('en-US'),
    noun: options.noun,
    road,
    note: options.note,
  })
  return {
    text: `${head} ${marker}`,
    head,
    tail: '',
    cut: true,
    headEndIndex: end,
    tailStartIndex: text.length,
    shownChars: head.length,
    omittedChars,
    omittedLines: info.omittedLines,
    totalChars: text.length,
    totalLines,
    marker,
  }
}

export interface CutFileWindowOptions {
  maxChars: number
  headShare?: number
  maxLineChars?: number
  noun?: string
  road?: string | ((info: CutPointInfo) => string)
  note?: string
}

function fitPreview(options: CutFileWindowOptions, render: (room: number) => CutForModelResult): CutForModelResult {
  const cap = Math.max(1, Math.floor(options.maxChars) || 1)
  const road = typeof options.road === 'string' ? options.road.length : typeof options.road === 'function' ? 140 : 0
  let room = cap - Math.min(Math.floor(cap * 0.35), 96 + road + (options.note?.length ?? 0))
  for (;;) {
    const result = render(room)
    const excess = result.text.length - cap
    if (excess <= 0) return result
    if (room === 0) {
      const marker = result.marker.length <= cap ? result.marker : '…'
      return { ...result, marker, text: marker }
    }
    room = Math.max(0, room - excess)
  }
}

export function cutFileHeadAndTail(
  headChunk: string,
  tailChunk: string,
  totalBytes: number,
  options: CutFileWindowOptions,
): CutForModelResult {
  return fitPreview(options, room => fileWindow(headChunk, tailChunk, totalBytes, options, room))
}

function fileWindow(headChunk: string, tailChunk: string, totalBytes: number, options: CutFileWindowOptions, room: number): CutForModelResult {
  const headShare = Math.min(1, Math.max(0, options.headShare ?? 0.3))
  const headBudget = Math.min(room, Math.max(1, Math.floor(room * headShare)))
  const tailBudget = room - headBudget

  let headEnd = safeEdge(headChunk, findBlockHeadEnd(headChunk, headBudget), 'head')
  let headRaw = headChunk.slice(0, headEnd)
  let syntheticCloseFence = ''
  const headFence = fenceStateOf(headRaw)
  if (headFence.open) {
    if (headFence.openedLineStart >= Math.floor(headBudget * 0.25)) {
      headEnd = headFence.openedLineStart > 0 && headChunk[headFence.openedLineStart - 1] === '\n'
        ? headFence.openedLineStart - 1
        : headFence.openedLineStart
      headRaw = headChunk.slice(0, headEnd)
    } else {
      syntheticCloseFence = `\n${headFence.char.repeat(headFence.length)}`
    }
  }

  let tailRaw = ''
  if (tailBudget > 0 && tailChunk.length > 0) {
    const tailStart = safeEdge(tailChunk, findBlockTailStart(tailChunk, 0, tailBudget), 'tail')
    tailRaw = tailChunk.slice(tailStart)
  }

  const headTrimmed = headChunk.slice(0, safeEdge(headChunk, headRaw.trimEnd().length, 'head'))
  const tailTrimmed = tailRaw.replace(/^\n+/, '')
  const head = clampLinesInBlock(headTrimmed, options.maxLineChars, 'head')
  const tail = clampLinesInBlock(tailTrimmed, options.maxLineChars, 'tail')
  const headLines = lineCountOf(headTrimmed)
  const tailLines = lineCountOf(tailTrimmed)
  const headBytes = Buffer.byteLength(headTrimmed) - head.omittedBytes
  const tailBytes = Buffer.byteLength(tailTrimmed) - tail.omittedBytes
  const shownBytes = headBytes + tailBytes
  const omittedBytes = Math.max(0, totalBytes - shownBytes)
  const info: CutPointInfo = {
    headEndIndex: headBytes,
    tailStartIndex: totalBytes - tailBytes,
    headLines: completeHeadLines(headChunk, headTrimmed, head.firstClampedLine),
    tailLines,
    totalLines: headLines + tailLines,
    omittedChars: omittedBytes,
    omittedLines: 0,
    omittedBytes,
    shownChars: shownBytes,
    totalChars: totalBytes,
  }
  const road = typeof options.road === 'function' ? options.road(info) : options.road
  const marker = formatCutMarker({
    omitted: formatFileSize(omittedBytes),
    shown: formatFileSize(shownBytes),
    total: formatFileSize(totalBytes),
    noun: options.noun,
    road,
    note: options.note,
  })
  const headOut = head.text + syntheticCloseFence
  const tailOut = tail.text
  const assembled = tailOut === '' ? `${headOut}\n${marker}` : `${headOut}\n${marker}\n${tailOut}`
  return {
    text: assembled,
    head: headOut,
    tail: tailOut,
    cut: true,
    headEndIndex: info.headEndIndex,
    tailStartIndex: info.tailStartIndex,
    shownChars: shownBytes,
    omittedChars: omittedBytes,
    omittedLines: 0,
    totalChars: totalBytes,
    totalLines: headLines + tailLines,
    marker,
  }
}

export function cutForModel(text: string, options: CutForModelOptions): CutForModelResult {
  const maxChars = Math.max(1, Math.floor(options.maxChars))
  if (options.mode === 'line') return lineModeCut(text, { ...options, maxChars })

  const totalLines = lineCountOf(text)
  const render = (room: number) => blockWindow(text, options, totalLines, room)
  const withinBytes = options.maxBytes === undefined || Buffer.byteLength(text, 'utf8') <= options.maxBytes
  if (text.length <= maxChars && withinBytes) {
    const clamped = clampLinesInBlock(text, options.maxLineChars)
    if (clamped.text.length > maxChars) return fitPreview(options, render)
    return {
      text: clamped.text,
      head: clamped.text,
      tail: '',
      cut: clamped.omittedChars > 0,
      headEndIndex: text.length,
      tailStartIndex: text.length,
      shownChars: text.length - clamped.omittedChars,
      omittedChars: clamped.omittedChars,
      omittedLines: 0,
      totalChars: text.length,
      totalLines,
      marker: '',
    }
  }

  return options.preserveHeadRaw ? render(maxChars) : fitPreview(options, render)
}

function blockWindow(text: string, options: CutForModelOptions, totalLines: number, room: number): CutForModelResult {
  const headShare = Math.min(1, Math.max(0, options.headShare ?? 0.6))
  const headBudget = Math.min(room, Math.max(1, Math.floor(room * headShare)))
  const tailBudget = room - headBudget

  let headEnd = safeEdge(text, findBlockHeadEnd(text, headBudget, headShare >= 1 ? options.maxBytes : undefined), 'head')
  let headRaw = text.slice(0, headEnd)
  let syntheticCloseFence = ''
  const headFence = fenceStateOf(headRaw)
  if (headFence.open) {
    if (headFence.openedLineStart >= Math.floor(headBudget * 0.25)) {
      headEnd = headFence.openedLineStart > 0 && text[headFence.openedLineStart - 1] === '\n'
        ? headFence.openedLineStart - 1
        : headFence.openedLineStart
      headRaw = text.slice(0, headEnd)
    } else if (!options.preserveHeadRaw) {
      syntheticCloseFence = `\n${headFence.char.repeat(headFence.length)}`
    }
  }

  let tailStart = text.length
  let tailRaw = ''
  let syntheticOpenFence = ''
  if (tailBudget > 0 && headEnd < text.length) {
    tailStart = safeEdge(text, findBlockTailStart(text, headEnd, tailBudget), 'tail')
    tailRaw = text.slice(tailStart)
    const stateBeforeTail = fenceStateOf(text.slice(0, tailStart))
    if (stateBeforeTail.open) {
      const closeRe = new RegExp(`^\\s*${stateBeforeTail.char}{${stateBeforeTail.length},}\\s*$`, 'm')
      const closeMatch = closeRe.exec(tailRaw)
      if (closeMatch !== null) {
        const afterClose = closeMatch.index + closeMatch[0].length + (tailRaw[closeMatch.index + closeMatch[0].length] === '\n' ? 1 : 0)
        if (afterClose <= Math.floor(tailRaw.length * 0.5)) {
          tailStart = safeEdge(text, tailStart + afterClose, 'tail')
          tailRaw = text.slice(tailStart)
        } else {
          syntheticOpenFence = `${stateBeforeTail.char.repeat(stateBeforeTail.length)}\n`
        }
      } else {
        syntheticOpenFence = `${stateBeforeTail.char.repeat(stateBeforeTail.length)}\n`
      }
    }
  }

  headEnd = safeEdge(text, options.preserveHeadRaw ? headEnd : headRaw.trimEnd().length, 'head', options.preserveHeadRaw)
  headRaw = text.slice(0, headEnd)
  tailRaw = tailRaw.replace(/^\n+/, '')
  tailStart = text.length - tailRaw.length
  const head = clampLinesInBlock(headRaw, options.maxLineChars, options.preserveHeadRaw ? undefined : 'head')
  const tail = clampLinesInBlock(tailRaw, options.maxLineChars, 'tail')
  const headLines = lineCountOf(headRaw)
  const tailLines = lineCountOf(tailRaw)
  const shownChars = headRaw.length + tailRaw.length - head.omittedChars - tail.omittedChars
  const omittedChars = text.length - shownChars
  const omittedLines = Math.max(0, totalLines - headLines - tailLines)
  const shownBytes = Buffer.byteLength(headRaw) + Buffer.byteLength(tailRaw) - head.omittedBytes - tail.omittedBytes
  const omittedBytes = options.totalBytes !== undefined
    ? Math.max(0, options.totalBytes - shownBytes)
    : Buffer.byteLength(text.slice(headEnd, tailStart)) + head.omittedBytes + tail.omittedBytes

  const info: CutPointInfo = {
    headEndIndex: headEnd,
    tailStartIndex: tailStart,
    headLines: completeHeadLines(text, headRaw, head.firstClampedLine),
    tailLines,
    totalLines,
    omittedChars,
    omittedLines,
    omittedBytes,
    shownChars,
    totalChars: text.length,
  }
  const road = typeof options.road === 'function' ? options.road(info) : options.road
  const useBytes = options.totalBytes !== undefined
  const marker = formatCutMarker({
    omitted: omittedLabel(info, useBytes),
    shown: useBytes ? formatFileSize(shownBytes) : shownChars.toLocaleString('en-US'),
    total: useBytes ? formatFileSize(options.totalBytes!) : text.length.toLocaleString('en-US'),
    noun: options.noun,
    road,
    note: options.note,
  })

  const headOut = head.text + syntheticCloseFence
  const tailOut = tail.text === '' ? '' : syntheticOpenFence + tail.text
  const assembled = tailOut === '' ? `${headOut}\n${marker}` : `${headOut}\n${marker}\n${tailOut}`

  return {
    text: options.preserveHeadRaw ? headOut : assembled,
    head: headOut,
    tail: tailOut,
    cut: true,
    headEndIndex: headEnd,
    tailStartIndex: tailStart,
    shownChars,
    omittedChars,
    omittedLines,
    totalChars: text.length,
    totalLines,
    marker,
  }
}

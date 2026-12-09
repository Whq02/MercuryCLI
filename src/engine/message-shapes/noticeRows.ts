import { crewElement, crewFrameJson } from './crewFrames.js'
import { TASK_NOTIFICATION_TAG } from './messageTags.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { WORKLOAD_CRON, type Workload } from '../../models/roads/workloadContext.js'
import { ADVISOR_NOTE_HEAD, ADVISOR_NOTE_TAIL } from './text.js'
import { outsideReportHeading, type OutsideReportOrigin } from './outsideReport.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export type SaturnOrigin = {
  kind: 'saturn'
  fire: 'wake' | 'cron'
  firedAt: string
  scheduleId?: string
  title?: string
  spelling?: string
  reason?: string
  heldSince?: string
  heldWhy?: 'window' | 'parked'
}

export type AdvisorOrigin = {
  kind: 'advisor'
  model: string
  minutes: number
  at: string
  ask?: true
}

export type NoticeBlock =
  | { kind: 'monitor'; taskId: string; name: string; lines: string[]; count?: number; last?: string }
  | { kind: 'notice'; lines: string[] }
  | { kind: 'crew-board'; name: string; postKind: string; lines: string[]; cloud?: { target?: string } }
  | { kind: 'task'; plate: string; outcome?: string; status: string; lines: string[]; count?: number | null }
  | { kind: 'saturn'; origin: SaturnOrigin; lines: string[] }
  | { kind: 'advisor'; origin: AdvisorOrigin; lines: string[] }
  | { kind: 'outside-report'; origin: OutsideReportOrigin; lines: string[] }

const MONITOR_PLATE_NAME = 'Monitor'
const PLAIN_NOTICE_WORD = 'notice'
const SATURN_PLATE_NAME = 'Saturn'
const ADVISOR_PLATE_NAME = 'advisor'
const SATURN_WAKE_WORD = 'self-paced wake'
const SATURN_SCHEDULE_WORD = 'schedule'
export const ROW_SECOND_CLOCK_GAP_MS = 60_000
const WAKE_REASON_LINE = /^\[self-paced wake — why you woke: [^\n]*\]\n*/
const WAKE_SPELLING = /^in ~(\d+)s$/
const MINUTE_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']
const TENS_WORDS: Record<number, string> = { 30: 'thirty', 40: 'forty', 50: 'fifty', 60: 'sixty' }

export function wakeDelaySpelling(delaySeconds: number): string {
  return `in ~${delaySeconds}s`
}

export function wakeDelayOfSpelling(spelling: string | undefined): number | null {
  const match = spelling === undefined ? null : WAKE_SPELLING.exec(spelling)
  return match === null ? null : Number(match[1])
}

function cadenceWords(delaySeconds: number): string {
  if (!Number.isFinite(delaySeconds) || delaySeconds <= 0) return ''
  if (delaySeconds % 60 !== 0) return `${delaySeconds}-second cadence`
  const minutes = delaySeconds / 60
  const word = MINUTE_WORDS[minutes] ?? TENS_WORDS[minutes] ?? String(minutes)
  return `${word}-minute cadence`
}

export function isSaturnOrigin(origin: unknown): origin is SaturnOrigin {
  if (typeof origin !== 'object' || origin === null) return false
  const o = origin as Record<string, unknown>
  return o.kind === 'saturn' && (o.fire === 'wake' || o.fire === 'cron') && typeof o.firedAt === 'string'
}

export function isBuildNoticeOrigin(origin: unknown): boolean {
  return typeof origin === 'object' && origin !== null && (origin as { kind?: unknown }).kind === 'build-behind'
}

export function isAdvisorOrigin(origin: unknown): origin is AdvisorOrigin {
  if (typeof origin !== 'object' || origin === null) return false
  const o = origin as Record<string, unknown>
  return o.kind === 'advisor' && typeof o.model === 'string' && typeof o.minutes === 'number' && typeof o.at === 'string'
}

export type SaturnQueueStamp = { origin: SaturnOrigin; workload: Workload }

export function saturnQueueStamp(origin: unknown): SaturnQueueStamp | Record<never, never> {
  return isSaturnOrigin(origin) ? { origin, workload: WORKLOAD_CRON } : {}
}

export type ScreenCommandOrigin = { kind: 'screen-command'; command: string }

export function isScreenCommandOrigin(origin: unknown): origin is ScreenCommandOrigin {
  if (typeof origin !== 'object' || origin === null) return false
  const o = origin as Record<string, unknown>
  return o.kind === 'screen-command' && typeof o.command === 'string' && /^[a-z0-9-]{1,64}$/.test(o.command)
}

export function screenCommandQueueStamp(origin: unknown): { origin: ScreenCommandOrigin; isMeta: true } | Record<never, never> {
  return isScreenCommandOrigin(origin) ? { origin: { kind: 'screen-command', command: origin.command }, isMeta: true } : {}
}

function clockOf(iso: string | undefined): string | null {
  if (iso === undefined) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function lowerFirst(words: string): string {
  return words.length > 1 && words[1] === words[1]!.toLowerCase() ? words[0]!.toLowerCase() + words.slice(1) : words
}

function saturnFirstLine(origin: SaturnOrigin, rowStamp?: string): string {
  const parts: string[] = []
  if (origin.fire === 'wake') {
    parts.push(SATURN_WAKE_WORD)
    const delay = wakeDelayOfSpelling(origin.spelling)
    const cadence = delay === null ? '' : cadenceWords(delay)
    if (cadence !== '') parts.push(cadence)
    else if (origin.spelling !== undefined && origin.spelling !== '') parts.push(lowerFirst(origin.spelling))
    if (origin.reason !== undefined && origin.reason.trim() !== '') parts.push(`reason: ${origin.reason.replace(/[\r\n]+/g, ' ').trim()}`)
  } else {
    const title = origin.title?.trim() ?? ''
    if (title !== '') parts.push(title)
    else parts.push(origin.scheduleId !== undefined && origin.scheduleId !== '' ? `${SATURN_SCHEDULE_WORD} ${origin.scheduleId}` : SATURN_SCHEDULE_WORD)
    if (origin.spelling !== undefined && origin.spelling !== '') parts.push(lowerFirst(origin.spelling))
  }
  const held = clockOf(origin.heldSince)
  if (held !== null) {
    const why = origin.heldWhy === 'window' ? ' · the usage window was closed' : origin.heldWhy === 'parked' ? ' · the session was parked' : ''
    parts.push(`held since ${held}${why}`)
    return parts.join(' · ')
  }
  const fired = clockOf(origin.firedAt)
  const gap = Date.parse(rowStamp ?? '') - Date.parse(origin.firedAt)
  if (fired !== null && Number.isFinite(gap) && gap >= ROW_SECOND_CLOCK_GAP_MS) parts.push(`fired ${fired}`)
  return parts.join(' · ')
}

function saturnPromptLines(text: string): string[] {
  return noticeLines(text.replace(WAKE_REASON_LINE, ''))
}

export function saturnBlockOf(origin: SaturnOrigin, text: string): NoticeBlock {
  return { kind: 'saturn', origin, lines: saturnPromptLines(text) }
}

export function noticeCarriesOwnClock(block: NoticeBlock): boolean {
  return block.kind === 'saturn' || block.kind === 'advisor'
}

export function advisorMinutesWords(minutes: number): string {
  return `every ${minutes} minute${minutes === 1 ? '' : 's'}`
}

function advisorFirstLine(origin: AdvisorOrigin): string {
  return `${origin.model} · ${advisorMinutesWords(origin.minutes)}`
}

function advisorPromptLines(text: string): string[] {
  let body = text
  if (body.startsWith(ADVISOR_NOTE_HEAD)) body = body.slice(ADVISOR_NOTE_HEAD.length)
  const tailAt = body.lastIndexOf(ADVISOR_NOTE_TAIL)
  if (tailAt >= 0 && body.slice(tailAt + ADVISOR_NOTE_TAIL.length).trim() === '') body = body.slice(0, tailAt)
  return noticeLines(body)
}

export function advisorBlockOf(origin: AdvisorOrigin, text: string): NoticeBlock {
  return { kind: 'advisor', origin, lines: advisorPromptLines(text) }
}

const MONITOR_OPEN = /^<monitor task=("(?:[^"\\]|\\.)*") name=("(?:[^"\\]|\\.)*")(?: lines=(\d+) last=("(?:[^"\\]|\\.)*"))?>/
const MONITOR_CLOSE = '</monitor>'
const REMINDER_OPEN = '<system-reminder>'
const REMINDER_CLOSE = '</system-reminder>'

function unquote(json: string): string {
  try {
    const value: unknown = JSON.parse(json)
    return typeof value === 'string' ? value : json
  } catch {
    return json
  }
}

export function noticeLines(text: string): string[] {
  return stripTerminalControls(text)
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '')
}

function foldSameWatch(blocks: NoticeBlock[]): NoticeBlock[] {
  const out: NoticeBlock[] = []
  for (const block of blocks) {
    const last = out[out.length - 1]
    if (block.kind === 'monitor' && last !== undefined && last.kind === 'monitor' && last.taskId === block.taskId && last.name === block.name) {
      out[out.length - 1] = { ...last, lines: [...last.lines, ...block.lines], ...((last.count !== undefined || block.count !== undefined) ? { count: (last.count ?? last.lines.length) + (block.count ?? block.lines.length), last: block.last ?? block.lines.at(-1) ?? last.last } : {}) }
      continue
    }
    out.push(block)
  }
  return out
}

export function isMonitorText(text: string): boolean {
  return MONITOR_OPEN.test(text.replace(/^\s+/, ''))
}

export function wrappedNoticeBlocks(text: string): NoticeBlock[] | null {
  const blocks: NoticeBlock[] = []
  let rest = text.replace(/^\s+/, '')
  while (rest !== '') {
    const monitor = MONITOR_OPEN.exec(rest)
    if (monitor !== null) {
      const closeAt = rest.indexOf(MONITOR_CLOSE, monitor[0].length)
      if (closeAt === -1) return null
      blocks.push({ kind: 'monitor', taskId: unquote(monitor[1]!), name: unquote(monitor[2]!), lines: noticeLines(rest.slice(monitor[0].length, closeAt)), ...(monitor[3] !== undefined ? { count: Number(monitor[3]), last: stripTerminalControls(unquote(monitor[4]!)).replace(/[\r\n]+/g, ' ') } : {}) })
      rest = rest.slice(closeAt + MONITOR_CLOSE.length).replace(/^\s+/, '')
      continue
    }
    if (rest.startsWith(REMINDER_OPEN)) {
      const closeAt = rest.indexOf(REMINDER_CLOSE, REMINDER_OPEN.length)
      if (closeAt === -1) return null
      blocks.push({ kind: 'notice', lines: noticeLines(rest.slice(REMINDER_OPEN.length, closeAt)) })
      rest = rest.slice(closeAt + REMINDER_CLOSE.length).replace(/^\s+/, '')
      continue
    }
    return null
  }
  return blocks.length === 0 ? null : foldSameWatch(blocks)
}

export function crewBoardNotice(name: string, kind: string, text: string, cloud?: { target?: string }): string {
  return crewElement('crew-board', crewFrameJson({ name, kind, text, ...(cloud !== undefined ? { cloud: true, ...(cloud.target !== undefined ? { target: cloud.target } : {}) } : {}) }))
}

export function noticeOfText(text: string, fromNotificationLane: boolean): NoticeBlock[] | null {
  const board = /^<crew-board>([\s\S]*)<\/crew-board>$/.exec(text.trim())
  if (board) {
    try {
      const value = JSON.parse(board[1]!)
      if (typeof value.name === 'string' && typeof value.kind === 'string' && typeof value.text === 'string') {
        const cloud = value.cloud === true ? { ...(typeof value.target === 'string' && value.target ? { target: stripTerminalControls(value.target) } : {}) } : undefined
        return [{ kind: 'crew-board', name: stripTerminalControls(value.name), postKind: stripTerminalControls(value.kind), lines: noticeLines(value.text), ...(cloud !== undefined ? { cloud } : {}) }]
      }
    } catch (error) { passedOver(error) }
  }
  if (text.trimStart().startsWith(`<${TASK_NOTIFICATION_TAG}`)) return null
  const wrapped = wrappedNoticeBlocks(text)
  if (wrapped !== null) return wrapped
  if (!fromNotificationLane) return null
  const lines = noticeLines(text)
  return lines.length === 0 ? null : [{ kind: 'notice', lines }]
}

export function isNotificationLaneRow(row: { type?: string; attachment?: { type?: string; commandMode?: string } }): boolean {
  return row.type === 'attachment' && row.attachment?.type === 'queued_command' && row.attachment.commandMode === 'task-notification'
}

export function taskNoticeBlock(text: string): Extract<NoticeBlock, { kind: 'task' }> | null {
  const tag = (name: string): string | null => new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(text)?.[1]?.trim() ?? null
  const summary = tag('summary')
  if (!summary) return null
  const status = tag('status') ?? ''
  const background = /^Background command "([\s\S]*?)"(?: (.*))?$/.exec(summary)
  const crewmate = /^(?:Agent|Crewmate) "([\s\S]*?)"(?: (.*))?$/.exec(summary)
  const result = tag('result') ?? tag('message')
  const outcome = background ? status === 'completed' ? 'done' : status === 'killed' ? 'stopped' : status || background[2] || ''
    : crewmate ? status === 'killed' ? 'stopped' : status
    : ''
  const plate = background ? `[Background] ${background[1]}` : crewmate ? `[Crewmate] ${crewmate[1]}` : summary
  const details = result ?? [summary, tag('command'), tag('output-file')].filter(Boolean).join('\n')
  return { kind: 'task', plate, ...(outcome ? { outcome } : {}), status, lines: noticeLines(details), ...(background && result === null ? { count: null } : {}) }
}

export function hasNoticeFold(row: { type?: string; subtype?: string; lifecycle?: { kind: string; result?: string }; isMeta?: boolean; origin?: unknown; message?: { content?: unknown }; attachment?: { type?: string; commandMode?: string; prompt?: unknown; origin?: unknown } }): boolean {
  if (row.isMeta === true) return false
  if (row.type === 'system') return row.subtype === 'crew_chat' && row.lifecycle?.kind === 'parked' && noticeLines(row.lifecycle.result ?? '').length > 0
  const lane = isNotificationLaneRow(row)
  const origin = row.type === 'attachment' ? row.attachment?.origin : row.origin
  if (isBuildNoticeOrigin(origin)) return false
  const content = row.type === 'attachment' ? row.attachment?.prompt : row.message?.content
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []) : []
  return texts.some(text => {
    if (isSaturnOrigin(origin)) return saturnPromptLines(text).length > 0
    if (text.trimStart().startsWith(`<${TASK_NOTIFICATION_TAG}`)) return (taskNoticeBlock(text)?.lines.length ?? 0) > 0
    return noticeOfText(text, lane)?.some(block => block.lines.length > 0 && (lane || block.kind === 'monitor')) ?? false
  })
}

export function noticePlate(block: NoticeBlock, rowStamp?: string): string {
  if (block.kind === 'outside-report') return outsideReportHeading(block.origin.sender)
  if (block.kind === 'task') return block.plate
  if (block.kind === 'crew-board') {
    const origin = block.cloud !== undefined ? (block.cloud.target ? ` · cloud · ${block.cloud.target} · outside this computer` : ' · cloud · outside this computer') : ''
    return `[Crewboard] ${block.name}${origin} · ${block.postKind} · ${block.lines.join(' ')}`.replace(/[\r\n]+/g, ' ')
  }
  if (block.kind === 'notice') return PLAIN_NOTICE_WORD
  if (block.kind === 'saturn') return `[${SATURN_PLATE_NAME}] · ${saturnFirstLine(block.origin, rowStamp)}`
  if (block.kind === 'advisor') return `[${ADVISOR_PLATE_NAME}] · ${advisorFirstLine(block.origin)}`
  return block.name === '' ? `[${MONITOR_PLATE_NAME}]` : `[${MONITOR_PLATE_NAME}] ${block.name}`
}

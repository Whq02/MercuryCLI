import {
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_NOTIFICATION_TAG,
} from '../../engine/message-shapes/messageTags.js'
import { BACKGROUND_BASH_SUMMARY_PREFIX } from '../../engine/tasks/local-shell/shellTask.js'
import type {
  AttachmentMessage,
  NormalizedUserMessage,
  RenderableMessage,
} from '../../engine/message-shapes/message.js'
import { isFullscreenEnvEnabled } from '../fullscreen-layout/fullscreen.js'
import { extractTag } from '../../engine/message-shapes/text.js'

export const FOLDED_COUNT_TAG = 'folded'

type ShellOutcome = 'completed' | 'failed' | 'killed'

interface ShellNotice {
  message: RenderableMessage
  shape: 'attachment' | 'user'
  status: ShellOutcome
  detail: string
  text: string
  queued: boolean
}

type NoticeText = { text: string; shape: 'attachment' | 'user' }

function noticeTexts(msg: RenderableMessage): NoticeText[] {
  if (msg.type === 'user') {
    const texts = msg.message.content.filter(block => block.type === 'text')
    if (texts.length === 0 || msg.message.content[0]?.type !== 'text') return []
    return texts.map(block => ({ text: (block as { text: string }).text, shape: 'user' as const }))
  }
  if (msg.type === 'attachment') {
    const att = msg.attachment as { type?: string; commandMode?: string; prompt?: unknown }
    if (att.type !== 'queued_command' || att.commandMode !== 'task-notification') return []
    const prompt = att.prompt
    const text =
      typeof prompt === 'string'
        ? prompt
        : Array.isArray(prompt)
          ? prompt
              .map(block => ((block as { type?: string }).type === 'text' ? ((block as { text?: string }).text ?? '') : ''))
              .join('\n')
          : ''
    return [{ text, shape: 'attachment' }]
  }
  return []
}

function shellNoticeIn(msg: RenderableMessage, found: NoticeText): ShellNotice | null {
  if (!found.text.includes(`<${TASK_NOTIFICATION_TAG}`)) return null
  const status = extractTag(found.text, STATUS_TAG)
  if (status !== 'completed' && status !== 'failed' && status !== 'killed') return null
  const summary = extractTag(found.text, SUMMARY_TAG) ?? ''
  if (!summary.startsWith(BACKGROUND_BASH_SUMMARY_PREFIX)) return null
  return {
    message: msg,
    shape: found.shape,
    status,
    detail: summary.slice(BACKGROUND_BASH_SUMMARY_PREFIX.length).trim(),
    text: found.text,
    queued: (msg as { queued?: true }).queued === true,
  }
}

export function shellNoticesOf(msg: RenderableMessage): ShellNotice[] {
  const notices: ShellNotice[] = []
  for (const found of noticeTexts(msg)) {
    const notice = shellNoticeIn(msg, found)
    if (notice === null) return []
    notices.push(notice)
  }
  return notices
}

function titleOf(detail: string): string {
  const m = /^("[^"]*") (?:completed|ended|failed|was stopped)(.*)$/.exec(detail)
  return m ? `${m[1]}${m[2] ?? ''}` : detail
}

export function foldedSummary(run: readonly ShellNotice[]): string {
  const done = run.filter(n => n.status === 'completed').length
  const failed = run.filter(n => n.status === 'failed')
  const stopped = run.filter(n => n.status === 'killed')
  const queued = run[0]?.queued === true
  if (!queued && failed.length === 0 && stopped.length === 0) return `${run.length} background commands completed`
  const parts = [queued ? `${run.length} queued for the next turn` : `${run.length} background commands`]
  if (done > 0) parts.push(`${done} done`)
  if (failed.length > 0) parts.push(`${failed.length} failed`)
  if (stopped.length > 0) parts.push(`${stopped.length} stopped`)
  const named = [...failed, ...stopped].map(n => titleOf(n.detail))
  return parts.join(' · ') + (named.length > 0 ? ` — ${named.join(', ')}` : '')
}

const FOLDED_WORD_STATUS: Record<string, ShellOutcome> = { done: 'completed', completed: 'completed', failed: 'failed', stopped: 'killed' }

export function foldedSummaryRuns(summary: string): Array<{ text: string; status: ShellOutcome | null }> {
  const cut = summary.indexOf(' — ')
  const head = cut < 0 ? summary : summary.slice(0, cut)
  const runs = head.split(/(\d+ (?:done|failed|stopped)|completed$)/).filter(text => text !== '').map(text => ({ text, status: FOLDED_WORD_STATUS[text.replace(/^\d+ /, '')] ?? null }))
  return cut < 0 ? runs : [...runs, { text: summary.slice(cut), status: null }]
}

function foldedRow(run: readonly ShellNotice[]): RenderableMessage {
  const first = run[0]!
  const status: ShellOutcome = run.some(n => n.status === 'failed')
    ? 'failed'
    : run.some(n => n.status === 'killed')
      ? 'killed'
      : 'completed'
  const body =
    `<${TASK_NOTIFICATION_TAG}><${STATUS_TAG}>${status}</${STATUS_TAG}>` +
    `<${SUMMARY_TAG}>${foldedSummary(run)}</${SUMMARY_TAG}>` +
    `<${FOLDED_COUNT_TAG}>${run.length}</${FOLDED_COUNT_TAG}>` +
    `<result>${run.map(notice => extractTag(notice.text, 'result') ?? extractTag(notice.text, SUMMARY_TAG) ?? notice.text).join('\n')}</result>` +
    `</${TASK_NOTIFICATION_TAG}>`
  if (first.shape === 'attachment') {
    const template = first.message as AttachmentMessage
    return { ...template, attachment: { ...template.attachment, prompt: body } } as RenderableMessage
  }
  const template = first.message as NormalizedUserMessage
  return {
    ...template,
    message: {
      role: 'user',
      content: [{ type: 'text', text: body }],
    },
  }
}

export function foldShellNotices(
  messages: RenderableMessage[],
  verbose: boolean,
): RenderableMessage[] {
  if (!isFullscreenEnvEnabled() || verbose) return messages
  const result: RenderableMessage[] = []
  const run: ShellNotice[] = []
  const flush = (): void => {
    if (run.length === 1) result.push(run[0]!.message)
    else if (run.length > 1) result.push(foldedRow(run))
    run.length = 0
  }
  for (const message of messages) {
    const notices = shellNoticesOf(message)
    if (notices.length === 0) {
      flush()
      result.push(message)
    } else {
      if (run.length && run[0]!.queued !== notices[0]!.queued) flush()
      for (const notice of notices) run.push(notice)
    }
  }
  flush()
  return result
}

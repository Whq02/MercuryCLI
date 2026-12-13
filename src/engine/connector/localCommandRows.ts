import type { Message } from '../message-shapes/message.js'
import { COMMAND_MESSAGE_TAG, COMMAND_NAME_TAG, LOCAL_COMMAND_CAVEAT_TAG, LOCAL_COMMAND_STDERR_TAG, LOCAL_COMMAND_STDOUT_TAG } from '../message-shapes/messageTags.js'

function textOf(row: Message | undefined): string {
  if (row?.type === 'user' && typeof row.message.content === 'string') return row.message.content
  if (row?.type === 'system' && row.subtype === 'local_command') return row.content
  return ''
}

export function isAnsweredLocalCommand(echo: Message | undefined, output: Message | undefined): boolean {
  const text = textOf(echo)
  const answer = textOf(output)
  return (text.startsWith(`<${COMMAND_MESSAGE_TAG}>`) || text.startsWith(`<${COMMAND_NAME_TAG}>`)) && (answer.startsWith(`<${LOCAL_COMMAND_STDOUT_TAG}>`) || answer.startsWith(`<${LOCAL_COMMAND_STDERR_TAG}>`))
}

type FoldHead = 'line' | 'summary' | null

function foldHeadAfter(head: FoldHead, row: Message): FoldHead {
  if (row.type === 'system' && row.subtype === 'compact_boundary') return 'line'
  if (head !== null && row.type === 'user' && (row.isCompactSummary === true || row.isTurnAsk === true)) return 'summary'
  return head === 'line' && row.type === 'attachment' ? 'line' : null
}

export function placeLocalCommandRows(rows: readonly Message[]): readonly Message[] {
  const placed: Array<{ at: number; rows: readonly Message[] }> = []
  let moved = false
  let floor = 0
  let head: FoldHead = 'summary'
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i]!
    const caveat = textOf(first).startsWith(`<${LOCAL_COMMAND_CAVEAT_TAG}>`)
    const echoAt = i + (caveat ? 1 : 0)
    const at = Date.parse(first.timestamp)
    if (isAnsweredLocalCommand(rows[echoAt], rows[echoAt + 1])) {
      const count = caveat ? 3 : 2
      const group = { at, rows: rows.slice(i, i + count) }
      const before = placed.findIndex((entry, index) => index >= floor && entry.at > at)
      if (before >= 0) {
        placed.splice(before, 0, group)
        moved = true
      } else placed.push(group)
      i += count - 1
      head = null
    } else {
      placed.push({ at, rows: [first] })
      head = foldHeadAfter(head, first)
      if (head !== null) floor = placed.length
    }
  }
  return moved ? placed.flatMap(entry => entry.rows) : rows
}

import { validateUuid } from '../../../platform/primitives/uuid.js'
import { toAgentId } from '../../../sessions/transcripts/ids.js'
import { crewmateTranscriptBeside } from '../../../sessions/transcripts/paths.js'
import { recordedCrewmateCall } from '../../../sessions/transcripts/recordFacts.js'
import { historyHead, historyLines, sealedExtents } from '../../../sessions/transcripts/historyParts.js'
import { recordToEntry } from '../../../sessions/fabric/entryCodec.js'
import { bodyShapeIssue, validateRecord } from '../../../sessions/fabric/validate.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

type ChildCall = { readonly agentId: string; readonly tool: string; readonly input: Record<string, unknown> | null }
export type StoredRecord = { readonly at: string; readonly row: Readonly<Record<string, unknown>>; readonly start: number; readonly bytes: number; readonly childCall?: ChildCall }

export type TranscriptRead = { readonly records: readonly StoredRecord[]; readonly next: number; readonly more: boolean; readonly there: boolean; readonly first: number; readonly ended: boolean; readonly whole: boolean }

const NEWLINE = 0x0a

function recordOf(line: Buffer, start: number): StoredRecord | null {
  try {
    const checked = validateRecord(JSON.parse(line.toString('utf8')))
    if (!checked.ok || bodyShapeIssue(checked.record) !== null) return null
    return { at: checked.record.occurredAt, row: recordToEntry(checked.record), start, bytes: line.length }
  } catch (error) {
    passedOver(error)
    return null
  }
}

function childCallOf(parent: string, row: StoredRecord['row']): ChildCall | undefined {
  const child = row.child as { agentId?: unknown; messageUuid?: unknown } | null
  const agentId = typeof child?.agentId === 'string' && !/[\\/]/.test(child.agentId) ? toAgentId(child.agentId) : null
  const messageUuid = validateUuid(child?.messageUuid)
  if (agentId === null || typeof row.callId !== 'string' || typeof row.tool !== 'string') return undefined
  if (messageUuid !== null) {
    const call = recordedCrewmateCall(crewmateTranscriptBeside(parent, agentId), { agentId, messageUuid }, row.callId)
    if (call) return { agentId, ...call }
  }
  return { agentId, tool: row.tool, input: null }
}

export function readTranscript(file: string, from: number, budgetBytes: number): TranscriptRead {
  const head = historyHead(file)
  const there = head.ino !== undefined
  const first = sealedExtents(head)[0]?.before ?? head.before
  const start = Math.max(from, first)
  const records: StoredRecord[] = []
  let next = start
  for (const line of historyLines(file, start, Infinity, head)) {
    if (line[line.length - 1] !== NEWLINE) break
    const record = recordOf(line, next)
    if (record?.row.type === 'ask' && record.row.step === 'raised' && record.row.child !== undefined) {
      const childCall = childCallOf(file, record.row)
      if (childCall) records.push({ ...record, childCall })
    } else if (record !== null) records.push(record)
    next += line.length
    if (next - start >= budgetBytes) return { records, next, more: true, there, first, ended: false, whole: false }
  }
  const ended = there && next === head.before + head.end - head.start
  return { records, next, more: false, there, first, ended, whole: ended && first === 0 }
}

export function recordAt(file: string, start: number, bytes: number): StoredRecord | null {
  try {
    const [line] = historyLines(file, start, start + bytes)
    return line !== undefined && line.length === bytes && line[bytes - 1] === NEWLINE ? recordOf(line, start) : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

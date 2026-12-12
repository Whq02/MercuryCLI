import { historyHead, historyLines, sealedExtents } from '../../../sessions/transcripts/historyParts.js'
import { recordToEntry } from '../../../sessions/fabric/entryCodec.js'
import { bodyShapeIssue, validateRecord } from '../../../sessions/fabric/validate.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export type StoredRecord = { readonly at: string; readonly row: Readonly<Record<string, unknown>> }

export type TranscriptRead = { readonly records: readonly StoredRecord[]; readonly next: number; readonly more: boolean }

const NEWLINE = 0x0a

function recordOf(line: Buffer): StoredRecord | null {
  try {
    const checked = validateRecord(JSON.parse(line.toString('utf8')))
    if (!checked.ok || bodyShapeIssue(checked.record) !== null) return null
    return { at: checked.record.occurredAt, row: recordToEntry(checked.record) }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function readTranscript(file: string, from: number, budgetBytes: number): TranscriptRead {
  const head = historyHead(file)
  const first = sealedExtents(head)[0]?.before ?? head.before
  const start = Math.max(from, first)
  const records: StoredRecord[] = []
  let next = start
  for (const line of historyLines(file, start, Infinity, head)) {
    if (line[line.length - 1] !== NEWLINE) break
    next += line.length
    const record = recordOf(line)
    if (record !== null) records.push(record)
    if (next - start >= budgetBytes) return { records, next, more: true }
  }
  return { records, next, more: false }
}

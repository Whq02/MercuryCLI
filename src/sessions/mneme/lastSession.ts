import { sliceHeadAtGrapheme } from '../../platform/text/textSegments.js'
import { HOLDERS_THAT_LEFT } from '../../engine/message-shapes/turnCut.js'
import { extractLastJsonStringField, LITE_READ_BUF_SIZE } from '../transcripts/sessionStoragePortable.js'
import { getTranscriptPathForSession } from '../transcripts/paths.js'
import { readTranscriptTailSync } from '../transcripts/transcriptReader.js'
import { hostedTitleOf } from './ledger.js'
import type { LedgerEntry } from './types.js'

const TITLE_CAP = 80
const REQUEST_LABEL_CAP = 200
const ENDINGS: Record<string, string> = { completed: 'done', failed: 'failed', interrupted: 'stopped by the person' }

export type LastSessionFacts = { title: string | null; request: string | null; ending: string | null }

function endingOf(tail: string): string | null {
  const lines = tail.split('\n')
  const end = lines.findLastIndex(line => line.includes('"metaKind":"turn-end"'))
  const status = end < 0 ? undefined : extractLastJsonStringField(lines[end]!, 'status')
  if (status === undefined) return null
  const start = lines.findLastIndex((line, index) => index < end && line.includes('"metaKind":"turn-start"'))
  const cutLines = status === 'failed' ? lines.slice(start + 1) : []
  const holderLeft = HOLDERS_THAT_LEFT.find(left => cutLines.some(line => line.includes(`: ${left.words}]`)))
  return holderLeft?.stopped ?? ENDINGS[status] ?? `ended on ${status}`
}

export function lastSessionFacts(
  sessionId: string,
  tailOf: (path: string) => string = path => readTranscriptTailSync(path, LITE_READ_BUF_SIZE),
  hostedTitle: (sessionId: string) => string | null = hostedTitleOf,
): LastSessionFacts {
  const tail = tailOf(getTranscriptPathForSession(sessionId))
  return {
    title: extractLastJsonStringField(tail, 'customTitle') ?? hostedTitle(sessionId),
    request: extractLastJsonStringField(tail, 'lastPrompt') ?? null,
    ending: endingOf(tail),
  }
}

function quoted(text: string, cap: number): string {
  return text.length > cap ? `${JSON.stringify(`${sliceHeadAtGrapheme(text, cap).trim()}…`)} (clipped)` : JSON.stringify(text)
}

export function lastSessionLines(last: LedgerEntry, facts: LastSessionFacts, stamp: (iso: string) => string, leftForThisOne = false): string[] {
  const when = leftForThisOne ? 'ended as this one started' : last.endedAt === null ? 'never closed its entry' : `ended ${stamp(last.endedAt)}`
  const lines = [`The last session (${last.ordinal}) ${when}${facts.ending === null ? '' : `, ${facts.ending}`}.`]
  const title = facts.title === null || facts.title.trim() === '' ? null : quoted(facts.title, TITLE_CAP)
  const request = facts.request === null || facts.request.trim() === '' ? null : quoted(facts.request, REQUEST_LABEL_CAP)
  if (title !== null && request !== null) lines.push(`It was titled ${title} and its last request was ${request}.`)
  else if (title !== null) lines.push(`It was titled ${title}.`)
  else if (request !== null) lines.push(`Its last request was ${request}.`)
  return lines
}

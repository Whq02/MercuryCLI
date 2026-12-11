import { basename } from 'node:path'
import { missingHistoryPart } from './historyParts.js'
import { getTranscriptPath } from './paths.js'

const told = new Set<string>()

export function untoldMissingHistoryLines(): string[] {
  const missing = missingHistoryPart(getTranscriptPath())
  if (missing === null || told.has(missing)) return []
  told.add(missing)
  return [`Older history of this session is not on this computer (history/${basename(missing)}). The session goes on from its last fold; what came before cannot be reopened.`]
}

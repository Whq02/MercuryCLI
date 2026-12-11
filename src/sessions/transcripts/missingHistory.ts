import { basename } from 'node:path'
import { passedOver } from '../../platform/errors/passedOver.js'
import { missingHistoryPart } from './historyParts.js'
import { getTranscriptPath } from './paths.js'

const told = new Set<string>()

function missingPart(): string | null {
  try {
    return missingHistoryPart(getTranscriptPath())
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function untoldMissingHistoryLines(): string[] {
  const missing = missingPart()
  if (missing === null || told.has(missing)) return []
  told.add(missing)
  return [`Older history of this session is not on this computer (history/${basename(missing)}). The session goes on from its last fold; what came before cannot be reopened.`]
}

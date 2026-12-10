import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getMercuryTempDir } from '../../platform/files/mercuryTempDir.js'
import { SQLITE_ROW_NOT_CHECKPOINTED } from '../kit/sqliteRowTarget.js'

export const PREVIOUS_ROW_INLINE_CHARS = 4000

export function previousRowArtifact(text: string): string {
  return join(getMercuryTempDir(), 'query-results', `sqlite-row-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`, 'row.json')
}

export function sqliteRowRewindNote(previous: string | null): string {
  if (previous === null || previous === '') return 'Not checkpointed: a rewind will not remove this row.'
  const file = previousRowArtifact(previous)
  if (previous.length > PREVIOUS_ROW_INLINE_CHARS || existsSync(file)) return `${SQLITE_ROW_NOT_CHECKPOINTED} The row was ${previous.length.toLocaleString('en-US')} characters: kept whole at ${file}.`
  return `${SQLITE_ROW_NOT_CHECKPOINTED} The row was:\n${previous.trimEnd()}`
}

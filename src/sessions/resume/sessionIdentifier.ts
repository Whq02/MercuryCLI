import { randomUUID, type UUID } from 'node:crypto'

import { validateUuid } from '../../platform/primitives/uuid.js'
import { activeProjectDir } from '../transcripts/paths.js'
import { sessionFiles } from '../transcripts/sessionIndex.js'

const SESSION_ID_PREFIX_REGEX = /^[0-9a-f-]{8,36}$/i

export function isSessionIdPrefix(word: string): boolean {
  return SESSION_ID_PREFIX_REGEX.test(word)
}

export async function resolveSessionIdPrefix(
  word: string,
  options?: { dirs?: readonly string[]; extraIds?: readonly (string | undefined)[] },
): Promise<UUID | null> {
  if (!isSessionIdPrefix(word)) return null
  const needle = word.toLowerCase()
  const dirs = [...new Set(options?.dirs ?? [activeProjectDir()])]
  const seen = new Set<UUID>()
  const matches: UUID[] = []
  const consider = (raw: string | undefined): void => {
    const id = validateUuid(raw)
    if (id === null || seen.has(id)) return
    seen.add(id)
    if (id.toLowerCase().startsWith(needle)) matches.push(id)
  }
  for (const id of options?.extraIds ?? []) consider(id)
  for (const dir of dirs) {
    for (const file of await sessionFiles(dir, { stat: false })) {
      consider(file.sessionId)
    }
  }
  return matches.length === 1 ? matches[0]! : null
}

type ParsedSessionIdentifier = {
  sessionId: UUID
  jsonlFile: string | null
  isJsonlFile: boolean
}

export async function resolveSessionIdentifier(
  resumeIdentifier: string,
  extraDirs: readonly string[] = [],
): Promise<ParsedSessionIdentifier | null> {
  if (resumeIdentifier.toLowerCase().endsWith('.jsonl')) {
    return {
      sessionId: randomUUID(),
      jsonlFile: resumeIdentifier,
      isJsonlFile: true,
    }
  }

  const validUuid = validateUuid(resumeIdentifier)
  if (validUuid !== null) {
    return {
      sessionId: validUuid,
      jsonlFile: null,
      isJsonlFile: false,
    }
  }

  const resolved = await resolveSessionIdPrefix(
    resumeIdentifier,
    extraDirs.length > 0 ? { dirs: [...extraDirs, activeProjectDir()] } : undefined,
  )
  if (resolved === null) return null
  return {
    sessionId: resolved,
    jsonlFile: null,
    isJsonlFile: false,
  }
}

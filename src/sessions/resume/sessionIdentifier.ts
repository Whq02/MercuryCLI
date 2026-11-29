import { randomUUID, type UUID } from 'node:crypto'

import { validateUuid } from '../../platform/primitives/uuid.js'
import { activeProjectDir } from '../transcripts/paths.js'
import { sessionFiles } from '../transcripts/sessionIndex.js'

const SESSION_ID_PREFIX_REGEX = /^[0-9a-f-]{8,36}$/i

export function isSessionIdPrefix(word: string): boolean {
  return SESSION_ID_PREFIX_REGEX.test(word)
}

type SessionIdPrefixResolution =
  | { kind: 'none' }
  | { kind: 'unique'; sessionId: UUID }
  | { kind: 'ambiguous'; count: number }

export async function resolveSessionIdPrefix(
  word: string,
  options?: { dirs?: readonly string[]; extraIds?: readonly (string | undefined)[] },
): Promise<SessionIdPrefixResolution> {
  if (!isSessionIdPrefix(word)) return { kind: 'none' }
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
  if (matches.length === 0) return { kind: 'none' }
  if (matches.length === 1) return { kind: 'unique', sessionId: matches[0]! }
  return { kind: 'ambiguous', count: matches.length }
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
  if (resolved.kind !== 'unique') return null
  return {
    sessionId: resolved.sessionId,
    jsonlFile: null,
    isJsonlFile: false,
  }
}

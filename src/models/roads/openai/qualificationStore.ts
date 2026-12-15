import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAuthConfigHomeDir } from '../../../platform/environment/envUtils.js'
import type { OpenaiAccountSourceKind } from './openaiAccounts.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

interface WireEffortFile {
  version: number
  wireEfforts?: StoredWireEffortVocabulary[]
  [k: string]: unknown
}

const FILE_VERSION = 1
const FILE_NAME = '.apex-qualification.json'

function filePath(): string {
  return join(getAuthConfigHomeDir(), FILE_NAME)
}

function readFile(): WireEffortFile {
  let raw: string
  try {
    raw = readFileSync(filePath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: FILE_VERSION }
    }
    throw error
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as WireEffortFile
    }
  } catch (error) {
    passedOver(error)
  }
  return { version: FILE_VERSION }
}

const WIRE_EFFORT_MEMORY_PROBE_MS = 24 * 60 * 60 * 1000

export function describeWireEffortProbeWindow(): string {
  const hours = Math.round(WIRE_EFFORT_MEMORY_PROBE_MS / 3_600_000)
  if (hours === 24) return 'a day'
  if (hours === 1) return 'an hour'
  if (hours > 1 && hours % 24 === 0) return `${hours / 24} days`
  return `${hours} hours`
}

interface StoredWireEffortVocabulary {
  modelId: string
  sourceKind: OpenaiAccountSourceKind
  levels: string[]
  refused: string
  observedAtMs: number
}

const WIRE_MEMORY_READ_CACHE_MS = 1000
let wireMemoryCache: { path: string; readAtMs: number; entries: StoredWireEffortVocabulary[] } | null = null

function isStoredWireEffortVocabulary(v: unknown): v is StoredWireEffortVocabulary {
  const o = v as Partial<StoredWireEffortVocabulary> | null
  return (
    typeof o === 'object' &&
    o !== null &&
    typeof o.modelId === 'string' &&
    typeof o.sourceKind === 'string' &&
    Array.isArray(o.levels) &&
    typeof o.refused === 'string' &&
    typeof o.observedAtMs === 'number'
  )
}

function readWireMemories(): StoredWireEffortVocabulary[] {
  const path = filePath()
  if (wireMemoryCache !== null && wireMemoryCache.path === path && Date.now() - wireMemoryCache.readAtMs < WIRE_MEMORY_READ_CACHE_MS) {
    return wireMemoryCache.entries
  }
  let raw: StoredWireEffortVocabulary[] | undefined
  try {
    raw = readFile().wireEfforts
  } catch (error) {
    passedOver(error)
    return []
  }
  const entries = Array.isArray(raw) ? raw.filter(isStoredWireEffortVocabulary) : []
  wireMemoryCache = { path, readAtMs: Date.now(), entries }
  return entries
}

function mutateWireMemories(
  update: (entries: StoredWireEffortVocabulary[]) => StoredWireEffortVocabulary[] | undefined,
): boolean {
  try {
    const file = readFile()
    const current = Array.isArray(file.wireEfforts) ? file.wireEfforts.filter(isStoredWireEffortVocabulary) : []
    const next = update(current)
    if (next === undefined) return false
    writeFileSync(filePath(), JSON.stringify({ ...file, version: FILE_VERSION, wireEfforts: next }, null, 2) + '\n', 'utf8')
    wireMemoryCache = null
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

const memoryKey = (modelId: string, sourceKind: OpenaiAccountSourceKind): string => `${sourceKind}:${modelId.toLowerCase()}`

export function recordWireEffortRefusal(i: {
  modelId: string
  sourceKind: OpenaiAccountSourceKind
  refused: string
  levels: readonly string[]
}): StoredWireEffortVocabulary | undefined {
  const entry: StoredWireEffortVocabulary = {
    modelId: i.modelId.toLowerCase(),
    sourceKind: i.sourceKind,
    levels: [...i.levels],
    refused: i.refused,
    observedAtMs: Date.now(),
  }
  return mutateWireMemories(entries => [
    ...entries.filter(e => memoryKey(e.modelId, e.sourceKind) !== memoryKey(entry.modelId, entry.sourceKind)),
    entry,
  ])
    ? entry
    : undefined
}

export function wireEffortVocabularyOf(
  modelId: string,
  sourceKind: OpenaiAccountSourceKind,
): StoredWireEffortVocabulary | undefined {
  const key = memoryKey(modelId, sourceKind)
  const entry = readWireMemories().find(e => memoryKey(e.modelId, e.sourceKind) === key)
  if (entry === undefined) return undefined
  return Date.now() - entry.observedAtMs < WIRE_EFFORT_MEMORY_PROBE_MS ? entry : undefined
}

export function noteWireEffortAccepted(i: { modelId: string; sourceKind: OpenaiAccountSourceKind; word: string }): boolean {
  const key = memoryKey(i.modelId, i.sourceKind)
  return mutateWireMemories(entries => {
    const stale = entries.find(e => memoryKey(e.modelId, e.sourceKind) === key && !e.levels.includes(i.word))
    if (stale === undefined) return undefined
    return entries.filter(e => e !== stale)
  })
}

import { AsyncLocalStorage } from 'node:async_hooks'
import type { SettingSource } from './settingSources.js'
import type { SettingsJson } from './settingsSchema.js'


type SessionSettingsCacheValue = { settings: SettingsJson; errors: unknown[] }
type FrozenSettingsCache = {
  readonly session: SessionSettingsCacheValue | null
  readonly perSource: ReadonlyMap<SettingSource, SettingsJson | null>
  readonly parsedFiles: ReadonlyMap<string, { settings: SettingsJson | null; errors: unknown[] }>
}

let sessionSettingsCache: SessionSettingsCacheValue | null = null
const perSourceCache = new Map<SettingSource, SettingsJson | null>()
const parsedFileCache = new Map<string, { settings: SettingsJson | null; errors: unknown[] }>()
const lastGoodParsedFile = new Map<string, SettingsJson>()
const frozenCache = new AsyncLocalStorage<FrozenSettingsCache>()

export function getSessionSettingsCache(): SessionSettingsCacheValue | null {
  const frozen = frozenCache.getStore()
  return frozen ? frozen.session : sessionSettingsCache
}

export function setSessionSettingsCache(value: SessionSettingsCacheValue | null): void {
  if (frozenCache.getStore()) return
  sessionSettingsCache = value
}

export function getCachedSettingsForSource(source: SettingSource): SettingsJson | null | undefined {
  const frozen = frozenCache.getStore()
  return frozen ? frozen.perSource.get(source) : perSourceCache.get(source)
}

export function setCachedSettingsForSource(source: SettingSource, value: SettingsJson | null): void {
  if (frozenCache.getStore()) return
  perSourceCache.set(source, value)
}

export function getCachedParsedFile(
  path: string,
): { settings: SettingsJson | null; errors: unknown[] } | undefined {
  const frozen = frozenCache.getStore()
  return frozen ? frozen.parsedFiles.get(path) : parsedFileCache.get(path)
}

export function setCachedParsedFile(
  path: string,
  value: { settings: SettingsJson | null; errors: unknown[] },
): void {
  if (frozenCache.getStore()) return
  parsedFileCache.set(path, value)
}

export function getLastGoodParsedFile(path: string): SettingsJson | undefined {
  return lastGoodParsedFile.get(path)
}

export function setLastGoodParsedFile(path: string, settings: SettingsJson): void {
  lastGoodParsedFile.set(path, settings)
}

export function forgetLastGoodParsedFile(path: string): void {
  lastGoodParsedFile.delete(path)
}

export function withFrozenSettingsCache<T>(fn: () => T): T {
  const snapshot: FrozenSettingsCache = {
    session: sessionSettingsCache,
    perSource: new Map(perSourceCache),
    parsedFiles: new Map(parsedFileCache),
  }
  return frozenCache.run(snapshot, fn)
}

export function resetSettingsCache(): void {
  sessionSettingsCache = null
  perSourceCache.clear()
  parsedFileCache.clear()
}

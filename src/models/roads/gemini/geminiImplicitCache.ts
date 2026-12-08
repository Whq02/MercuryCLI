import { sortKeysDeep } from '../../../platform/primitives/hash.js'

const GEMINI_IMPLICIT_CACHE_MODELS: ReadonlySet<string> = new Set(['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'])

export function geminiImplicitCacheModel(model: string): boolean {
  return GEMINI_IMPLICIT_CACHE_MODELS.has(model)
}

export function geminiInteractionsReplayArguments(model: string, raw: string): unknown {
  const parsed: unknown = JSON.parse(raw)
  return geminiImplicitCacheModel(model) ? sortKeysDeep(parsed) : parsed
}

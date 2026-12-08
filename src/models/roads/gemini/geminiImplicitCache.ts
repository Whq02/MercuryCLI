import { sortKeysDeep } from '../../../platform/primitives/hash.js'

const GEMINI_IMPLICIT_CACHE_MODEL = /^gemini-4-(?:neon|hydrogen|carbon|argon)$/

export function geminiImplicitCacheModel(model: string): boolean {
  return GEMINI_IMPLICIT_CACHE_MODEL.test(model)
}

export function geminiInteractionsReplayArguments(model: string, raw: string): unknown {
  const parsed: unknown = JSON.parse(raw)
  return geminiImplicitCacheModel(model) ? sortKeysDeep(parsed) : parsed
}

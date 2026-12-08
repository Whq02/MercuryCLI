import type { CompatPrefixDiscipline } from '../openaicompat/compatChatCallModel.js'
import { sortKeysDeep } from '../../../platform/primitives/hash.js'
import { geminiAiPlanAddress } from './geminiAiPlan.js'

const GEMINI_IMPLICIT_CACHE_MODELS: ReadonlySet<string> = new Set(['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'])

const INTERACTIONS_PATH = /\/interactions(?::createPerUserQuota)?$/

const INTERACTIONS_DISCIPLINE: CompatPrefixDiscipline = {
  volatileSystem: 'latest-turn',
  toolSchemaKeys: 'sorted',
}

export function geminiPrefixDiscipline(wire: { model: string; url: string }): CompatPrefixDiscipline | undefined {
  if (!GEMINI_IMPLICIT_CACHE_MODELS.has(wire.model)) return undefined
  const path = INTERACTIONS_PATH.exec(wire.url)
  if (path === null || geminiAiPlanAddress('api', wire.url.slice(0, path.index)) === undefined) return undefined
  return INTERACTIONS_DISCIPLINE
}

export function geminiInteractionsReplayArguments(model: string, raw: string): unknown {
  const parsed: unknown = JSON.parse(raw)
  return GEMINI_IMPLICIT_CACHE_MODELS.has(model) ? sortKeysDeep(parsed) : parsed
}

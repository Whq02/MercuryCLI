export interface GeminiAiPlanModel {
  id: string
  name: string
  levels: readonly string[]
}

export const GEMINI_AI_PLAN_MODELS: readonly GeminiAiPlanModel[] = [
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', levels: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', levels: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', levels: ['low', 'medium', 'high'] },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', levels: ['minimal', 'low', 'medium', 'high'] },
]

export const GEMINI_AI_PLAN_DEFAULT_MODEL = 'gemini-4-neon'
export const GEMINI_AI_PLAN_CONTEXT_TOKENS = 1_048_576
export const GEMINI_AI_PLAN_OUTPUT_TOKENS = 65_536

export function geminiAiPlanModel(model: string): GeminiAiPlanModel | undefined {
  const bare = model.trim().replace(/\[[^\]]*\]/g, '').toLowerCase()
  return GEMINI_AI_PLAN_MODELS.find(row => row.id === bare)
}

export function geminiAiPlanModelList(): string {
  const ids = GEMINI_AI_PLAN_MODELS.map(row => row.id)
  return `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`
}

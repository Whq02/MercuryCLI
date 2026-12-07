import { getCachedGeminiCatalogue, refreshGeminiCatalogue } from '../../../src/models/roads/gemini/geminiCatalogue.ts'
import type { AiPlanProof } from './proof.ts'

const j = (value: unknown): string => JSON.stringify(value)

export async function rows(proof: AiPlanProof): Promise<void> {
  const { check } = proof
  console.log('── (g) the roster: four rows, fixed, never listed ──')
  proof.hint("to fix, change the AI plan's fixed roster (GEMINI_AI_PLAN_SNAPSHOT in src/models/roads/gemini/geminiCatalogue.ts, its rows from src/models/roads/gemini/geminiAiPlanModels.ts)")
  const asked: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
    return realFetch(input, init)
  }) as typeof fetch
  try {
    const read = await refreshGeminiCatalogue('ai-plan', { force: true })
    check('the roster is read without a request: the plan\'s scope answers the model list 403, so none is sent', asked.length === 0, j(asked))
    check('the roster is the four plan models, Gemini 4 Neon first, each by its own name', j(read?.models.map(model => [model.id, model.displayName])) === j([['gemini-4-neon', 'Gemini 4 Neon'], ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'], ['gemini-4-carbon', 'Gemini 4 Carbon'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite']]), j(read?.models))
    check('each row takes text and images, thinks, holds 1,048,576 tokens in and 65,536 out, and is a chat model', read?.models.every(model => model.images === true && model.thinking === true && model.inputTokenLimit === 1_048_576 && model.outputTokenLimit === 65_536 && j(model.supportedGenerationMethods) === j(['generateContent'])) === true, j(read?.models))
    check('the held roster is the same four rows, with no error and a read time', j(getCachedGeminiCatalogue('ai-plan')?.models) === j(read?.models) && getCachedGeminiCatalogue('ai-plan')?.lastError === undefined && (getCachedGeminiCatalogue('ai-plan')?.fetchedAtMs ?? 0) > 0, j(getCachedGeminiCatalogue('ai-plan')))
  } finally {
    globalThis.fetch = realFetch
  }
}

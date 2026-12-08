import type { CompatChatRequest } from '../openaicompat/compatChatClient.js'
import type { CompatPrefixDiscipline, CompatWirePrompt } from '../openaicompat/compatChatCallModel.js'
import { geminiAiPlanAddress } from './geminiAiPlan.js'
import { geminiImplicitCacheModel } from './geminiImplicitCache.js'
import { buildGeminiInteractionsRequest } from './geminiInteractionsCodec.js'

const INTERACTIONS_PATH = /\/interactions(?::createPerUserQuota)?$/

function interactionsWirePrompt(request: CompatChatRequest): CompatWirePrompt {
  const wire = buildGeminiInteractionsRequest({ ...request, messages: request.messages.filter(row => row.role === 'system') }, [])
  return {
    system: wire.system_instruction === undefined ? [] : [{ text: wire.system_instruction }],
    toolSchemas: (wire.tools ?? []).map(tool => ({ name: tool.name, ...(tool.description !== undefined ? { description: tool.description } : {}), input_schema: tool.parameters })),
    effortValue: wire.generation_config.thinking_level ?? null,
  }
}

const INTERACTIONS_DISCIPLINE: CompatPrefixDiscipline = {
  volatileSystem: 'latest-turn',
  toolSchemaKeys: 'sorted',
  wirePrompt: interactionsWirePrompt,
}

export function geminiPrefixDiscipline(wire: { model: string; url: string }): CompatPrefixDiscipline | undefined {
  if (!geminiImplicitCacheModel(wire.model)) return undefined
  const path = INTERACTIONS_PATH.exec(wire.url)
  if (path === null || geminiAiPlanAddress('api', wire.url.slice(0, path.index)) === undefined) return undefined
  return INTERACTIONS_DISCIPLINE
}

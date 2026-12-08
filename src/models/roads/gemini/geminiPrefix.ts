import type { CompatChatRequest, CompatDeferralFacts } from '../openaicompat/compatChatClient.js'
import type { CompatPrefixDiscipline, CompatWirePrompt } from '../openaicompat/compatChatCallModel.js'
import { geminiAiPlanAddress } from './geminiAiPlan.js'
import { geminiImplicitCacheModel } from './geminiImplicitCache.js'
import { buildGeminiInteractionsRequest, geminiSentRoad, type GeminiInteractionsRoad } from './geminiInteractionsCodec.js'

const INTERACTIONS_PATH = /\/interactions(?::createPerUserQuota)?$/

function interactionsWirePrompt(request: CompatChatRequest, deferral: CompatDeferralFacts | undefined, road: GeminiInteractionsRoad): CompatWirePrompt {
  const wire = buildGeminiInteractionsRequest({ ...request, messages: request.messages.filter(row => row.role === 'system') }, [], geminiSentRoad(road, deferral))
  return {
    system: wire.system_instruction === undefined ? [] : [{ text: wire.system_instruction }],
    toolSchemas: (wire.tools ?? []).map(tool => (tool.type === 'tool_search' ? { name: tool.type, input_schema: tool } : { name: tool.name, ...(tool.description !== undefined ? { description: tool.description } : {}), input_schema: tool })),
    effortValue: wire.generation_config.thinking_level ?? null,
  }
}

export function geminiPrefixDiscipline(wire: { model: string; url: string }, road: GeminiInteractionsRoad): CompatPrefixDiscipline | undefined {
  if (!geminiImplicitCacheModel(wire.model)) return undefined
  const path = INTERACTIONS_PATH.exec(wire.url)
  if (path === null || geminiAiPlanAddress('api', wire.url.slice(0, path.index)) === undefined) return undefined
  return { volatileSystem: 'latest-turn', toolSchemaKeys: 'sorted', wirePrompt: (request, deferral) => interactionsWirePrompt(request, deferral, road) }
}

import type { CompatChatRequest, CompatUsage } from '../openaicompat/compatChatClient.js'
import { estimateRequestTokens } from '../streamIdleBudget.js'

const GEMINI_FOREGROUND_HOP_TOKENS = 65_536

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function geminiInteractionsUsage(
  usage: Record<string, unknown>,
  turn: { steps: ReadonlyArray<{ type: string }>; request: CompatChatRequest; promptTokens: number | undefined },
): CompatUsage {
  const reasoning = count(usage.total_thought_tokens) ?? 0
  const asked = turn.request.extra?.max_tokens
  const oneHop = turn.steps.every(step => step.type === 'thought' || step.type === 'model_output' || step.type === 'function_call') && (typeof asked !== 'number' || asked <= GEMINI_FOREGROUND_HOP_TOKENS)
  const contextInput = count(usage.initial_input_tokens) ?? (oneHop ? undefined : turn.promptTokens ?? estimateRequestTokens(turn.request, turn.request.model))
  return {
    inputTokens: count(usage.total_input_tokens) ?? 0,
    outputTokens: (count(usage.total_output_tokens) ?? 0) + reasoning,
    reasoningTokens: reasoning,
    cachedInputTokens: count(usage.total_cached_tokens) ?? 0,
    ...(contextInput !== undefined ? { contextInputTokens: contextInput } : {}),
  }
}

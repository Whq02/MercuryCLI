import type { ApiUsage } from '../message-shapes/wire.js'

export function getContextInputFromUsage(usage: Pick<ApiUsage, 'input_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens' | 'context_input_tokens'>): number {
  return usage.context_input_tokens ?? ((usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0))
}

export function getTokenCountFromUsage(usage: ApiUsage): number {
  return getContextInputFromUsage(usage) + (usage.output_tokens ?? 0)
}

export function getSpentTokensFromUsage(usage: Pick<ApiUsage, 'input_tokens' | 'output_tokens'>): number {
  return (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0)
}

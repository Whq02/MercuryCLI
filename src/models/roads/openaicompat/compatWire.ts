import { nearestSupportedWireEffort } from '../../facts/pins/gptPins.js'
import { kimiEffortsFor, kimiWireEffort } from '../../facts/pins/kimiPins.js'
import {
  deepseekAcceptsEffort,
  DEEPSEEK_EFFORTS,
} from '../../facts/pins/deepseekPins.js'
import { EFFORT_STAMP_THINKING_OFF, type EffortWireFact } from '../../effort/effortStamp.js'
import { mintConversationCacheKey } from '../../../platform/cache-clock/cacheDomain.js'

export function thinkingOffWireEffort(vocabulary: readonly string[]): string | undefined {
  if (vocabulary.length === 0) return undefined
  return nearestSupportedWireEffort('none', vocabulary)
}

export interface LaneExtrasArgs {
  wireModel: string
  effortValue: string | undefined
  thinkingEnabled: boolean
  maxOutputTokensOverride: number | undefined
  conversationKey?: string
  cacheDomainKey?: string
  crewmate?: boolean
}

export function compatEffortWireFact(
  extra: Record<string, unknown>,
  args: { thinkingGated: boolean; thinkingEnabled: boolean; supported: boolean },
): EffortWireFact {
  const thinkingOff = args.thinkingGated && !args.thinkingEnabled
  const word = extra.reasoning_effort
  if (typeof word === 'string' && word !== '') {
    return { kind: 'sent', parameter: 'reasoning_effort', value: word, ...(thinkingOff ? { applied: EFFORT_STAMP_THINKING_OFF } : {}) }
  }
  const template = extra.chat_template_kwargs as Record<string, unknown> | undefined
  if (typeof template?.reasoning_effort === 'string') return { kind: 'sent', parameter: 'chat_template_kwargs.reasoning_effort', value: template.reasoning_effort }
  const reasoning = extra.reasoning
  const nested = typeof reasoning === 'object' && reasoning !== null ? (reasoning as { effort?: unknown }).effort : undefined
  if (typeof nested === 'string' && nested !== '') {
    return { kind: 'sent', parameter: 'reasoning.effort', value: nested, ...(thinkingOff ? { applied: EFFORT_STAMP_THINKING_OFF } : {}) }
  }
  const thinking = extra.thinking
  const thinkingType = typeof thinking === 'object' && thinking !== null ? (thinking as { type?: unknown }).type : undefined
  if (thinkingType === 'disabled') {
    return { kind: 'sent', parameter: 'thinking.type', value: 'disabled', applied: EFFORT_STAMP_THINKING_OFF }
  }
  return args.supported ? { kind: 'omitted' } : { kind: 'unsupported' }
}

export function buildMoonshotExtras(args: LaneExtrasArgs): Record<string, unknown> {
  const vocabulary = kimiEffortsFor(args.wireModel)
  const wireEffort =
    args.effortValue !== undefined && vocabulary.length > 0
      ? kimiWireEffort(args.wireModel, args.effortValue) ?? nearestSupportedWireEffort(args.effortValue, [...vocabulary])
      : undefined
  return {
    stream_options: { include_usage: true },
    ...(wireEffort !== undefined ? { reasoning_effort: wireEffort } : {}),
    ...(args.maxOutputTokensOverride !== undefined
      ? { max_completion_tokens: args.maxOutputTokensOverride }
      : {}),
  }
}

export function buildDeepseekExtras(args: LaneExtrasArgs): Record<string, unknown> {
  const wireEffort =
    args.effortValue !== undefined
      ? deepseekAcceptsEffort(args.wireModel, args.effortValue)
        ? args.effortValue
        : nearestSupportedWireEffort(args.effortValue, [...DEEPSEEK_EFFORTS])
      : undefined
  return {
    thinking: { type: args.thinkingEnabled ? 'enabled' : 'disabled' },
    ...(args.thinkingEnabled && wireEffort !== undefined
      ? { reasoning_effort: wireEffort }
      : {}),
    stream_options: { include_usage: true },
    ...(args.maxOutputTokensOverride !== undefined
      ? { max_tokens: args.maxOutputTokensOverride }
      : {}),
  }
}

export const OPENROUTER_REASONING_EFFORTS: readonly string[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

export function buildOpenrouterExtras(
  args: LaneExtrasArgs & { vocabulary: readonly string[]; providerPolicy?: Record<string, unknown> },
): Record<string, unknown> {
  const wireEffort = !args.thinkingEnabled
    ? thinkingOffWireEffort(args.vocabulary)
    : args.effortValue !== undefined && args.vocabulary.length > 0
      ? args.vocabulary.includes(args.effortValue)
        ? args.effortValue
        : nearestSupportedWireEffort(args.effortValue, args.vocabulary)
      : undefined
  return {
    stream_options: { include_usage: true },
    ...(wireEffort !== undefined ? { reasoning: { effort: wireEffort } } : {}),
    ...(args.maxOutputTokensOverride !== undefined ? { max_tokens: args.maxOutputTokensOverride } : {}),
    ...(args.providerPolicy !== undefined ? { provider: args.providerPolicy } : {}),
    ...(args.conversationKey !== undefined ? { session_id: mintConversationCacheKey(args.conversationKey) } : {}),
  }
}

export const GEMINI_REASONING_EFFORTS: readonly string[] = ['low', 'medium', 'high']

export function buildGeminiExtras(
  args: LaneExtrasArgs & { acceptsEffort: boolean; vocabulary?: readonly string[] },
): Record<string, unknown> {
  const vocabulary = args.vocabulary ?? GEMINI_REASONING_EFFORTS
  const wireEffort = !args.acceptsEffort
    ? undefined
    : !args.thinkingEnabled
      ? thinkingOffWireEffort(vocabulary)
      : args.effortValue !== undefined
        ? vocabulary.includes(args.effortValue)
          ? args.effortValue
          : nearestSupportedWireEffort(args.effortValue, vocabulary)
        : undefined
  return {
    stream_options: { include_usage: true },
    ...(wireEffort !== undefined ? { reasoning_effort: wireEffort } : {}),
    ...(args.maxOutputTokensOverride !== undefined ? { max_tokens: args.maxOutputTokensOverride } : {}),
  }
}

export function buildCompatSlotExtras(args: LaneExtrasArgs): Record<string, unknown> {
  return {
    stream_options: { include_usage: true },
    ...(args.maxOutputTokensOverride !== undefined
      ? { max_tokens: args.maxOutputTokensOverride }
      : {}),
  }
}

export function buildHuggingfaceExtras(args: LaneExtrasArgs): Record<string, unknown> {
  return buildCompatSlotExtras(args)
}

export type LocalServerKind = 'ollama' | 'lmstudio' | 'vllm' | 'llamacpp' | 'mercury' | 'openai-compatible'

export function ollamaTagRows(body: unknown): Record<string, unknown>[] | undefined {
  const models = typeof body === 'object' && body !== null ? (body as { models?: unknown }).models : undefined
  if (!Array.isArray(models)) return undefined
  const rows = models.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null && !Array.isArray(row))
  return rows.length === 0 || rows.some(row => typeof row.digest === 'string' || (typeof row.details === 'object' && row.details !== null)) ? rows : undefined
}

export const LOCAL_SERVER_EFFORTS: Readonly<Record<LocalServerKind | 'sglang', readonly string[]>> = {
  ollama: ['none', 'low', 'medium', 'high', 'max'],
  vllm: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  sglang: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  llamacpp: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  mercury: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  lmstudio: [],
  'openai-compatible': [],
}

export const LOCAL_SERVER_STATES_THINKING: Readonly<Record<LocalServerKind | 'sglang', boolean>> = {
  ollama: true,
  lmstudio: true,
  vllm: false,
  sglang: false,
  llamacpp: true,
  mercury: true,
  'openai-compatible': false,
}

export function localThinkingOff(args: { server: LocalServerKind | 'sglang'; acceptsEffort: boolean; thinkingEnabled: boolean }): boolean {
  return !args.thinkingEnabled && args.acceptsEffort && LOCAL_SERVER_STATES_THINKING[args.server]
}

const LLAMACPP_OFF_EFFORT = 'none'

export function localThinkingOffWireEffort(server: LocalServerKind | 'sglang'): string | undefined {
  if (!LOCAL_SERVER_STATES_THINKING[server]) return undefined
  return server === 'llamacpp' ? LLAMACPP_OFF_EFFORT : thinkingOffWireEffort(LOCAL_SERVER_EFFORTS[server])
}

export const MERCURY_ENGINE_DIAL: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

const MERCURY_ENGINE_THINKING_OFF_LEVELS: readonly string[] = ['none', 'minimal', 'low']

const MERCURY_ENGINE_THINKING_BUDGETS: Readonly<Record<string, number>> = {
  medium: 4096,
  high: 16384,
  xhigh: 32768,
  max: 65536,
}

const MERCURY_ENGINE_ANSWER_RESERVE = 2048

function mercuryEngineThinkingBudget(asked: string, maxOutputTokens: number | undefined): number | undefined {
  const budget = MERCURY_ENGINE_THINKING_BUDGETS[asked]
  if (budget === undefined) return undefined
  if (maxOutputTokens === undefined) return budget
  const room = maxOutputTokens - MERCURY_ENGINE_ANSWER_RESERVE
  return room > 0 ? Math.min(budget, room) : undefined
}

const MERCURY_ENGINE_OFF = { reasoning_effort: 'none' }

export function mercuryEngineEffortWire(args: { effortValue: string | undefined; thinkingEnabled: boolean; maxOutputTokensOverride?: number | undefined }): { reasoning_effort: string; thinking_budget?: number } | undefined {
  if (!args.thinkingEnabled) return MERCURY_ENGINE_OFF
  const asked = args.effortValue
  if (asked === undefined) return undefined
  if (MERCURY_ENGINE_THINKING_OFF_LEVELS.includes(asked)) return MERCURY_ENGINE_OFF
  const wire = LOCAL_SERVER_EFFORTS.mercury.includes(asked) ? asked : nearestSupportedWireEffort(asked, LOCAL_SERVER_EFFORTS.mercury)
  if (wire === undefined) return undefined
  const budget = mercuryEngineThinkingBudget(asked, args.maxOutputTokensOverride)
  return { reasoning_effort: wire, ...(budget !== undefined ? { thinking_budget: budget } : {}) }
}

export function buildLocalExtras(
  args: LaneExtrasArgs & { server: LocalServerKind | 'sglang'; acceptsEffort: boolean; idSlot?: number; vocabulary?: readonly string[] },
): Record<string, unknown> {
  if (args.server === 'mercury') {
    const effort = args.acceptsEffort ? mercuryEngineEffortWire(args) : undefined
    return {
      stream_options: { include_usage: true },
      ...(effort ?? {}),
      ...(args.maxOutputTokensOverride !== undefined ? { max_tokens: args.maxOutputTokensOverride } : {}),
    }
  }
  const vocabulary = args.vocabulary ?? LOCAL_SERVER_EFFORTS[args.server]
  const wireEffort =
    !args.acceptsEffort || vocabulary.length === 0
      ? undefined
      : localThinkingOff(args)
        ? localThinkingOffWireEffort(args.server)
        : args.effortValue !== undefined
          ? vocabulary.includes(args.effortValue)
            ? args.effortValue
            : nearestSupportedWireEffort(args.effortValue, vocabulary)
          : undefined
  return {
    stream_options: { include_usage: true },
    ...(wireEffort !== undefined ? { reasoning_effort: wireEffort } : {}),
    ...(args.server === 'sglang' ? { chat_template_kwargs: { clear_thinking: false, thinking: args.thinkingEnabled } } : {}),
    ...(args.server === 'llamacpp' && args.idSlot !== undefined ? { id_slot: args.idSlot, cache_prompt: true } : {}),
    ...(args.maxOutputTokensOverride !== undefined ? { max_tokens: args.maxOutputTokensOverride } : {}),
  }
}

export function buildXaiExtras(args: LaneExtrasArgs & { vocabulary: readonly string[] }): Record<string, unknown> {
  const effort = args.vocabulary.length === 0 ? undefined
    : !args.thinkingEnabled ? thinkingOffWireEffort(args.vocabulary)
      : args.effortValue !== undefined ? nearestSupportedWireEffort(args.effortValue, args.vocabulary) : undefined
  return {
    stream_options: { include_usage: true },
    ...(args.conversationKey !== undefined ? { prompt_cache_key: mintConversationCacheKey(args.conversationKey) } : {}),
    ...(effort !== undefined ? { reasoning_effort: effort } : {}),
    ...(args.maxOutputTokensOverride !== undefined ? { max_completion_tokens: args.maxOutputTokensOverride } : {}),
  }
}

export function buildHostedExtras(args: LaneExtrasArgs & { dialect: import('./compatProbe.js').CompatDialect; vocabulary: readonly string[]; idSlot?: number }): Record<string, unknown> {
  const base = args.dialect === 'chat-completions' || args.dialect === 'responses'
    ? buildCompatSlotExtras(args)
    : buildLocalExtras({ ...args, effortValue: undefined, server: args.dialect, acceptsEffort: true })
  const effort = base.reasoning_effort === undefined && args.effortValue !== undefined && args.vocabulary.length > 0 ? nearestSupportedWireEffort(args.effortValue, args.vocabulary) : undefined
  if (effort === undefined) return base
  return args.dialect === 'llamacpp'
    ? { ...base, chat_template_kwargs: { reasoning_effort: effort } }
    : { ...base, reasoning_effort: effort }
}

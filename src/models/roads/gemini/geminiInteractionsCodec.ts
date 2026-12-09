import { geminiInteractionsReplayArguments } from './geminiImplicitCache.js'
import type { Message } from '../../../engine/message-shapes/message.js'
import type { CompatChatRequest, CompatDeferralFacts, CompatMessage, CompatTool } from '../openaicompat/compatChatClient.js'
import { codeAssistSchema, GEMINI_SCHEMA_GRAMMAR, GEMINI_SKIP_SIGNATURE_VALIDATION, geminiContentParts, toolResultMedia } from './geminiCodec.js'
import { geminiAiPlanModel, GEMINI_AI_PLAN_OUTPUT_TOKENS } from './geminiAiPlanModels.js'
import { geminiRequestPin } from '../../facts/pins/geminiPins.js'

type GeminiInteractionsText = { type: 'text'; text: string }

export type GeminiInteractionsInline = { type: 'image' | 'document'; mime_type: string; data: string }

type GeminiInteractionsLinked = { type: 'image' | 'document'; uri: string; mime_type?: string }

export type GeminiInteractionsContent = GeminiInteractionsText | GeminiInteractionsInline | GeminiInteractionsLinked

export type GeminiInteractionsStep =
  | { type: 'user_input'; content: GeminiInteractionsContent[] }
  | { type: 'model_output'; content: GeminiInteractionsText[] }
  | { type: 'thought'; signature?: string; summary?: GeminiInteractionsText[] }
  | { type: 'function_call'; id: string; name: string; arguments: unknown; signature?: string }
  | { type: 'function_result'; call_id: string; name: string; result: string | GeminiInteractionsContent[]; is_error?: true }
  | { type: 'tool_search_call'; id?: string; arguments?: { function_names: string[] }; signature?: string }
  | { type: 'tool_search_result'; call_id?: string; result?: unknown[]; signature?: string }

export interface GeminiInteractionsRoad {
  levels: readonly string[]
  outputCeiling?: number
  responseMedia?: readonly string[]
  deferredNames?: ReadonlySet<string>
  foldReloadNames?: readonly string[]
  searchHints?: ReadonlyMap<string, string>
}

export function geminiKeyRoad(model: string): GeminiInteractionsRoad | undefined {
  if (!['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'].includes(model)) return undefined
  const pin = geminiRequestPin(model)
  return {
    levels: pin?.thinkingLevels ?? [],
    ...(pin?.segmentOutputTokens !== undefined ? { outputCeiling: pin.segmentOutputTokens } : {}),
    ...(pin?.responseMedia !== undefined ? { responseMedia: pin.responseMedia } : {}),
  }
}

export function geminiAiPlanRoad(model: string): GeminiInteractionsRoad {
  return { levels: geminiAiPlanModel(model)?.levels ?? [], outputCeiling: GEMINI_AI_PLAN_OUTPUT_TOKENS }
}

export function geminiSentRoad(road: GeminiInteractionsRoad, deferral: CompatDeferralFacts | undefined): GeminiInteractionsRoad {
  return deferral?.form === 'gemini-native'
    ? { ...road, deferredNames: deferral.deferredNames, ...(deferral.foldReloadNames?.length ? { foldReloadNames: deferral.foldReloadNames } : {}) }
    : road
}

function geminiInteractionsThinkingLevel(effort: unknown, road: GeminiInteractionsRoad): string | undefined {
  return typeof effort === 'string' && road.levels.includes(effort) ? effort : undefined
}

type GeminiInteractionsToolChoice = 'any' | 'none' | { allowed_tools: { mode: 'any'; tools: string[] } }

type GeminiInteractionsFunction = { type: 'function'; name: string; description?: string; parameters: unknown }

type GeminiInteractionsTool = { type: 'tool_search' } | GeminiInteractionsFunction | GeminiInteractionsFunction & { defer_loading: true; short_description?: string }

export function geminiSearchHints(tools: ReadonlyArray<{ name: string; searchHint?: string }>): ReadonlyMap<string, string> {
  return new Map(tools.flatMap(tool => {
    const hint = (tool.searchHint ?? '').replace(/\s+/g, ' ').trim()
    return hint === '' ? [] : [[tool.name, hint] as const]
  }))
}

export interface GeminiInteractionsRequest {
  model: string
  input: GeminiInteractionsStep[]
  stream: true
  store: false
  system_instruction?: string
  tools?: GeminiInteractionsTool[]
  generation_config: {
    max_output_tokens?: number
    thinking_level?: string
    thinking_summaries?: 'auto'
    tool_choice?: GeminiInteractionsToolChoice
  }
}

export type GeminiInteractionsTurn = {
  wire: 'interactions'
  model: string
  parts: GeminiInteractionsStep[]
  calls: Array<{ id: string; name: string }>
  projection: string
  refused?: Array<{ id: string; reason: string }>
}

const REPLAYED_STEPS: ReadonlySet<string> = new Set(['thought', 'model_output', 'function_call', 'tool_search_call', 'tool_search_result'])

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function replayTurn(value: unknown, row: CompatMessage, road: GeminiInteractionsRoad): GeminiInteractionsTurn | undefined {
  const item = record(value)
  if (item?.wire !== 'interactions' || typeof item.model !== 'string' || !Array.isArray(item.parts) || !Array.isArray(item.calls) || item.projection !== JSON.stringify(row)) return undefined
  if (item.calls.some(call => typeof record(call)?.id !== 'string' || typeof record(call)?.name !== 'string')) return undefined
  if (item.refused !== undefined && (!Array.isArray(item.refused) || item.refused.some(value => typeof record(value)?.id !== 'string' || typeof record(value)?.reason !== 'string'))) return undefined
  for (const raw of item.parts) {
    const step = record(raw)
    if (typeof step?.type !== 'string' || !REPLAYED_STEPS.has(step.type)) return undefined
    if (step.signature !== undefined && typeof step.signature !== 'string') return undefined
    if (step.type === 'function_call' && (typeof step.id !== 'string' || typeof step.name !== 'string')) return undefined
    if (step.type === 'tool_search_call' && (road.deferredNames === undefined || typeof step.id !== 'string')) return undefined
    if (step.type === 'tool_search_result' && (road.deferredNames === undefined || typeof step.call_id !== 'string')) return undefined
  }
  return value as GeminiInteractionsTurn
}

function geminiInteractionsTools(tools: readonly CompatTool[] | undefined, road: GeminiInteractionsRoad): GeminiInteractionsTool[] | undefined {
  if (!tools?.length) return undefined
  const declared = (tool: CompatTool): GeminiInteractionsFunction => ({
    type: 'function',
    name: tool.function.name,
    ...(tool.function.description ? { description: tool.function.description } : {}),
    parameters: codeAssistSchema(tool.function.parameters, GEMINI_SCHEMA_GRAMMAR),
  })
  const deferredNames = road.deferredNames
  if (deferredNames === undefined) return tools.map(declared)
  const deferred = tools.filter(tool => deferredNames.has(tool.function.name)).sort((a, b) => (a.function.name < b.function.name ? -1 : a.function.name > b.function.name ? 1 : 0))
  const marked = (tool: CompatTool): GeminiInteractionsTool => {
    const hint = road.searchHints?.get(tool.function.name)
    return { ...declared(tool), defer_loading: true, ...(hint !== undefined ? { short_description: hint } : {}) }
  }
  return [{ type: 'tool_search' }, ...deferred.map(marked), ...tools.filter(tool => !deferredNames.has(tool.function.name)).map(declared)]
}

function interactionContents(content: CompatMessage['content']): GeminiInteractionsContent[] {
  return geminiContentParts(content).map((part): GeminiInteractionsContent => {
    if (part.inlineData) return { type: part.inlineData.mimeType.startsWith('image/') ? 'image' : 'document', mime_type: part.inlineData.mimeType, data: part.inlineData.data }
    if (part.fileData) return { type: 'image', uri: part.fileData.fileUri }
    return { type: 'text', text: part.text ?? '' }
  })
}

export function nestGeminiResultMedia(request: GeminiInteractionsRequest, messages: readonly Message[], accepted: readonly string[], pinnedSources: ReadonlyMap<string, string>): GeminiInteractionsRequest {
  const media = toolResultMedia(messages)
  if (media.size === 0) return request
  const input: GeminiInteractionsStep[] = []
  let awaiting: Array<{ step: Extract<GeminiInteractionsStep, { type: 'function_result' }>; payloads: string[] }> = []
  const nests = (item: GeminiInteractionsContent): boolean => {
    if (item.type === 'text' || item.mime_type === undefined || !accepted.includes(item.mime_type)) return false
    const payload = 'data' in item ? item.data : pinnedSources.get(item.uri)
    if (payload === undefined) return false
    for (const waiting of awaiting) {
      const at = waiting.payloads.indexOf(payload)
      if (at === -1) continue
      waiting.payloads.splice(at, 1)
      const { result } = waiting.step
      waiting.step.result = [...(typeof result === 'string' ? [{ type: 'text' as const, text: result }] : result), item]
      return true
    }
    return false
  }
  for (const step of request.input) {
    if (step.type === 'function_result') {
      const own = { ...step }
      const payloads = media.get(step.call_id)
      if (payloads?.length) awaiting.push({ step: own, payloads: [...payloads] })
      input.push(own)
      continue
    }
    if (step.type !== 'user_input') {
      awaiting = []
      input.push(step)
      continue
    }
    const content = awaiting.length ? step.content.filter(item => !nests(item)) : step.content
    if (content.length) input.push({ ...step, content })
  }
  return { ...request, input }
}

function erroredResults(messages: readonly Message[]): Set<string> {
  const errored = new Set<string>()
  for (const message of messages) {
    if (message.type !== 'user' || !Array.isArray(message.message.content)) continue
    for (const block of message.message.content) if (block.type === 'tool_result' && block.is_error === true) errored.add(block.tool_use_id)
  }
  return errored
}

function toolChoiceOf(choice: CompatChatRequest['tool_choice']): GeminiInteractionsToolChoice | undefined {
  if (typeof choice === 'object') return { allowed_tools: { mode: 'any', tools: [choice.named] } }
  return choice === 'none' ? 'none' : choice === 'required' ? 'any' : undefined
}

function geminiFoldReloadNote(road: GeminiInteractionsRoad): string | null {
  if (road.deferredNames === undefined || road.deferredNames.size === 0 || !road.foldReloadNames?.length) return null
  const names = [...new Set(road.foldReloadNames.filter(name => road.deferredNames!.has(name)))].sort()
  if (names.length === 0) return null
  return `Tools loaded before the fold (${names.join(', ')}) are deferred again after compaction; search for each before calling it.`
}

export function buildGeminiInteractionsRequest(request: CompatChatRequest, messages: readonly Message[], road: GeminiInteractionsRoad): GeminiInteractionsRequest {
  const input: GeminiInteractionsStep[] = []
  const reloadNote = geminiFoldReloadNote(road)
  if (reloadNote !== null) input.push({ type: 'user_input', content: [{ type: 'text', text: reloadNote }] })
  const systems: string[] = []
  const assistants = messages.filter(message => message.type === 'assistant')
  const errored = erroredResults(messages)
  const names = new Map<string, string>()
  let assistantIndex = 0
  for (const row of request.messages) {
    if (!('content' in row)) continue
    if (row.role === 'system') {
      for (const part of geminiContentParts(row.content)) if (part.text !== undefined) systems.push(part.text)
      continue
    }
    if (row.role === 'assistant') {
      const saved = replayTurn(assistants[assistantIndex++]?.geminiProviderTurn, row, road)
      if (saved) {
        input.push(...saved.parts)
        for (const call of saved.calls) names.set(call.id, call.name)
        for (const refusal of saved.refused ?? []) {
          const name = names.get(refusal.id)
          if (name !== undefined) input.push({ type: 'function_result', call_id: refusal.id, name, result: refusal.reason, is_error: true })
        }
        continue
      }
      const text = geminiContentParts(row.content).flatMap(part => (part.text ? [part.text] : [])).join('')
      if (text !== '') input.push({ type: 'model_output', content: [{ type: 'text', text }] })
      for (const call of row.tool_calls ?? []) {
        names.set(call.id, call.function.name)
        input.push({ type: 'function_call', id: call.id, name: call.function.name, arguments: geminiInteractionsReplayArguments(request.model, call.function.arguments), signature: GEMINI_SKIP_SIGNATURE_VALIDATION })
      }
      continue
    }
    if (row.role === 'tool') {
      const id = row.tool_call_id ?? ''
      const name = names.get(id)
      if (name === undefined) throw new Error('a Gemini tool result has no matching function call')
      input.push({ type: 'function_result', call_id: id, name, result: typeof row.content === 'string' ? row.content : JSON.stringify(row.content), ...(errored.has(id) ? { is_error: true as const } : {}) })
      continue
    }
    const content = interactionContents(row.content)
    if (content.length === 0) continue
    const last = input.at(-1)
    if (last?.type === 'user_input') last.content.push(...content)
    else input.push({ type: 'user_input', content })
  }
  const thinkingLevel = geminiInteractionsThinkingLevel(request.extra?.reasoning_effort, road)
  const asked = request.extra?.max_tokens
  const toolChoice = request.tools?.length ? toolChoiceOf(request.tool_choice) : undefined
  const tools = geminiInteractionsTools(request.tools, road)
  return {
    model: request.model,
    input,
    stream: true,
    store: false,
    ...(systems.length ? { system_instruction: systems.join('\n\n') } : {}),
    ...(tools !== undefined ? { tools } : {}),
    generation_config: {
      ...(typeof asked === 'number' ? { max_output_tokens: road.outputCeiling === undefined ? asked : Math.min(asked, road.outputCeiling) } : {}),
      ...(thinkingLevel !== undefined ? { thinking_level: thinkingLevel } : {}),
      ...(request.extra?.thinking_summaries === 'auto' ? { thinking_summaries: 'auto' as const } : {}),
      ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
    },
  }
}

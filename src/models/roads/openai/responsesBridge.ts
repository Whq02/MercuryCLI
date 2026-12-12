import type { JsonOutputFormat, MessageParam, TextPhase } from '../../../engine/message-shapes/wire.js'
import { toOpenaiStrictSchema } from '../../../engine/message-shapes/structuredOutputDialect.js'
import { toOpenaiStrictToolSchema } from '../../../engine/message-shapes/toolSchemaDialect.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { requestTurnOf } from '../../../engine/rows/request.js'
import type { ApiShapedTool } from '../zai/zaiCodec.js'
import type {
  OpenaiFunctionTool,
  OpenaiInputItem,
  OpenaiMessageItem,
  OpenaiPromptCacheBreakpoint,
  OpenaiToolSearchCallItem,
  OpenaiToolSearchOutputItem,
  OpenaiToolSearchTool,
  OpenaiWebSearchTool,
} from './openaiWire.js'
import type { OpenaiResponsesRequest } from './openaiWire.js'
import type { EffortWireFact } from '../../effort/effortStamp.js'
import type { NativeWebSearchRequest } from '../../../tools/engines/web-search/nativeSearchRequest.js'
import { flagEnabled } from '../../../platform/substrate/flagRegistry.js'
import { wrapInSystemReminder } from '../../../engine/message-shapes/text.js'
import { pdfBlockData } from '../pdfBlock.js'


export interface OpenaiTurnRecord {
  provider: 'openai'
  responseId?: string
  items: OpenaiInputItem[]
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined
}

function wellFormed(text: string): string {
  return text.toWellFormed()
}

function decodeReplayItem(raw: unknown): OpenaiInputItem | undefined {
  const o = asRecord(raw)
  if (!o) return undefined
  if (o.type === 'reasoning') {
    const summaryRaw = Array.isArray(o.summary) ? o.summary : []
    const summary: Array<{ type: 'summary_text'; text: string }> = []
    for (const s of summaryRaw) {
      const rec = asRecord(s)
      if (rec?.type === 'summary_text' && typeof rec.text === 'string') {
        summary.push({ type: 'summary_text', text: wellFormed(rec.text) })
      }
    }
    return {
      type: 'reasoning',
      ...(typeof o.id === 'string' ? { id: o.id } : {}),
      summary,
      ...(Array.isArray(o.content) ? { content: o.content } : {}),
      ...(typeof o.encrypted_content === 'string'
        ? { encrypted_content: o.encrypted_content }
        : {}),
    }
  }
  if (o.type === 'function_call') {
    if (typeof o.call_id !== 'string' || typeof o.name !== 'string') return undefined
    return {
      type: 'function_call',
      call_id: o.call_id,
      name: o.name,
      arguments: typeof o.arguments === 'string' ? wellFormed(o.arguments) : '{}',
      ...(typeof o.id === 'string' ? { id: o.id } : {}),
    }
  }
  if (o.type === 'message' && o.role === 'assistant') {
    const contentRaw = Array.isArray(o.content) ? o.content : []
    const content: OpenaiMessageItem['content'] = []
    for (const part of contentRaw) {
      const rec = asRecord(part)
      if (rec?.type === 'output_text' && typeof rec.text === 'string') {
        content.push({ type: 'output_text', text: wellFormed(rec.text) })
      }
    }
    if (content.length === 0) return undefined
    const phase = o.phase === 'commentary' || o.phase === 'final_answer' ? o.phase : undefined
    return { type: 'message', role: 'assistant', content, ...(phase ? { phase } : {}) }
  }
  if (o.type === 'tool_search_call' || o.type === 'tool_search_output') {
    return { ...o, type: o.type } as OpenaiToolSearchCallItem | OpenaiToolSearchOutputItem
  }
  return undefined
}

export function decodeOpenaiTurnRecord(raw: unknown): OpenaiTurnRecord | undefined {
  const o = asRecord(raw)
  if (!o || o.provider !== 'openai' || !Array.isArray(o.items)) return undefined
  const items: OpenaiInputItem[] = []
  for (const item of o.items) {
    const decoded = decodeReplayItem(item)
    if (decoded) items.push(decoded)
  }
  if (items.length === 0) return undefined
  return {
    provider: 'openai',
    items,
    ...(typeof o.responseId === 'string' ? { responseId: o.responseId } : {}),
  }
}


const nonStrictToolsLogged = new Set<string>()

function mapToolsToOpenai(tools: readonly ApiShapedTool[], deferred?: ReadonlySet<string>): OpenaiFunctionTool[] {
  return tools.map(t => {
    const form = toOpenaiStrictToolSchema(t.input_schema)
    if (!form.strict) {
      const key = `${t.name}\n${form.reason}`
      if (!nonStrictToolsLogged.has(key)) {
        nonStrictToolsLogged.add(key)
        logForDebugging(`[openai] tool ${t.name} is sent non-strict (the model may omit optional fields; its schema cannot be made strict: ${form.reason})`)
      }
    }
    return {
      type: 'function',
      name: t.name,
      ...(t.description ? { description: t.description } : {}),
      parameters: form.strict ? form.schema : t.input_schema,
      strict: form.strict,
      ...(deferred?.has(t.name) ? { defer_loading: true } : {}),
    }
  })
}

const OPENAI_TOOL_SEARCH_TOOL: OpenaiToolSearchTool = { type: 'tool_search' }

export function loadedToolNamesOf(items: readonly OpenaiInputItem[]): string[] {
  const names: string[] = []
  const walk = (tools: unknown): void => {
    if (!Array.isArray(tools)) return
    for (const raw of tools) {
      const tool = asRecord(raw)
      if (tool === undefined) continue
      if (tool.type === 'namespace') walk(tool.tools)
      else if (typeof tool.name === 'string') names.push(tool.name)
    }
  }
  for (const item of items) {
    if (item.type === 'tool_search_output') walk(item.tools)
  }
  return names
}

export interface BridgeMessage {
  role: 'user' | 'assistant'
  content: MessageParam['content']
  turnId?: string
  turnRecord?: OpenaiTurnRecord
}

function imageUrlOfBlock(block: unknown): string | undefined {
  const source = (block as { source?: Record<string, unknown> }).source
  if (!source) return undefined
  if (source.type === 'base64' && typeof source.data === 'string') {
    const media = typeof source.media_type === 'string' ? source.media_type : 'image/png'
    return `data:${media};base64,${source.data}`
  }
  if (source.type === 'url' && typeof source.url === 'string') return source.url
  return undefined
}

function toolResultOutput(
  content: unknown,
  isError: boolean,
  imagesSupported: boolean,
  pdfSupported: boolean,
): string | Array<{ type: 'input_text'; text: string } | { type: 'input_image'; image_url: string } | { type: 'input_file'; filename: string; file_data: string }> {
  const prefix = isError ? '[tool error] ' : ''
  if (typeof content === 'string') return `${prefix}${wellFormed(content)}`
  if (content === undefined || content === null) return prefix
  if (!Array.isArray(content)) return `${prefix}${wellFormed(JSON.stringify(content))}`
  const texts: string[] = []
  const images: string[] = []
  const files: string[] = []
  for (const part of content) {
    const rec = typeof part === 'object' && part !== null ? (part as Record<string, unknown>) : undefined
    if (rec?.type === 'text') texts.push(wellFormed(String(rec.text ?? '')))
    else if (rec?.type === 'image') {
      const url = imagesSupported ? imageUrlOfBlock(rec) : undefined
      if (url) images.push(url)
      else texts.push('[image]')
    } else if (rec?.type === 'document') {
      const data = pdfSupported ? pdfBlockData(rec) : undefined
      if (data !== undefined) files.push(data)
      else texts.push('[document]')
    }
  }
  const joined = `${prefix}${texts.join('')}`
  if (images.length === 0 && files.length === 0) return joined
  return [
    { type: 'input_text' as const, text: joined },
    ...images.map(image_url => ({ type: 'input_image' as const, image_url })),
    ...files.map(data => ({ type: 'input_file' as const, filename: 'document.pdf', file_data: `data:application/pdf;base64,${data}` })),
  ]
}

export function requestCarriesInputImage(request: { input?: unknown }): boolean {
  if (!Array.isArray(request.input)) return false
  for (const item of request.input as Array<Record<string, unknown>>) {
    const parts = item.type === 'message' ? item.content : item.type === 'function_call_output' ? item.output : undefined
    if (!Array.isArray(parts)) continue
    if (parts.some(part => typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'input_image')) return true
  }
  return false
}

type UserPart = OpenaiMessageItem['content'][number]

function flushUserParts(out: OpenaiInputItem[], parts: UserPart[]): void {
  if (parts.length === 0) return
  out.push({ type: 'message', role: 'user', content: [...parts] })
  parts.length = 0
}

function mapUserMessage(
  out: OpenaiInputItem[],
  message: BridgeMessage,
  imagesSupported: boolean,
  pdfSupported: boolean,
): void {
  const turn = requestTurnOf('user', message.content)
  if (turn.stringContent !== undefined) {
    if (turn.stringContent.trim() !== '') out.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: wellFormed(turn.stringContent) }] })
    return
  }
  const parts: UserPart[] = []
  const pushText = (rawText: string): void => {
    const text = wellFormed(rawText)
    const last = parts.at(-1)
    if (last && last.type === 'input_text') last.text += `\n${text}`
    else parts.push({ type: 'input_text', text })
  }
  for (const item of turn.items) {
    if (item.type === 'text') pushText(item.text)
    else if (item.value.type === 'image') {
      const url = imagesSupported ? imageUrlOfBlock(item.value) : undefined
      if (url) parts.push({ type: 'input_image', image_url: url })
      else pushText('[image]')
    } else if (item.value.type === 'document') {
      const data = pdfSupported ? pdfBlockData(item.value) : undefined
      if (data !== undefined) parts.push({ type: 'input_file', filename: 'document.pdf', file_data: `data:application/pdf;base64,${data}` })
      else pushText('[document]')
    } else if (item.type === 'tool_result') {
      flushUserParts(out, parts)
      out.push({ type: 'function_call_output', call_id: item.call_id, output: toolResultOutput(item.output, (item.value as { is_error?: boolean }).is_error === true, imagesSupported, pdfSupported) })
    } else pushText(`[${item.value.type}]`)
  }
  flushUserParts(out, parts)
}

function mapDerivedAssistantMessage(out: OpenaiInputItem[], message: BridgeMessage): void {
  const turn = requestTurnOf('assistant', message.content)
  if (turn.stringContent !== undefined) {
    if (turn.stringContent.trim() !== '') out.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: wellFormed(turn.stringContent) }] })
    return
  }
  const texts: string[] = []
  let textsPhase: TextPhase | undefined
  const flushTexts = (): void => {
    if (texts.length === 0) return
    out.push({ type: 'message', role: 'assistant', content: texts.map(text => ({ type: 'output_text' as const, text: wellFormed(text) })), ...(textsPhase ? { phase: textsPhase } : {}) })
    texts.length = 0
    textsPhase = undefined
  }
  for (const item of turn.items) {
    if (item.type === 'text') {
      if (texts.length > 0 && item.phase !== textsPhase) flushTexts()
      textsPhase = item.phase
      texts.push(item.text)
    } else if (item.type === 'tool_call' && item.native === 'tool_use') {
      flushTexts()
      out.push({ type: 'function_call', call_id: item.call_id, name: item.tool, arguments: wellFormed(JSON.stringify(item.input ?? {})) })
    }
  }
  flushTexts()
}

const replayPruneCensus = { items: 0, bytes: 0 }

export function mapMessagesToOpenaiInput(
  messages: readonly BridgeMessage[],
  opts?: { imagesSupported?: boolean; pdfSupported?: boolean },
): OpenaiInputItem[] {
  const imagesSupported = opts?.imagesSupported !== false
  const out: OpenaiInputItem[] = []
  const prunePrior = flagEnabled('MERCURY_GPT_PRUNE_PRIOR_REASONING')
  let lastUserIndex = -1
  if (prunePrior) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === 'user') {
        lastUserIndex = i
        break
      }
    }
  }
  let index = 0
  while (index < messages.length) {
    const message = messages[index]!
    if (message.role === 'user') {
      mapUserMessage(out, message, imagesSupported, opts?.pdfSupported === true)
      index += 1
      continue
    }
    const turn: BridgeMessage[] = [message]
    let next = index + 1
    while (
      next < messages.length &&
      messages[next]!.role === 'assistant' &&
      messages[next]!.turnId !== undefined &&
      messages[next]!.turnId === message.turnId
    ) {
      turn.push(messages[next]!)
      next += 1
    }
    const record = turn.find(row => row.turnRecord)?.turnRecord
    if (record) {
      if (prunePrior && index < lastUserIndex) {
        for (const item of record.items) {
          if (item.type !== 'reasoning') {
            out.push(item)
            continue
          }
          replayPruneCensus.items++
          replayPruneCensus.bytes += Buffer.byteLength(JSON.stringify(item), 'utf8')
        }
      } else {
        out.push(...record.items)
      }
    } else {
      for (const row of turn) mapDerivedAssistantMessage(out, row)
    }
    index = next
  }
  return out
}


interface BuildOpenaiRequestInput {
  model: string
  instructions?: string
  developer?: string
  developerCacheBreakpoint?: OpenaiPromptCacheBreakpoint
  sessionText?: string
  sessionRole?: 'developer' | 'user'
  messages: readonly BridgeMessage[]
  tools?: readonly ApiShapedTool[]
  reasoningEffort?: string
  promptCacheKey?: string
  imagesSupported?: boolean
  pdfSupported?: boolean
  outputFormat?: JsonOutputFormat
  nativeWebSearch?: NativeWebSearchRequest & { nativeKey: boolean }
  deferredToolNames?: ReadonlySet<string>
  toolSearch?: boolean
  carriedTools?: readonly ApiShapedTool[]
  maxOutputTokens?: number
  maxBuiltInToolCalls?: number
  toolChoice?: OpenaiResponsesRequest['tool_choice']
}

function webSearchToolFor(request: NonNullable<BuildOpenaiRequestInput['nativeWebSearch']>): OpenaiWebSearchTool {
  const domains = (values: string[] = []) => values.map(value => value.trim()).filter(Boolean).slice(0, request.nativeKey ? 100 : 20)
  const allowed = domains(request.allowedDomains)
  if (allowed.length) return { type: 'web_search', filters: { allowed_domains: allowed } }
  const blocked = request.nativeKey ? domains(request.blockedDomains) : []
  return { type: 'web_search', ...(blocked.length ? { filters: { blocked_domains: blocked } } : {}) }
}

export function openaiEffortWireFact(request: OpenaiResponsesRequest, supported: boolean): EffortWireFact {
  const effort = request.reasoning?.effort
  if (typeof effort === 'string' && effort !== '') return { kind: 'sent', parameter: 'reasoning.effort', value: effort }
  return supported ? { kind: 'omitted' } : { kind: 'unsupported' }
}

export function responsesPrefix(i: Pick<BuildOpenaiRequestInput, 'developer' | 'developerCacheBreakpoint' | 'sessionText' | 'sessionRole'>): OpenaiInputItem[] {
  const leading: OpenaiInputItem[] = []
  if (i.developer && i.developer.trim() !== '') {
    leading.push({
      type: 'message',
      role: 'developer',
      content: [
        {
          type: 'input_text',
          text: wellFormed(i.developer),
          ...(i.developerCacheBreakpoint ? { prompt_cache_breakpoint: i.developerCacheBreakpoint } : {}),
        },
      ],
    })
  }
  if (i.sessionText && i.sessionText.trim() !== '') {
    if (i.sessionRole === 'developer') {
      leading.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: wellFormed(i.sessionText) }] })
    } else {
      leading.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: wrapInSystemReminder(wellFormed(i.sessionText)) }] })
    }
  }
  return leading
}

export function buildOpenaiResponsesRequest(
  i: BuildOpenaiRequestInput,
): OpenaiResponsesRequest {
  const functionTools = i.tools && i.tools.length > 0 ? mapToolsToOpenai(i.tools, i.deferredToolNames) : []
  const hostedTools = i.nativeWebSearch ? [webSearchToolFor(i.nativeWebSearch)] : []
  const searchTools = i.toolSearch ? [OPENAI_TOOL_SEARCH_TOOL] : []
  const composed = [...functionTools, ...hostedTools, ...searchTools]
  const tools = composed.length > 0 ? composed : undefined
  const turns = mapMessagesToOpenaiInput(i.messages, {
    imagesSupported: i.imagesSupported !== false,
    pdfSupported: i.pdfSupported === true,
  })
  const leading = responsesPrefix(i)
  if (i.carriedTools && i.carriedTools.length > 0) {
    leading.push({ type: 'additional_tools', role: 'developer', tools: mapToolsToOpenai(i.carriedTools) })
  }
  const input: OpenaiInputItem[] = leading.length > 0 ? [...leading, ...turns] : turns
  return {
    model: i.model,
    ...(i.instructions && i.instructions.trim() !== ''
      ? { instructions: wellFormed(i.instructions) }
      : {}),
    input,
    ...(tools ? { tools, tool_choice: i.toolChoice ?? ('auto' as const), parallel_tool_calls: true } : {}),
    reasoning: {
      ...(i.reasoningEffort ? { effort: i.reasoningEffort } : {}),
      summary: 'auto' as const,
    },
    store: false,
    stream: true,
    include: ['reasoning.encrypted_content'],
    ...(i.maxOutputTokens !== undefined ? { max_output_tokens: i.maxOutputTokens } : {}),
    ...(i.maxBuiltInToolCalls !== undefined ? { max_tool_calls: i.maxBuiltInToolCalls } : {}),
    ...(i.promptCacheKey ? { prompt_cache_key: i.promptCacheKey } : {}),
    ...(i.outputFormat
      ? {
          text: {
            format: {
              type: 'json_schema' as const,
              name: 'mercury_structured_output',
              schema: toOpenaiStrictSchema(i.outputFormat.schema),
            },
          },
        }
      : {}),
  }
}

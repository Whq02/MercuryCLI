import type { Message } from '../../../../engine/message-shapes/message.js'
import type { CompatChatRequest } from '../../../roads/openaicompat/compatChatClient.js'

interface KiroToolUse {
  name: string
  toolUseId: string
  input: Record<string, unknown>
}

interface KiroToolResult {
  content: { text: string }[]
  status: 'success' | 'error'
  toolUseId: string
}

interface KiroToolSpec {
  toolSpecification: { name: string; description: string; inputSchema: { json: unknown } }
}

interface KiroImage {
  format: 'jpeg' | 'png' | 'gif' | 'webp'
  source: { bytes: string }
}

interface KiroUserInput {
  content: string
  modelId: string
  origin: 'KIRO_CLI'
  images?: KiroImage[]
  userInputMessageContext?: { toolResults?: KiroToolResult[]; tools?: KiroToolSpec[] }
}

type KiroHistoryEntry = { userInputMessage: KiroUserInput } | { assistantResponseMessage: { content: string; toolUses?: KiroToolUse[] } }

type KiroThinking =
  | { thinking: { type: 'adaptive'; display: 'summarized' }; output_config: { effort: string }; max_tokens?: number }
  | { reasoning: { effort: string } }

export interface KiroRequest {
  agentMode: 'vibe'
  conversationState: {
    chatTriggerType: 'MANUAL'
    agentTaskType: 'vibe'
    conversationId: string
    currentMessage: { userInputMessage: KiroUserInput }
    history?: KiroHistoryEntry[]
  }
  profileArn?: string
  additionalModelRequestFields?: KiroThinking
}

interface UserTurn {
  role: 'user'
  texts: string[]
  images: KiroImage[]
  results: KiroToolResult[]
}

interface AssistantTurn {
  role: 'assistant'
  text: string
  toolUses: KiroToolUse[]
}

type Part = { type?: unknown; text?: unknown; image_url?: { url?: unknown } }

const CONTINUATION = 'Please proceed with the task.'
const HISTORICAL_TOOL = 'Tool used in conversation history.'
const HISTORICAL_IMAGE = '(image omitted from history)'
const CURRENT_RESULT_IMAGE = '(see attached image)'
const RESULT_LIMIT_BYTES = 800_000
const IMAGE_FORMATS: Readonly<Record<string, KiroImage['format']>> = { 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }
const UTF8 = new TextEncoder()

function toolUseId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
}

function joined(prefix: string, content: string): string {
  return prefix !== '' && content !== '' ? `${prefix}\n\n${content}` : `${prefix}${content}`
}

function capped(text: string): string {
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= RESULT_LIMIT_BYTES) return text
  const marker = (kept: number): string => `[Tool result truncated: only the first ${kept} of ${bytes} UTF-8 bytes were sent. Re-run the tool with a narrower scope if the omitted part is needed.]`
  const { read, written } = UTF8.encodeInto(text, new Uint8Array(RESULT_LIMIT_BYTES - Buffer.byteLength(marker(RESULT_LIMIT_BYTES), 'utf8') - 2))
  return `${text.slice(0, read)}\n\n${marker(written)}`
}

function imageOf(url: unknown): KiroImage {
  const match = typeof url === 'string' ? /^data:([^;,]+);base64,(.*)$/s.exec(url) : null
  const format = match === null ? undefined : IMAGE_FORMATS[match[1]!.toLowerCase()]
  if (match === null || format === undefined) throw new Error(`Kiro takes an image only as a JPEG, PNG, GIF or WebP data address; this one is ${match?.[1] ?? 'an address on the web'}`)
  return { format, source: { bytes: match[2]! } }
}

function partsOf(content: unknown): { text: string; images: KiroImage[] } {
  if (typeof content === 'string') return { text: content.toWellFormed(), images: [] }
  if (!Array.isArray(content)) return { text: '', images: [] }
  let text = ''
  const images: KiroImage[] = []
  for (const part of content as Part[]) {
    if (part.type === 'text' && typeof part.text === 'string') text += part.text
    else if (part.type === 'image_url') images.push(imageOf(part.image_url?.url))
  }
  return { text: text.toWellFormed(), images }
}

function failedResults(messages: readonly Message[]): Set<string> {
  const failed = new Set<string>()
  for (const message of messages) {
    if (message.type !== 'user' || typeof message.message.content === 'string') continue
    for (const block of message.message.content as unknown as { type?: unknown; tool_use_id?: unknown; is_error?: unknown }[]) {
      if (block.type === 'tool_result' && block.is_error === true && typeof block.tool_use_id === 'string') failed.add(toolUseId(block.tool_use_id))
    }
  }
  return failed
}

function argumentsOf(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw.trim() === '' ? '{}' : raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function turnsOf(request: CompatChatRequest, failed: ReadonlySet<string>): { system: string; turns: (UserTurn | AssistantTurn)[] } {
  const system: string[] = []
  const turns: (UserTurn | AssistantTurn)[] = []
  const userTurn = (): UserTurn => {
    const last = turns.at(-1)
    if (last?.role === 'user') return last
    const turn: UserTurn = { role: 'user', texts: [], images: [], results: [] }
    turns.push(turn)
    return turn
  }
  for (const message of request.messages) {
    if ('tools' in message) continue
    if (message.role === 'system') {
      const { text } = partsOf(message.content)
      if (text.trim() !== '') system.push(text)
    } else if (message.role === 'user') {
      const { text, images } = partsOf(message.content)
      const turn = userTurn()
      if (text !== '') turn.texts.push(text)
      turn.images.push(...images)
    } else if (message.role === 'tool') {
      const { text, images } = partsOf(message.content)
      const id = toolUseId(message.tool_call_id ?? '')
      const turn = userTurn()
      turn.images.push(...images)
      turn.results.push({ content: [{ text: text !== '' ? text : images.length > 0 ? CURRENT_RESULT_IMAGE : '' }], status: failed.has(id) ? 'error' : 'success', toolUseId: id })
    } else {
      const text = partsOf(message.content).text
      const toolUses = (message.tool_calls ?? []).map(call => ({ name: call.function.name, toolUseId: toolUseId(call.id), input: argumentsOf(call.function.arguments) }))
      if (text === '' && toolUses.length === 0) continue
      const last = turns.at(-1)
      if (last?.role === 'assistant') {
        last.text += text
        last.toolUses.push(...toolUses)
      } else {
        if (last === undefined) userTurn()
        turns.push({ role: 'assistant', text, toolUses })
      }
    }
  }
  userTurn()
  return { system: system.join('\n'), turns }
}

function thinkingOf(request: CompatChatRequest): KiroThinking | undefined {
  const effort = request.extra?.reasoning_effort
  if (typeof effort !== 'string' || effort === '') return undefined
  if (!/claude/i.test(request.model)) return { reasoning: { effort } }
  const cap = [request.extra?.max_tokens, request.extra?.max_completion_tokens].find((value): value is number => typeof value === 'number' && value > 0)
  return { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort }, ...(cap !== undefined ? { max_tokens: Math.floor(cap) } : {}) }
}

export function kiroRequest(request: CompatChatRequest, messages: readonly Message[], profileArn: string | undefined, conversationId: string): KiroRequest {
  const { system, turns } = turnsOf(request, failedResults(messages))
  const current = turns.pop() as UserTurn
  const contentOf = (turn: UserTurn, first: boolean, images: string): string => {
    let content = turn.texts.reduce((all, text) => joined(all, text), '')
    if (content === '' && turn.images.length > 0) content = images
    if (first && system !== '') content = joined(system, content)
    return content.trim() !== '' || turn.results.length > 0 ? content : CONTINUATION
  }
  const results = (turn: UserTurn): KiroToolResult[] => turn.results.map(result => ({ ...result, content: result.content.map(part => ({ text: capped(part.text === CURRENT_RESULT_IMAGE ? HISTORICAL_IMAGE : part.text) })) }))
  const history: KiroHistoryEntry[] = turns.map((turn, index) => {
    if (turn.role === 'assistant') return { assistantResponseMessage: { content: turn.text.toWellFormed(), ...(turn.toolUses.length > 0 ? { toolUses: turn.toolUses } : {}) } }
    const answered = results(turn)
    return { userInputMessage: { content: contentOf(turn, index === 0, HISTORICAL_IMAGE), modelId: request.model, origin: 'KIRO_CLI', ...(answered.length > 0 ? { userInputMessageContext: { toolResults: answered } } : {}) } }
  })
  const tools: KiroToolSpec[] = (request.tools ?? []).map(tool => ({ toolSpecification: { name: tool.function.name, description: tool.function.description ?? tool.function.name, inputSchema: { json: tool.function.parameters ?? { type: 'object', properties: {} } } } }))
  const declared = new Set(tools.map(tool => tool.toolSpecification.name))
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue
    for (const { name } of turn.toolUses) {
      if (declared.has(name)) continue
      declared.add(name)
      tools.push({ toolSpecification: { name, description: HISTORICAL_TOOL, inputSchema: { json: { type: 'object', properties: {} } } } })
    }
  }
  const toolResults = current.results.map(result => ({ ...result, content: result.content.map(part => ({ text: capped(part.text) })) }))
  const thinking = thinkingOf(request)
  return {
    agentMode: 'vibe',
    conversationState: {
      chatTriggerType: 'MANUAL',
      agentTaskType: 'vibe',
      conversationId,
      currentMessage: {
        userInputMessage: {
          content: contentOf(current, history.length === 0, ''),
          modelId: request.model,
          origin: 'KIRO_CLI',
          ...(current.images.length > 0 ? { images: current.images } : {}),
          ...(toolResults.length > 0 || tools.length > 0 ? { userInputMessageContext: { ...(toolResults.length > 0 ? { toolResults } : {}), ...(tools.length > 0 ? { tools } : {}) } } : {}),
        },
      },
      ...(history.length > 0 ? { history } : {}),
    },
    ...(profileArn !== undefined ? { profileArn } : {}),
    ...(thinking !== undefined ? { additionalModelRequestFields: thinking } : {}),
  }
}

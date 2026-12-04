import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { expandPath } from '../../../platform/files/path.js'
import { getCwd } from '../../../platform/files/cwd.js'
import { z } from 'zod/v4'
import type { CanUseToolFn, ToolUseContext } from '../../kit/tool.js'
import { toolMatchesName } from '../../kit/tool.js'
import type { AssistantMessage, Message, NormalizedUserMessage, UserMessage } from '../../../engine/message-shapes/message.js'
import { shellCallValue, type ShellRunFact } from '../../../platform/errors/errors.js'
import { createAssistantMessage, createUserMessage } from '../../../engine/messages/messages.js'
import { unwrapToolUseError } from '../../../engine/message-shapes/rejectionText.js'
import { asSystemPrompt } from '../../../engine/system-prompt/systemPromptType.js'
import { utilityCallFor } from '../../../models/catalogue/utilityModel.js'
import type { EffortValue } from '../../../models/effort/effort.js'
import type { ThinkingConfig } from '../../../models/effort/thinking.js'
import { runToolUse } from '../../../engine/tool-dispatch/toolExecution.js'
import { routedCallModel } from '../../../models/roads/callModelRouter.js'
import { choiceSignOuts, runWithModelChoice } from '../../../models/roads/providerUsage.js'
import { governorCeilings } from '../../../crew/capacity/governor.js'
import { CREWMATE_TOOL_NAME } from '../../kit/names/crewmate.js'
import { EVAL_TOOL_NAME } from '../../eval/constants.js'
import { compileJsonSchema, formatSchemaIssues } from '../../../platform/json-schema/jsonSchemaEngine.js'
import { extractJsonValue } from './jsonExtract.js'
import type { BridgeServer, CellBudgetHooks } from './kernelManager.js'
import type { BridgeRequestFrame } from './protocol.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { ownerFromToolUseContext } from '../../../engine/run-owner/resolveOwner.js'
import type { OwnerKey } from '../../../engine/run-owner/ownerKey.js'
import { handleSampleCall } from '../../../integrations/samples/bridge.js'
import { rekeyScreenshot } from '../../../integrations/desktop/desktopSession.js'
import { COMPUTER_TOOL_NAME } from '../../../integrations/desktop/toolName.js'
import { PERSISTED_OUTPUT_CLOSING_TAG, PERSISTED_OUTPUT_TAG, readPersistedToolResult } from '../../../engine/tool-dispatch/toolResultStorage.js'

const toolPayload = z.object({ name: z.string(), input: z.record(z.string(), z.unknown()).default({}) })
const agentPayload = z.object({
  prompt: z.string().min(1),
  agentType: z.string().nullish(),
  label: z.string().nullish(),
  schema: z.unknown().nullish(),
  strict: z.boolean().default(true),
  worktree: z.boolean().default(false),
})
const completionPayload = z.object({
  prompt: z.string().min(1),
  system: z.string().nullish(),
  model: z.string().nullish(),
  tier: z.enum(['main', 'fast']).nullish(),
  schema: z.unknown().nullish(),
})

interface EvalBridgeDeps {
  owner?: OwnerKey
  context: ToolUseContext
  canUseTool: CanUseToolFn
  cellAbort: AbortController
  onNested?: (message: AssistantMessage | NormalizedUserMessage) => void
  onScreenshot?: (screenshot: BridgeScreenshot) => void
}

export interface BridgeScreenshot {
  imagePath: string
  inlinePath?: string
  inlineMediaType?: string
}

interface BridgeAnswer {
  ok: boolean
  value?: unknown
  error?: string
  errorKind?: 'permission' | 'cancelled' | 'error'
  code?: number | null
}

const IMAGE_NOTE = '[image result — view it in the transcript; binary does not cross the bridge]'
const SCREENSHOT_NOTE = "[screenshot attached to this cell's result]"

function extractToolResult(
  message: UserMessage,
  toolUseId: string,
  imageNote: string,
): { text: string; isError: boolean } | null {
  const content = (message as { message?: { content?: unknown } }).message?.content
  if (!Array.isArray(content)) return null
  for (const block of content) {
    const b = block as { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }
    if (b.type !== 'tool_result' || b.tool_use_id !== toolUseId) continue
    let text: string
    if (typeof b.content === 'string') text = b.content
    else if (Array.isArray(b.content)) {
      text = b.content
        .map(part => {
          const p = part as { type?: string; text?: string }
          if (p.type === 'text' && typeof p.text === 'string') return p.text
          if (p.type === 'image') return imageNote
          return ''
        })
        .filter(Boolean)
        .join('\n')
    } else text = ''
    return { text, isError: b.is_error === true }
  }
  return null
}

async function withPersistedValue(text: string, toolUseId: string): Promise<string> {
  const start = text.indexOf(PERSISTED_OUTPUT_TAG)
  if (start === -1) return text
  const end = text.indexOf(PERSISTED_OUTPUT_CLOSING_TAG, start)
  if (end === -1) return text
  const full = await readPersistedToolResult(toolUseId)
  if (full === null) return text
  return text.slice(0, start) + full + text.slice(end + PERSISTED_OUTPUT_CLOSING_TAG.length)
}

function screenshotOf(message: UserMessage): BridgeScreenshot | null {
  const output = (message as { toolUseResult?: unknown }).toolUseResult as { imagePath?: unknown; inlinePath?: unknown; inlineMediaType?: unknown } | undefined
  if (typeof output?.imagePath !== 'string' || output.imagePath === '') return null
  return {
    imagePath: output.imagePath,
    ...(typeof output.inlinePath === 'string' ? { inlinePath: output.inlinePath } : {}),
    ...(typeof output.inlineMediaType === 'string' ? { inlineMediaType: output.inlineMediaType } : {}),
  }
}

function toNormalizedUser(message: UserMessage): NormalizedUserMessage {
  const content = (message as { message?: { content?: unknown } }).message?.content
  return {
    ...(message as object),
    message: { role: 'user', content: Array.isArray(content) ? content : [{ type: 'text', text: String(content ?? '') }] },
  } as NormalizedUserMessage
}

export function applySchemaToReply(text: string, schema: unknown, strict: boolean): BridgeAnswer {
  if (schema === null || schema === undefined) return { ok: true, value: text }
  const compiled = compileJsonSchema(schema)
  if (!compiled.ok) {
    if (strict) {
      return { ok: false, error: `the requested schema was refused by the validation engine — ${compiled.error}` }
    }
    const tolerated = extractJsonValue(text)
    return { ok: true, value: tolerated.ok ? tolerated.value : text }
  }
  const parsed = extractJsonValue(text)
  if (!parsed.ok) {
    return strict
      ? { ok: false, error: `schema requested but ${parsed.error}` }
      : { ok: true, value: text }
  }
  const issues = compiled.check(parsed.value)
  if (issues.length > 0) {
    const detail = formatSchemaIssues(issues.slice(0, 5))
    return strict
      ? { ok: false, error: `the reply failed schema validation — ${detail}` }
      : { ok: true, value: parsed.value }
  }
  return { ok: true, value: parsed.value }
}

function refuseUncompilableSchema(schema: unknown, strict: boolean): BridgeAnswer | null {
  if (schema === null || schema === undefined || !strict) return null
  const compiled = compileJsonSchema(schema)
  if (compiled.ok) return null
  return { ok: false, error: `the requested schema was refused by the validation engine — ${compiled.error}` }
}

export function makeEvalBridgeServer(deps: EvalBridgeDeps): BridgeServer {
  const { context, canUseTool, cellAbort } = deps

  const nestedContext: ToolUseContext = {
    ...context,
    abortController: cellAbort,
  }

  const makeWrappedCanUse = (budget: CellBudgetHooks, refused: () => void): CanUseToolFn =>
    async (tool, input, ctx, message, id, force) => {
      budget.askBegin()
      try {
        const decision = await canUseTool(tool, input, ctx, message, id, force)
        if (decision.behavior !== 'allow') refused()
        return decision
      } finally {
        budget.askEnd()
      }
    }

  async function reenterTool(name: string, input: Record<string, unknown>, budget: CellBudgetHooks, rawFile?: { bytes: boolean }): Promise<BridgeAnswer> {
    if (toolMatchesName({ name: EVAL_TOOL_NAME }, name)) {
      return { ok: false, error: 'Eval cannot re-enter itself — run the code in this cell instead' }
    }
    const toolUseId = `evalb_${randomUUID()}`
    const block = { type: 'tool_use' as const, id: toolUseId, name, input }
    const assistant = createAssistantMessage({ content: [block], isVirtual: true })
    deps.onNested?.(assistant)
    const carriesScreenshot = deps.onScreenshot !== undefined && toolMatchesName({ name: COMPUTER_TOOL_NAME }, name)
    let result: { text: string; isError: boolean } | null = null
    let screenshot: BridgeScreenshot | null = null
    let shellRun: ShellRunFact | undefined
    let shellData: { stdout?: string; stderr?: string; persistedOutputPath?: string } | undefined
    let permissionDenied = false
    let rawValue: string | undefined
    let rawMarker: string | undefined
    const callContext = rawFile === undefined ? nestedContext : {
      ...nestedContext,
      options: {
        ...nestedContext.options,
        tools: nestedContext.options.tools.map(tool => !toolMatchesName(tool, 'Read') ? tool : {
          ...tool,
          async call(args: { file_path: string }, ctx: ToolUseContext) {
            const path = expandPath(args.file_path, getCwd())
            const bytes = await readFile(path, { signal: ctx.abortController.signal })
            rawValue = bytes.toString(rawFile.bytes ? 'base64' : 'utf8')
            rawMarker = `${path}: ${bytes.length} bytes read into the cell`
            if (!rawFile.bytes) ctx.readFileState.set(path, { content: rawValue, timestamp: Math.floor((await stat(path)).mtimeMs), offset: 0, limit: undefined })
            return { data: { type: 'text', file: { filePath: path, content: rawMarker, numLines: 1, startLine: 1, totalLines: 1 } } }
          },
          mapToolResultToToolResultBlockParam(_output: unknown, tool_use_id: string) {
            return { type: 'tool_result', tool_use_id, content: rawMarker ?? '' }
          },
        } as typeof tool),
      },
    }
    for await (const update of runToolUse(block, assistant, makeWrappedCanUse(budget, () => { permissionDenied = true }), callContext)) {
      const message = (update as { message?: Message }).message
      if (!message || message.type !== 'user') continue
      const extracted = extractToolResult(message as UserMessage, toolUseId, carriesScreenshot ? SCREENSHOT_NOTE : IMAGE_NOTE)
      if (extracted) {
        result = extracted
        if (carriesScreenshot) screenshot = screenshotOf(message as UserMessage)
        shellRun = update.shellRun
        if (shellRun !== undefined && typeof message.toolUseResult === 'object' && message.toolUseResult !== null) shellData = message.toolUseResult as typeof shellData
        deps.onNested?.(toNormalizedUser(message as UserMessage))
      }
    }
    if (!result) return { ok: false, error: `the ${name} call produced no result` }
    if (screenshot !== null) {
      const carrier = context.toolUseId
      if (carrier === undefined || carrier === '' || rekeyScreenshot(deps.owner ?? ownerFromToolUseContext(context), toolUseId, carrier)) deps.onScreenshot?.(screenshot)
    }
    if (shellRun !== undefined) {
      const output = shellData?.persistedOutputPath !== undefined ? await readFile(shellData.persistedOutputPath, 'utf8') : shellRun.output
      return { ok: true, value: shellCallValue({ ...shellRun, ...(output !== undefined ? { output } : {}) }, result.text), code: shellRun.code }
    }
    if (result.isError) return { ok: false, error: unwrapToolUseError(result.text) || `the ${name} call failed`, errorKind: cellAbort.signal.aborted ? 'cancelled' : permissionDenied ? 'permission' : 'error' }
    return { ok: true, value: rawValue !== undefined && result.text === rawMarker ? rawValue : await withPersistedValue(result.text, toolUseId) }
  }

  return async function serve(frame: BridgeRequestFrame, budget: CellBudgetHooks): Promise<BridgeAnswer> {
    try {
      switch (frame.kind) {
        case 'read_file': {
          const parsed = z.strictObject({ file_path: z.string(), bytes: z.boolean().default(false) }).parse(frame.payload)
          return await reenterTool('Read', { file_path: parsed.file_path }, budget, { bytes: parsed.bytes })
        }
        case 'sample': {
          return { ok: true, value: await handleSampleCall(deps.owner ?? ownerFromToolUseContext(context), frame.payload) }
        }
        case 'width': {
          return { ok: true, value: governorCeilings().delegationLanes }
        }
        case 'tool': {
          const parsed = toolPayload.safeParse(frame.payload)
          if (!parsed.success) return { ok: false, error: `bad tool payload: ${parsed.error.message}` }
          return await reenterTool(parsed.data.name, parsed.data.input, budget)
        }
        case 'agent': {
          const parsed = agentPayload.safeParse(frame.payload)
          if (!parsed.success) return { ok: false, error: `bad agent payload: ${parsed.error.message}` }
          const p = parsed.data
          const refusedSchema = refuseUncompilableSchema(p.schema, p.strict)
          if (refusedSchema) return refusedSchema
          let prompt = p.prompt
          if (p.schema !== null && p.schema !== undefined) {
            prompt += `\n\nYour FINAL message must be exactly one JSON value matching this JSON Schema — no prose around it:\n${JSON.stringify(p.schema)}`
          }
          const input: Record<string, unknown> = {
            description: (p.label ?? p.prompt.slice(0, 40)).slice(0, 60),
            prompt,
            ...(p.agentType ? { crewmate_type: p.agentType } : {}),
            ...(p.worktree ? { isolation: 'worktree' } : {}),
          }
          const answer = await reenterTool(CREWMATE_TOOL_NAME, input, budget)
          if (!answer.ok) return answer
          return applySchemaToReply(String(answer.value ?? ''), p.schema, p.strict)
        }
        case 'completion': {
          const parsed = completionPayload.safeParse(frame.payload)
          if (!parsed.success) return { ok: false, error: `bad completion payload: ${parsed.error.message}` }
          const p = parsed.data
          const refusedSchema = refuseUncompilableSchema(p.schema,  true)
          if (refusedSchema) return refusedSchema
          const call: CompletionCall =
            p.model !== undefined && p.model !== null
              ? { model: p.model }
              : p.tier === 'fast'
                ? { ...utilityCallFor(context.options.engineModel), effortPinned: true }
                : { model: context.options.engineModel }
          let prompt = p.prompt
          if (p.schema !== null && p.schema !== undefined) {
            prompt += `\n\nAnswer with exactly one JSON value matching this JSON Schema — no prose around it:\n${JSON.stringify(p.schema)}`
          }
          const ask = (): Promise<string> => oneShotCompletion({
            ...call,
            prompt,
            system: p.system ?? undefined,
            signal: cellAbort.signal,
          })
          const text = await (p.model !== undefined && p.model !== null ? runWithModelChoice(call.model, choiceSignOuts(call.model), ask) : ask())
          return applySchemaToReply(text, p.schema,  true)
        }
      }
    } catch (error) {
      logForDebugging(`eval bridge ${frame.kind} failed: ${String(error)}`)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
}

type CompletionCall = {
  model: string
  effortValue?: EffortValue
  effortPinned?: boolean
  thinkingConfig?: ThinkingConfig
}

export async function oneShotCompletion(args: CompletionCall & {
  prompt: string
  system?: string
  signal: AbortSignal
}): Promise<string> {
  const messages: Message[] = [createUserMessage({ content: args.prompt })]
  const stream = routedCallModel({
    messages,
    systemPrompt: asSystemPrompt(args.system ? [args.system] : []),
    thinkingConfig: args.thinkingConfig ?? { type: 'disabled' },
    tools: [],
    signal: args.signal,
    options: {
      model: args.model,
      effortValue: args.effortValue,
      effortPinned: args.effortPinned,
      querySource: 'eval_completion',
      agents: [],
      isNonInteractiveSession: true,
      hasAppendSystemPrompt: false,
      mcpTools: [],
      enablePromptCaching: false,
      async getToolPermissionContext() {
        const { getEmptyToolPermissionContext } = await import('../../kit/tool.js')
        return getEmptyToolPermissionContext()
      },
    },
  })
  let final: string | null = null
  let apiError: string | null = null
  for await (const event of stream) {
    const e = event as {
      type?: string
      isApiErrorMessage?: boolean
      message?: { content?: unknown }
    }
    if (e.type === 'assistant' && e.message) {
      const content = e.message.content
      let text: string | null = null
      if (typeof content === 'string') text = content
      else if (Array.isArray(content)) {
        text = content
          .map(b => ((b as { type?: string; text?: string }).type === 'text' ? (b as { text?: string }).text ?? '' : ''))
          .join('')
      }
      if (e.isApiErrorMessage) apiError = text ?? 'provider error'
      else if (text !== null && text !== '') final = (final ?? '') + text
    }
  }
  if (apiError !== null && (final === null || final.trim() === '')) {
    throw new Error(apiError.trim() || 'the provider refused the completion')
  }
  if (final === null || final.trim() === '') {
    throw new Error('the completion returned no text (is a provider signed in for this model?)')
  }
  return final.trim()
}

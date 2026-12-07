import { randomUUID } from 'node:crypto'
import { createTwoFilesPatch } from 'diff'
import type { ContentBlock as AcpContentBlock, RequestPermissionRequest, RequestPermissionResponse, SessionUpdate, StopReason, ToolCallContent } from '@agentclientprotocol/sdk'
import { AGY_CANCEL_GRACE_MS, type AgyClient, type AgySessionOpened } from '../../integrations/antigravity/agyClient.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { AgyFailureError, agyFailureLine, type AgyFailure } from '../../integrations/antigravity/agyFailures.js'
import type { AgyBridge } from '../../integrations/mcp/agyBridge.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { AGY_MODEL, agyModelValueOf, isAgyModel, writeAgyOffer } from '../../models/catalogue/agyModel.js'
import { getSessionId } from '../../boot/process-state/processState.js'
import { getCwd } from '../../platform/files/cwd.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { Stream } from '../../platform/async/stream.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { MCPTool } from '../../tools/mcp/MCPTool.js'
import type { Tool } from '../../tools/kit/tool.js'
import { createAssistantAPIErrorMessage, createAssistantMessage, createUserMessage } from '../message-shapes/factories.js'
import type { AssistantMessage, Message, UserMessage } from '../message-shapes/message.js'
import type { ContentBlock } from '../message-shapes/wire.js'
import { createSystemMessage, createUserInterruptionMessage } from '../messages/messages.js'
import { isOperatorTurn } from '../message-shapes/operatorTurns.js'
import { turnCutOfText } from '../message-shapes/turnCut.js'
import type { Terminal } from '../turn-entry/transitions.js'
import { createEventMint, type RunEvent } from './events.js'
import type { TurnParams } from './turn-machine.js'

type LinkTurn = {
  update: (update: SessionUpdate) => void
  ask: (req: RequestPermissionRequest, signal: AbortSignal) => Promise<RequestPermissionResponse>
}

type AgyLink = {
  client: AgyClient
  bridge: AgyBridge
  close: () => Promise<void>
  permission: typeof import('../../integrations/antigravity/agyPermission.js')
  session: AgySessionOpened | null
  turn: LinkTurn | null
}

const AGY_SIGN_IN_NOTICE = "agy is opening Google's sign-in in your browser; the prompt goes on once you finish there."

const links = new Map<string, Promise<AgyLink>>()

async function openLink(cwd: string, signal: AbortSignal, forget: () => void): Promise<AgyLink> {
  const [{ agyInstallCommand, findAgy }, { startAgy }, permission, { startAgyBridge }] = await Promise.all([
    import('../../integrations/antigravity/agyBinary.js'),
    import('../../integrations/antigravity/agyClient.js'),
    import('../../integrations/antigravity/agyPermission.js'),
    import('../../integrations/mcp/agyBridge.js'),
  ])
  signal.throwIfAborted()
  const found = await findAgy(undefined, signal)
  signal.throwIfAborted()
  if (found === null) throw new Error(`Google's agy is not installed. Install it with: ${agyInstallCommand()}`)
  const bridge = await startAgyBridge()
  let link: AgyLink | undefined
  let unregister = (): void => {}
  const abortBridge = (): void => { void bridge.close().catch(passedOver) }
  signal.addEventListener('abort', abortBridge, { once: true })
  try {
    signal.throwIfAborted()
    const client = await startAgy({
      path: found.path,
      signal,
      cwd,
      mcpServers: [bridge.entry],
      onUpdate: (sessionId, update) => {
        if (link !== undefined && link.session?.sessionId === sessionId) link.turn?.update(update)
      },
      onPermission: (req, signal) => link?.turn?.ask(req, signal) ?? Promise.resolve(permission.AGY_ASK_CANCELLED),
      onExit: () => {
        unregister()
        forget()
        abortBridge()
      },
    })
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => {
      forget()
      unregister()
      closing ??= Promise.all([bridge.close(), client.close()]).then(() => {})
      return closing
    }
    link = { client, bridge, close, permission, session: null, turn: null }
    unregister = registerCleanup(close)
    if (signal.aborted) {
      await close()
      signal.throwIfAborted()
    }
    return link
  } catch (error) {
    await bridge.close()
    throw error
  } finally {
    signal.removeEventListener('abort', abortBridge)
  }
}

function savedAgySessionOf(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.type === 'assistant' && message.isApiErrorMessage !== true && isAgyModel(message.message.model) && typeof message.requestId === 'string') return message.requestId
  }
  return undefined
}

async function reopened(client: AgyClient, saved: string | undefined): Promise<AgySessionOpened | null> {
  if (saved === undefined || (!client.canResume && !client.canLoad)) return null
  try {
    return await (client.canResume ? client.resumeSession(saved) : client.loadSession(saved))
  } catch (error) {
    if (error instanceof AgyFailureError) throw error
    return null
  }
}

async function openSession(client: AgyClient, saved: string | undefined, signal: AbortSignal): Promise<AgySessionOpened> {
  signal.throwIfAborted()
  const resumed = await reopened(client, saved)
  signal.throwIfAborted()
  const opened = resumed ?? await client.newSession()
  signal.throwIfAborted()
  writeAgyOffer({ version: client.agent.version, models: opened.config.models })
  return opened
}

function linkFor(cwd: string, signal: AbortSignal): Promise<AgyLink> {
  const key = getSessionId()
  const held = links.get(key)
  if (held !== undefined) return held
  const forget = (): void => { if (links.get(key) === opening) links.delete(key) }
  const opening = openLink(cwd, signal, forget)
  links.set(key, opening)
  opening.catch(forget)
  return opening
}

function isTurnCut(message: UserMessage): boolean {
  const content = message.message.content
  const text = typeof content === 'string' ? content : content.length === 1 && content[0]!.type === 'text' ? content[0]!.text : null
  return text !== null && turnCutOfText(text) !== null
}

export function agyPromptOf(messages: readonly Message[]): AcpContentBlock[] {
  let start = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.type === 'assistant') {
      start = index + 1
      break
    }
  }
  const blocks: AcpContentBlock[] = []
  for (const message of messages.slice(start)) {
    if (message.type !== 'user' || !isOperatorTurn(message) || isTurnCut(message)) continue
    const content = message.message.content
    if (typeof content === 'string') {
      blocks.push({ type: 'text', text: content })
      continue
    }
    for (const block of content) {
      if (block.type === 'text') blocks.push({ type: 'text', text: block.text })
      else if (block.type === 'image' && block.source.type === 'base64') blocks.push({ type: 'image', data: block.source.data, mimeType: block.source.media_type })
    }
  }
  return blocks
}

function stepNameOf(kind: string | null | undefined): string {
  return `agy_${typeof kind === 'string' && /^[a-z_]+$/.test(kind) ? kind : 'other'}`
}

function stepTextOf(content: readonly ToolCallContent[]): string {
  const parts: string[] = []
  for (const item of content) {
    if (item.type === 'diff') parts.push(createTwoFilesPatch(item.path, item.path, item.oldText ?? '', item.newText))
    else if (item.type === 'content' && item.content.type === 'text') parts.push(item.content.text)
  }
  return parts.join('\n')
}

const agyStepTool: Tool = {
  ...MCPTool,
  name: AGY_MODEL,
  userFacingName: () => "Google's agy",
  description: async input => String((input as { title?: unknown }).title ?? ''),
}

type Item =
  | { kind: 'update'; update: SessionUpdate }
  | { kind: 'ask'; req: RequestPermissionRequest; signal: AbortSignal; answer: (response: RequestPermissionResponse) => void }
  | { kind: 'done'; stopReason: StopReason | null; failure: AgyFailure | null }
  | { kind: 'error'; error: unknown }

type EventMint = ReturnType<typeof createEventMint>
type Segment = { id: string; blocks: ContentBlock[] }

const NO_DELTA_USAGE = { output_tokens: 0, input_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null, iterations: null, output_tokens_details: null, server_tool_use: null }

function wordsOf(error: unknown): string {
  if (error instanceof AgyFailureError) return agyFailureLine(error.failure)
  return error instanceof Error ? error.message : String(error)
}

async function* agyTurnBody(params: TurnParams, emit: EventMint): AsyncGenerator<RunEvent, Terminal> {
  const { toolUseContext } = params
  const signal = toolUseContext.abortController.signal
  const model = toolUseContext.options.engineModel
  const callId = `agy-${randomUUID()}`
  const assistantOf = (blocks: ContentBlock[], id: string): AssistantMessage => {
    const message = createAssistantMessage({ content: blocks })
    message.message.id = id
    message.message.model = model
    message.message.stop_reason = blocks.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn'
    message.requestId = session.sessionId
    return message
  }
  const failed = function* (text: string): Generator<RunEvent, Terminal> {
    yield emit({ kind: 'assistant_settled', callId, message: createAssistantAPIErrorMessage({ content: text }), withheld: false })
    return { reason: 'model_error', error: new Error(text) }
  }

  const interrupted = function* (): Generator<RunEvent, Terminal> {
    yield emit({ kind: 'interruption', phase: 'stream', steer: false, message: createUserInterruptionMessage({ toolUse: false, reason: signal.reason }) })
    return { reason: 'aborted_streaming' }
  }
  let setupLink: AgyLink | undefined
  let session: AgySessionOpened
  const abortSetup = (): void => { void setupLink?.close().catch(passedOver) }
  signal.addEventListener('abort', abortSetup, { once: true })
  try {
    signal.throwIfAborted()
    setupLink = await linkFor(getCwd(), signal)
    signal.throwIfAborted()
    if (setupLink.session === null) {
      const saved = savedAgySessionOf(params.messages)
      try {
        setupLink.session = await openSession(setupLink.client, saved, signal)
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof AgyFailureError) || error.failure.kind !== 'not-signed-in') throw error
        yield emit({ kind: 'notice', message: createSystemMessage(AGY_SIGN_IN_NOTICE, 'warning') })
        signal.throwIfAborted()
        await setupLink.client.authenticate(signal)
        setupLink.session = await openSession(setupLink.client, saved, signal)
      }
    }
    session = setupLink.session
    signal.throwIfAborted()
    const wanted = agyModelValueOf(model)
    if (wanted !== undefined && wanted !== session.config.model) session.config = await setupLink.client.setConfig(session.sessionId, 'model', wanted)
    signal.throwIfAborted()
    const effort = toolUseContext.getAppState().effortValue
    if (typeof effort === 'string' && effort !== session.config.thoughtLevel && session.config.thoughtLevels.some(level => level.value === effort)) session.config = await setupLink.client.setConfig(session.sessionId, 'thought_level', effort)
    signal.throwIfAborted()
  } catch (error) {
    await setupLink?.close()
    if (signal.aborted) return yield* interrupted()
    return yield* failed(wordsOf(error))
  } finally {
    signal.removeEventListener('abort', abortSetup)
  }

  const link = setupLink
  const items = new Stream<Item>()
  link.turn = {
    update: update => items.enqueue({ kind: 'update', update }),
    ask: (req, askSignal) => new Promise(answer => items.enqueue({ kind: 'ask', req, signal: askSignal, answer })),
  }
  const release = link.bridge.lend({ toolUseContext, canUseTool: params.canUseTool })
  let grace: ReturnType<typeof startTimeout> | undefined
  let pending = true
  const settled = Promise.withResolvers<void>()
  const deliver = (item: Extract<Item, { kind: 'done' | 'error' }>): void => {
    items.enqueue(item)
    settled.resolve()
  }
  const finish = (item: Extract<Item, { kind: 'done' | 'error' }>): void => {
    if (!pending) return
    pending = false
    stopTimeout(grace)
    deliver(item)
  }
  const onAbort = (): void => {
    release()
    if (!pending || grace !== undefined) return
    grace = startTimeout(() => {
      if (!pending) return
      pending = false
      void link.close().then(
        () => deliver({ kind: 'done', stopReason: 'cancelled', failure: null }),
        (error: unknown) => deliver({ kind: 'error', error }),
      )
    }, AGY_CANCEL_GRACE_MS)
    grace.unref?.()
    void link.client.cancel(session.sessionId).catch(passedOver)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  link.client.prompt(session.sessionId, agyPromptOf(params.messages)).then(
    result => finish({ kind: 'done', ...result }),
    (error: unknown) => finish({ kind: 'error', error }),
  )

  const live: { segment: Segment | null } = { segment: null }
  const steps = new Map<string, ToolCallContent[]>()
  const stream = (event: Record<string, unknown>): RunEvent => emit({ kind: 'stream_delta', callId, raw: { type: 'stream_event', event } as never })
  const chunk = function* (of: 'text' | 'thinking', text: string): Generator<RunEvent> {
    if (live.segment === null) {
      live.segment = { id: `agy-${randomUUID()}`, blocks: [] }
      yield stream({ type: 'message_start', message: assistantOf([], live.segment.id).message })
    }
    const current: Segment = live.segment
    const last = current.blocks.at(-1)
    if (last === undefined || last.type !== of) {
      if (last !== undefined) yield stream({ type: 'content_block_stop', index: current.blocks.length - 1 })
      const fresh: ContentBlock = of === 'text' ? { type: 'text', text: '', citations: null } : { type: 'thinking', thinking: '', signature: '' }
      current.blocks.push(fresh)
      yield stream({ type: 'content_block_start', index: current.blocks.length - 1, content_block: { ...fresh } })
    }
    const block = current.blocks.at(-1)!
    if (block.type === 'text') block.text += text
    else if (block.type === 'thinking') block.thinking += text
    yield stream({ type: 'content_block_delta', index: current.blocks.length - 1, delta: of === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text } })
  }
  const settle = function* (extra: ContentBlock[] = []): Generator<RunEvent> {
    const current = live.segment
    live.segment = null
    if (current !== null) {
      if (current.blocks.length > 0) yield stream({ type: 'content_block_stop', index: current.blocks.length - 1 })
      yield stream({ type: 'message_delta', delta: { stop_reason: extra.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: NO_DELTA_USAGE })
      yield stream({ type: 'message_stop' })
    }
    const blocks = [...(current?.blocks ?? []), ...extra]
    if (blocks.length > 0) yield emit({ kind: 'assistant_settled', callId, message: assistantOf(blocks, current?.id ?? `agy-${randomUUID()}`), withheld: false })
  }
  const settleStep = function* (toolCallId: string, isError: boolean): Generator<RunEvent> {
    const content = steps.get(toolCallId)
    if (content === undefined) return
    steps.delete(toolCallId)
    const message = createUserMessage({ content: [{ type: 'tool_result', tool_use_id: toolCallId, content: stepTextOf(content), ...(isError ? { is_error: true } : {}) }] })
    yield emit({ kind: 'tool_settled', toolUseId: toolCallId, outcome: isError ? 'error' : 'ok', synthetic: false, message })
  }
  const onUpdate = function* (update: SessionUpdate): Generator<RunEvent> {
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') yield* chunk('text', update.content.text)
    else if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') yield* chunk('thinking', update.content.text)
    else if (update.sessionUpdate === 'tool_call') {
      const name = stepNameOf(update.kind)
      steps.set(update.toolCallId, update.content ?? [])
      yield* settle([{ type: 'tool_use', id: update.toolCallId, name, input: { title: update.title, ...(isRecord(update.rawInput) ? update.rawInput : {}) } }])
      yield emit({ kind: 'tool_started', toolUseId: update.toolCallId, toolName: name })
      if (update.status === 'completed' || update.status === 'failed') yield* settleStep(update.toolCallId, update.status === 'failed')
    } else if (update.sessionUpdate === 'tool_call_update' && steps.has(update.toolCallId)) {
      if (update.content !== undefined && update.content !== null) steps.set(update.toolCallId, update.content)
      if (update.status === 'completed' || update.status === 'failed') yield* settleStep(update.toolCallId, update.status === 'failed')
    }
  }
  const onAsk = (item: Extract<Item, { kind: 'ask' }>): void => {
    const { AGY_ASK_CANCELLED, agyPermissionVerdict } = link.permission
    const verdict = agyPermissionVerdict(item.req, getCwd(), () => toolUseContext.getAppState().toolPermissionContext)
    if ('answer' in verdict) {
      item.answer(verdict.answer)
      return
    }
    const { ask } = verdict
    const allow = ask.options.find(option => option.kind === 'allow_once') ?? ask.options.find(option => option.kind === 'allow_always')
    const reject = ask.options.find(option => option.kind === 'reject_once') ?? ask.options.find(option => option.kind === 'reject_always')
    const input = { title: ask.title, ...(ask.targets.length > 0 ? { targets: ask.targets } : {}), ...(ask.detail !== undefined ? { detail: ask.detail } : {}) }
    const asking = assistantOf([{ type: 'tool_use', id: ask.toolCallId, name: AGY_MODEL, input }], `agy-${randomUUID()}`)
    params.canUseTool(agyStepTool, input, toolUseContext, asking, ask.toolCallId, { behavior: 'ask', message: ask.title }).then(
      decision => {
        if (item.signal.aborted) return
        const chosen = decision.behavior === 'allow' ? allow : reject
        item.answer(chosen === undefined ? AGY_ASK_CANCELLED : ask.choose(chosen.optionId))
      },
      () => item.answer(AGY_ASK_CANCELLED),
    )
  }

  try {
    for await (const item of items) {
      if (item.kind === 'update') yield* onUpdate(item.update)
      else if (item.kind === 'ask') onAsk(item)
      else if (item.kind === 'error') {
        yield* settle()
        return yield* failed(wordsOf(item.error))
      } else {
        for (const toolCallId of [...steps.keys()]) yield* settleStep(toolCallId, true)
        if (item.failure !== null) {
          const open = live.segment
          live.segment = null
          if (open !== null) yield emit({ kind: 'assistant_retracted', message: assistantOf(open.blocks, open.id) })
          return yield* failed(agyFailureLine(item.failure))
        }
        yield* settle()
        if (item.stopReason !== 'cancelled' && !signal.aborted) return { reason: 'completed' }
        return yield* interrupted()
      }
    }
    throw new Error('agy ended the turn without answering the prompt')
  } finally {
    signal.removeEventListener('abort', onAbort)
    const unfinished = pending
    if (unfinished) onAbort()
    release()
    link.turn = null
    await settled.promise
    if (unfinished) await link.close()
    items.done()
  }
}

export async function* agyTurnEvents(params: TurnParams): AsyncGenerator<RunEvent, Terminal> {
  const emit = createEventMint()
  yield emit({ kind: 'run_started', querySource: params.querySource, agentId: params.toolUseContext.agentId })
  yield emit({ kind: 'turn_started', turnId: randomUUID(), n: 1 })
  const terminal = yield* agyTurnBody(params, emit)
  yield emit({ kind: 'run_terminal', terminal })
  return terminal
}

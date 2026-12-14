import { createHash } from 'node:crypto'
import { getIsNonInteractiveSession, getSessionKind } from '../../boot/process-state/processState.js'
import { REPEATED_RESULT_MIN_CHARS, REPEATED_RESULT_TAG } from '../../tools/kit/toolLimits.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { sortKeysDeep } from '../../platform/primitives/hash.js'
import { FILE_UNCHANGED_STUB } from '../../tools/kit/names/read.js'
import type { Message } from '../message-shapes/message.js'
import type { TextBlockParam, ToolResultBlockParam } from '../message-shapes/wire.js'
import { createAttachmentMessage } from '../attachments/turnAttachments.js'
import { createSystemMessage } from '../message-shapes/systemMessages.js'
import { unwrapToolUseError } from '../message-shapes/rejectionText.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import { PERSISTED_OUTPUT_TAG, persistToolResult } from './toolResultStorage.js'
import { PRUNE_CLEARED_PLACEHOLDER, PRUNE_DIGEST_PREFIX } from '../compaction/pruneDigest.js'
import { MAIN_LANE, parseOwnerKey, type OwnerKey } from '../run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../run-owner/ownerLifecycle.js'
import { OwnerScopedStore } from '../run-owner/ownerScopedStore.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const IDENTICAL_CALL_REMINDER_STEPS: readonly number[] = [3, 5, 8]
const CYCLE_WINDOW = 25
const CYCLE_MAX_LENGTH = 5
const CYCLE_REPEATS = 5
const ARGUMENT_PREVIEW_CHARS = 160
export const LOOP_GUARD_STOP_SETTING = 'turns.loopGuard'
const FAILED_CALL_LIMIT = 3

const BOOKKEEPING_PREFIXES = ['Task', 'Todo']
const BOOKKEEPING_NAMES = new Set(['Checkpoint', 'Rewind', 'Sleep', 'Monitor'])
const KEY_SEPARATOR = '\u0000'
const CYCLE_SEPARATOR = '\u0001'
const DETECTION_MEMORY = 16
const RESULT_MEMORY = 128

interface LoopGuardObservation {
  toolName: string
  toolUseID: string
  roundHandle: string
  roundID: string
  roundOrdinal: number
  arguments: unknown
  result: ToolResultBlockParam | undefined
  messages: readonly unknown[] | undefined
}

interface CycleDetection {
  length: number
  tools: string[]
  detection: number
}

interface LoopGuardVerdict {
  run: number
  step: number | null
  cycle: CycleDetection | null
  endTurn: boolean
  messages: Message[]
}

interface RoundEntry {
  ordinal: number
  handle: string
  toolName: string
  toolUseID: string
  key: string
  digest: string
  unchangedRead: boolean
  preview: string
  failureKey: string | null
  errorText: string | null
  bookkeeping: boolean
}

interface ResultEntry {
  toolUseID: string
  roundID: string
  digest: string
}

interface LoopGuardState {
  boundary: string | null
  lastKey: string | null
  lastResult: string | null
  run: number
  failureKey: string | null
  failureRun: number
  ring: string[]
  roundID: string | null
  roundEntries: RoundEntry[]
  roundCalls: Map<string, { ordinal: number; parent: string | null; started: number }>
  roundSequence: number
  detections: Map<string, { count: number; tools: string[] }>
  results: Map<string, ResultEntry>
}

function freshState(): LoopGuardState {
  return {
    boundary: null,
    lastKey: null,
    lastResult: null,
    run: 0,
    failureKey: null,
    failureRun: 0,
    ring: [],
    roundID: null,
    roundEntries: [],
    roundCalls: new Map(),
    roundSequence: 0,
    detections: new Map(),
    results: new Map(),
  }
}

const store = new OwnerScopedStore<LoopGuardState>({
  name: 'loop-guard',
  create: () => freshState(),
  cap: 64,
})
registerOwnerScopedStore(store)

export function isLoopGuardStopEnabled(): boolean {
  try {
    return getInitialSettings().turns?.loopGuard === true
  } catch (err) {
    logForDebugging(`[loop-guard] ${LOOP_GUARD_STOP_SETTING} could not be read from the settings, so it is read as off: ${err instanceof SyntaxError ? 'a settings file is not valid JSON' : errorMessage(err)}`, { level: 'warn' })
    return false
  }
}

function isBookkeepingTool(name: string): boolean {
  if (BOOKKEEPING_NAMES.has(name)) return true
  return BOOKKEEPING_PREFIXES.some(prefix => name.startsWith(prefix))
}

function canonicalArguments(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value)) ?? 'undefined'
}

function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export function toolCallKey(toolName: string, args: unknown): string {
  return `${toolName}${KEY_SEPARATOR}${shortHash(canonicalArguments(args))}`
}

function toolOfKey(key: string): string {
  return key.slice(0, key.indexOf(KEY_SEPARATOR))
}

export function toolResultBlockOf(message: Message | undefined, toolUseID: string): ToolResultBlockParam | undefined {
  if (message === undefined || message.type !== 'user') return undefined
  const content = message.message.content
  if (!Array.isArray(content)) return undefined
  for (const block of content) {
    if (block.type === 'tool_result' && block.tool_use_id === toolUseID) return block
  }
  return undefined
}

function resultDigest(block: ToolResultBlockParam | undefined, toolUseID: string): string {
  const material = canonicalArguments({
    content: block?.content ?? null,
    error: block?.is_error === true,
  })
  return shortHash(toolUseID.length > 0 ? material.split(toolUseID).join('') : material)
}

function failureText(block: ToolResultBlockParam | undefined): string | null {
  if (block?.is_error !== true) return null
  const content = typeof block.content === 'string'
    ? block.content
    : Array.isArray(block.content) ? block.content.filter(part => part.type === 'text').map(part => part.text).join('\n') : ''
  return unwrapToolUseError(content) || 'tool returned an error'
}

function isUnchangedReadAnswer(block: ToolResultBlockParam | undefined): boolean {
  return block?.is_error !== true && typeof block?.content === 'string' && block.content.startsWith(FILE_UNCHANGED_STUB)
}

const ADDRESS_KEYS = new Set(['file_path', 'path', 'notebook_path', 'cwd', 'directory', 'name', 'tool', 'skill', 'task_id', 'shell_id'])

function valueShape(value: unknown): string {
  if (typeof value === 'string') return `<${value.length} chars>`
  if (Array.isArray(value)) return `<${value.length} items>`
  if (value === null || value === undefined) return String(value)
  if (typeof value === 'object') return `<object ${Object.keys(value as Record<string, unknown>).length} keys>`
  return String(value)
}

function argumentPreview(args: unknown): string {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return valueShape(args)
  const record = args as Record<string, unknown>
  const parts = Object.keys(record).sort().map(key => {
    const value = record[key]
    const shown = ADDRESS_KEYS.has(key) && typeof value === 'string' && value.length <= 200 ? JSON.stringify(value) : valueShape(value)
    return `${JSON.stringify(key)}: ${shown}`
  })
  const whole = `{${parts.join(', ')}}`
  if (whole.length <= ARGUMENT_PREVIEW_CHARS) return whole
  return `${whole.slice(0, ARGUMENT_PREVIEW_CHARS)}...`
}

type FrameShape = {
  type?: unknown
  uuid?: unknown
  isMeta?: unknown
  toolUseResult?: unknown
  sourceToolAssistantUUID?: unknown
  message?: { content?: unknown }
  attachment?: { type?: unknown; isMeta?: unknown; origin?: unknown; commandMode?: unknown }
}

function carriesToolResult(frame: FrameShape): boolean {
  if (frame.sourceToolAssistantUUID !== undefined || frame.toolUseResult !== undefined) return true
  const content = frame.message?.content
  return Array.isArray(content) && content.some(block => (block as { type?: unknown })?.type === 'tool_result')
}

function isHumanTurnFrame(frame: FrameShape): boolean {
  if (frame.type === 'user') return frame.isMeta !== true && !carriesToolResult(frame)
  if (frame.type !== 'attachment') return false
  const attachment = frame.attachment
  return (
    attachment?.type === 'queued_command' &&
    attachment.isMeta !== true &&
    attachment.origin === undefined &&
    attachment.commandMode !== 'task-notification'
  )
}

const TURN_END_ATTACHMENTS = new Set<unknown>(['loop_stopped', 'max_turns_reached'])

function callsTool(frame: FrameShape): boolean {
  const content = frame.message?.content
  return Array.isArray(content) && content.some(block => (block as { type?: unknown })?.type === 'tool_use')
}

function opensTurnAfterSettledReply(messages: readonly unknown[], at: number): boolean {
  if ((messages[at] as FrameShape | undefined)?.attachment?.type !== 'queued_command') return false
  for (let index = at - 1; index >= 0; index--) {
    const frame = messages[index] as FrameShape | undefined
    if (frame === undefined || frame === null) continue
    if (frame.type === 'assistant') return !callsTool(frame)
    if (frame.type === 'user') return false
    if (frame.type === 'attachment' && TURN_END_ATTACHMENTS.has(frame.attachment?.type)) return true
  }
  return false
}

function turnBoundaryOf(messages: readonly unknown[] | undefined): string | null {
  if (messages === undefined) return null
  for (let index = messages.length - 1; index >= 0; index--) {
    const frame = messages[index] as FrameShape | undefined
    if (frame === undefined || frame === null) continue
    if (!isHumanTurnFrame(frame) && !opensTurnAfterSettledReply(messages, index)) continue
    return typeof frame.uuid === 'string' ? frame.uuid : String(index)
  }
  return null
}

function detectCycle(ring: readonly string[]): { length: number; keys: string[] } | null {
  for (let length = 1; length <= CYCLE_MAX_LENGTH; length++) {
    const span = length * CYCLE_REPEATS
    if (ring.length < span) break
    const tail = ring.slice(ring.length - span)
    let repeats = true
    for (let i = length; i < span; i++) {
      if (tail[i] !== tail[i % length]) {
        repeats = false
        break
      }
    }
    if (repeats) return { length, keys: tail.slice(0, length) }
  }
  return null
}

function reminderText(toolName: string, run: number, preview: string): string {
  if (run <= 3) {
    return 'Loop check: this is the third identical tool call, and its result has not changed. Read the result you already have before calling again, then change the approach or finish if the work is done.'
  }
  if (run <= 5) {
    return `Loop notice: ${toolName} has been called ${run} times with identical arguments (${preview}) and the result has not changed. Inspect the result you already have, then take a different action or finish.`
  }
  return `Loop notice: ${toolName} has been called ${run} times with identical arguments (${preview}) and the result has not changed. Repeating it has not produced anything new. Stop, state what you found so far, and either change the approach or end the turn.`
}

function cycleShape(cycle: CycleDetection): string {
  return cycle.length === 1 ? `the same ${cycle.tools[0]} call` : `the same cycle of tool calls (${cycle.tools.join(' -> ')})`
}

function cycleNudgeText(cycle: CycleDetection, run: number, stopEnabled: boolean): string {
  if (cycle.length === 1) {
    return `Loop notice: ${cycle.tools[0]} has returned the same result ${run} times for the same call. This pattern is not making progress: inspect the result you already have, change the approach, or end the turn and report what you found.`
  }
  const span = cycle.length * CYCLE_REPEATS
  const escalation = stopEnabled ? ' If the same cycle repeats five more times, the turn will be ended.' : ''
  if (cycle.detection === 1) {
    return `Loop notice: your last ${span} tool calls repeat the same cycle five times (${cycle.tools.join(' -> ')}) with identical arguments and identical results each time. This pattern is not making progress: inspect the results, change the approach, or end the turn and report what you found.${escalation}`
  }
  return `Loop notice: ${cycleShape(cycle)} has repeated five more times since the last loop notice, with identical arguments and identical results each time (${cycle.detection} detections this turn). It is not making progress: stop repeating it, change the approach, or end the turn and report what you found.`
}

function cycleStopText(cycle: CycleDetection): string {
  return `The loop guard ended the turn: ${cycleShape(cycle)} repeated five more times after the loop notice, with identical arguments and identical results each time. When the turn resumes, report what was found and what a different approach would be.`
}

function rowText(cycle: CycleDetection, endTurn: boolean, stopEnabled: boolean): string {
  if (endTurn) {
    return `Loop guard ended the turn: the cycle ${cycle.tools.join(' -> ')} repeated five more times after the loop notice, with identical arguments and results (${LOOP_GUARD_STOP_SETTING})`
  }
  if (cycle.length === 1) {
    return `Loop check: ${cycle.tools[0]} returned the same result five more times for the same call; a successful repeated call never ends a turn`
  }
  const shape = `the cycle ${cycle.tools.join(' -> ')}`
  if (cycle.detection === 1) {
    return `Loop check: ${shape} repeated five times with identical arguments and results${stopEnabled ? '; the turn ends if it repeats five more times' : ''}`
  }
  return `Loop check: ${shape} repeated five more times with identical arguments and results (detection ${cycle.detection}); the turn continues (${LOOP_GUARD_STOP_SETTING} is off)`
}

function quiet(run: number): LoopGuardVerdict {
  return { run, step: null, cycle: null, endTurn: false, messages: [] }
}

function canonicalCycleID(keys: readonly string[]): string {
  let best: string | null = null
  for (let start = 0; start < keys.length; start++) {
    const rotation = [...keys.slice(start), ...keys.slice(0, start)].join(CYCLE_SEPARATOR)
    if (best === null || rotation < best) best = rotation
  }
  return best ?? ''
}

function rememberDetection(state: LoopGuardState, keys: readonly string[]): CycleDetection {
  const cycleID = canonicalCycleID(keys)
  const known = state.detections.get(cycleID)
  const tools = known?.tools ?? keys.map(toolOfKey)
  const count = (known?.count ?? 0) + 1
  state.detections.delete(cycleID)
  state.detections.set(cycleID, { count, tools })
  if (state.detections.size > DETECTION_MEMORY) {
    const oldest = state.detections.keys().next().value
    if (oldest !== undefined) state.detections.delete(oldest)
  }
  return { length: keys.length, tools, detection: count }
}

function walkEntry(state: LoopGuardState, entry: RoundEntry, seen: Set<string>): { ringEntry: string; step: number | null } | null {
  if (entry.bookkeeping) return null
  const sameCall = state.lastKey === entry.key
  const digest = sameCall && state.lastResult !== null && entry.unchangedRead ? state.lastResult : entry.digest
  const ringEntry = `${entry.key}${KEY_SEPARATOR}${digest}`
  if (seen.has(ringEntry)) return null
  seen.add(ringEntry)
  const learnedNothing = sameCall && state.lastResult === digest
  if (sameCall && !learnedNothing) state.ring.length = 0
  state.run = learnedNothing ? state.run + 1 : 1
  state.lastKey = entry.key
  state.lastResult = digest
  state.ring.push(ringEntry)
  if (state.ring.length > CYCLE_WINDOW) state.ring.splice(0, state.ring.length - CYCLE_WINDOW)
  return { ringEntry, step: IDENTICAL_CALL_REMINDER_STEPS.includes(state.run) ? state.run : null }
}

function issueOrder(state: LoopGuardState): Map<string, number> {
  const children = new Map<string | null, string[]>()
  for (const [id, call] of state.roundCalls) {
    const parent = call.parent !== null && state.roundCalls.has(call.parent) ? call.parent : null
    const list = children.get(parent) ?? []
    list.push(id)
    children.set(parent, list)
  }
  const byStart = (a: string, b: string): number => {
    const ca = state.roundCalls.get(a)!
    const cb = state.roundCalls.get(b)!
    return ca.ordinal - cb.ordinal || ca.started - cb.started
  }
  const order = new Map<string, number>()
  const visit = (id: string): void => {
    for (const child of (children.get(id) ?? []).sort(byStart)) visit(child)
    order.set(id, order.size)
  }
  for (const root of (children.get(null) ?? []).sort(byStart)) visit(root)
  return order
}

function takeRound(state: LoopGuardState): RoundEntry[] {
  const order = issueOrder(state)
  const rank = (entry: RoundEntry): number => order.get(entry.handle) ?? Number.MAX_SAFE_INTEGER
  const entries = state.roundEntries.sort((a, b) => rank(a) - rank(b) || a.ordinal - b.ordinal)
  state.roundEntries = []
  state.roundCalls = new Map()
  state.roundSequence = 0
  state.roundID = null
  return entries
}

function switchRound(state: LoopGuardState, roundID: string): void {
  if (state.roundID === roundID) return
  if (state.roundEntries.length > 0) {
    const seen = new Set<string>()
    for (const entry of takeRound(state)) walkEntry(state, entry, seen)
  }
  state.roundID = roundID
  state.roundEntries = []
  state.roundCalls = new Map()
  state.roundSequence = 0
}

function settleBoundary(state: LoopGuardState, messages: readonly unknown[] | undefined): void {
  const boundary = turnBoundaryOf(messages)
  if (state.boundary !== boundary) {
    Object.assign(state, freshState())
    state.boundary = boundary
  }
}

function settleEndedTurn(state: LoopGuardState): void {
  Object.assign(state, freshState(), { boundary: state.boundary })
}

export function openRoundCall(owner: OwnerKey, roundID: string, toolUseID: string, ordinal: number, parentHandle: string | null, messages: readonly unknown[] | undefined): string {
  try {
    const state = store.get(owner)
    settleBoundary(state, messages)
    switchRound(state, roundID)
    const parent = parentHandle !== null && state.roundCalls.has(parentHandle) ? parentHandle : null
    const started = state.roundSequence++
    const handle = state.roundCalls.has(toolUseID) ? `${toolUseID}${KEY_SEPARATOR}${started}` : toolUseID
    state.roundCalls.set(handle, { ordinal, parent, started })
    return handle
  } catch {
    return toolUseID
  }
}

export function ambientRound(owner: OwnerKey, parentToolUseID: string | undefined): { id: string; ordinal: number } | null {
  try {
    if (parentToolUseID === undefined) return null
    const state = store.peek(owner)
    if (state === undefined || state.roundID === null) return null
    const parent = state.roundCalls.get(parentToolUseID)
    if (parent === undefined) return null
    return { id: state.roundID, ordinal: parent.ordinal }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function recordToolCall(owner: OwnerKey, observation: LoopGuardObservation): void {
  try {
    const state = store.get(owner)
    settleBoundary(state, observation.messages)
    switchRound(state, observation.roundID)
    const errorText = failureText(observation.result)
    state.roundEntries.push({
      ordinal: observation.roundOrdinal,
      toolName: observation.toolName,
      handle: observation.roundHandle,
      toolUseID: observation.toolUseID,
      key: toolCallKey(observation.toolName, observation.arguments),
      digest: resultDigest(observation.result, observation.toolUseID),
      unchangedRead: isUnchangedReadAnswer(observation.result),
      preview: argumentPreview(observation.arguments),
      failureKey: errorText === null ? null : `${observation.toolName}${KEY_SEPARATOR}${canonicalArguments(observation.arguments)}`,
      errorText,
      bookkeeping: isBookkeepingTool(observation.toolName),
    })
  } catch (error) {
    passedOver(error)
    return
  }
}

function resultText(content: ToolResultBlockParam['content']): { text: string; content: string | TextBlockParam[] } | null {
  if (typeof content === 'string') return { text: content, content }
  if (!Array.isArray(content)) return null
  const parts: string[] = []
  const blocks: TextBlockParam[] = []
  for (const part of content) {
    if (part.type !== 'text' || typeof part.text !== 'string') return null
    parts.push(part.text)
    blocks.push(part)
  }
  return { text: parts.join('\n'), content: blocks }
}

function isReferenceResult(text: string): boolean {
  return (
    text.startsWith(REPEATED_RESULT_TAG) ||
    text.startsWith(PERSISTED_OUTPUT_TAG) ||
    text.startsWith(FILE_UNCHANGED_STUB) ||
    text.startsWith(PRUNE_CLEARED_PLACEHOLDER) ||
    text.startsWith(PRUNE_DIGEST_PREFIX)
  )
}

function wholeResultDigest(block: ToolResultBlockParam): string {
  return createHash('sha256').update(canonicalArguments(block.content)).digest('hex')
}

function earlierResultStillWhole(messages: readonly unknown[] | undefined, toolUseID: string, digest: string): boolean {
  if (messages === undefined) return false
  for (let index = messages.length - 1; index >= 0; index--) {
    const block = toolResultBlockOf(messages[index] as Message | undefined, toolUseID)
    if (block !== undefined) return block.is_error !== true && wholeResultDigest(block) === digest
  }
  return false
}

interface RepeatedResultObservation {
  toolName: string
  toolUseID: string
  roundID: string
  arguments: unknown
  result: ToolResultBlockParam
  messages: readonly unknown[] | undefined
}

export async function repeatedResultPointer(owner: OwnerKey, observation: RepeatedResultObservation): Promise<{ words: string; earlier: string } | null> {
  try {
    const { result, toolUseID, roundID } = observation
    if (result.is_error === true || isBookkeepingTool(observation.toolName)) return null
    const extracted = resultText(result.content)
    if (extracted === null || extracted.text.length < REPEATED_RESULT_MIN_CHARS || isReferenceResult(extracted.text)) return null
    const state = store.get(owner)
    settleBoundary(state, observation.messages)
    const key = toolCallKey(observation.toolName, observation.arguments)
    const digest = wholeResultDigest(result)
    const known = state.results.get(key)
    const repeated =
      known !== undefined &&
      known.toolUseID !== toolUseID &&
      known.digest === digest &&
      (known.roundID === roundID || earlierResultStillWhole(observation.messages, known.toolUseID, digest))
    if (!repeated) {
      state.results.delete(key)
      state.results.set(key, { toolUseID, roundID, digest })
      if (state.results.size > RESULT_MEMORY) {
        const oldest = state.results.keys().next().value
        if (oldest !== undefined) state.results.delete(oldest)
      }
      return null
    }
    const kept = await persistToolResult(extracted.content, toolUseID)
    const where = 'error' in kept ? '' : ` The full text is also kept at ${kept.filepath}.`
    return {
      earlier: known.toolUseID,
      words: `${REPEATED_RESULT_TAG} this ${observation.toolName} call (${argumentPreview(observation.arguments)}) returned exactly the same ${extracted.text.length} characters as call ${known.toolUseID} earlier in this turn, so the text is not repeated here. Reread that result — it is unchanged.${where}`,
    }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function withResultContent<T extends { message: Message }>(update: T, toolUseID: string, content: string): T {
  const message = update.message
  if (message.type !== 'user' || !Array.isArray(message.message.content)) return update
  const blocks = message.message.content.map(block =>
    block.type === 'tool_result' && block.tool_use_id === toolUseID ? { ...block, content } : block,
  )
  return { ...update, message: { ...message, message: { ...message.message, content: blocks } } }
}

export function closeRound(owner: OwnerKey, roundID: string, complete = true): LoopGuardVerdict {
  try {
    const state = store.peek(owner)
    if (state === undefined || state.roundID !== roundID) return quiet(state?.run ?? 0)
    const entries = takeRound(state)
    if (!complete || entries.length === 0) return quiet(state.run)
    const seen = new Set<string>()
    const reminders: string[] = []
    const rows: string[] = []
    let step: number | null = null
    let last: RoundEntry = entries[0]!
    let failingCall: RoundEntry | null = null
    let failureReminder = false
    const stopFailedCalls = (getIsNonInteractiveSession() && getSessionKind() !== 'oculus') || parseOwnerKey(owner).lane !== MAIN_LANE
    for (const entry of entries) {
      state.failureRun = entry.failureKey === null ? 0 : state.failureKey === entry.failureKey ? state.failureRun + 1 : 1
      state.failureKey = entry.failureKey
      if (state.failureRun === 2) {
        const message = `Loop check: ${entry.toolName} failed again with the same arguments (${entry.preview}); change something before sending it again.\n${entry.errorText}`
        reminders.push(message)
        rows.push(message)
        failureReminder = true
      }
      if (stopFailedCalls && state.failureRun >= FAILED_CALL_LIMIT && failingCall === null) failingCall = entry
      const walked = walkEntry(state, entry, seen)
      if (walked === null) continue
      last = entry
      if (walked.step !== null) {
        step = walked.step
        reminders.push(reminderText(entry.toolName, state.run, entry.preview))
        rows.push(`Loop check: ${entry.toolName} called ${state.run} times with identical arguments and the same result`)
      }
    }
    if (failingCall !== null) {
      const message = `Stopped after ${FAILED_CALL_LIMIT} failed ${failingCall.toolName} calls with the same arguments (${failingCall.preview}):\n${failingCall.errorText}`
      const cycle = { length: 1, tools: [failingCall.toolName], detection: 1 }
      logForDebugging(`[loop-guard] ${message}`, { level: 'warn' })
      settleEndedTurn(state)
      return {
        run: FAILED_CALL_LIMIT, step, cycle, endTurn: true,
        messages: [
          createAttachmentMessage({ type: 'loop_stopped', toolUseID: failingCall.toolUseID, cycle: cycle.tools, message }),
          createSystemMessage(message, 'warning', failingCall.toolUseID),
        ],
      }
    }
    const found = detectCycle(state.ring)
    let cycle: CycleDetection | null = null
    if (found !== null) {
      state.ring.length = 0
      cycle = rememberDetection(state, found.keys)
    }
    if (step === null && cycle === null && !failureReminder) return quiet(state.run)
    const stopEnabled = isLoopGuardStopEnabled()
    const endTurn = cycle !== null && cycle.length > 1 && cycle.detection >= 2 && stopEnabled
    const messages: Message[] = []
    if (endTurn && cycle !== null) {
      messages.push(
        createAttachmentMessage({
          type: 'loop_stopped',
          toolUseID: last.toolUseID,
          cycle: cycle.tools,
          message: cycleStopText(cycle),
        }),
      )
      messages.push(createSystemMessage(rowText(cycle, true, stopEnabled), 'warning', last.toolUseID))
      const run = state.run
      settleEndedTurn(state)
      return { run, step, cycle, endTurn, messages }
    }
    const parts = [...reminders]
    if (cycle !== null && !(cycle.length === 1 && step !== null)) parts.push(cycleNudgeText(cycle, state.run, stopEnabled))
    messages.push(createAttachmentMessage({ type: 'critical_system_reminder', content: parts.join(' ') }))
    if (cycle !== null) {
      const cycleRow = rowText(cycle, false, stopEnabled)
      if (cycle.length === 1 && step !== null) rows.push(`the turn continues (${LOOP_GUARD_STOP_SETTING} is ${stopEnabled ? 'on, and a successful repeated call never ends a turn' : 'off'})`)
      else rows.push(cycleRow)
    }
    messages.push(createSystemMessage(rows.join('; '), failureReminder ? 'warning' : 'info', last.toolUseID))
    return { run: state.run, step, cycle, endTurn, messages }
  } catch {
    return quiet(0)
  }
}

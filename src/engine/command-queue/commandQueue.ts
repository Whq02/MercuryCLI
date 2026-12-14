import { getSessionId } from '../../boot/process-state/processState.js'
import type { AppState } from '../../screen/app-state/AppState.js'
import type {
  QueueOperation,
  QueueOperationMessage,
} from '../../screen/composer/input-core/messageQueueTypes.js'
import type {
  QueuedCommand,
  QueuePriority,
} from '../../screen/composer/input-core/textInput.js'
import { extractTextContent } from '../message-shapes/text.js'
import { recordQueueOperation } from '../../sessions/transcripts/sessionStorage.js'
import { createSignal } from '../../platform/async/signal.js'
import { consumeNotices, queuedNoticeKeys, recordQueuedNotice, retireNotices } from '../../sessions/notices/unreadLedger.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { MAIN_LANE, parseOwnerKey, type OwnerKey } from '../run-owner/ownerKey.js'
import { parseSlashCommand } from '../../commands/catalogue/slashCommandParsing.js'

export type SetAppState = (updater: (prevState: AppState) => AppState) => void


const triedFold = Symbol('triedCompact')
const queue: (QueuedCommand & { [triedFold]?: true })[] = []
let snapshot: readonly QueuedCommand[] = Object.freeze([])
const queueChanged = createSignal()
let queueIdSeq = 0

function mintQueueId(): string {
  queueIdSeq += 1
  return `q${queueIdSeq}`
}

function commit(): void {
  snapshot = Object.freeze([...queue])
  queueChanged.emit()
}

type QueueConsumptionEvent = {
  kind: 'dequeued' | 'removed' | 'cleared' | 'popped'
  commands: readonly QueuedCommand[]
}

type QueueConsumptionListener = (event: QueueConsumptionEvent) => void
const consumptionListeners = new Set<QueueConsumptionListener>()

export function subscribeQueueConsumption(cb: QueueConsumptionListener): () => void {
  consumptionListeners.add(cb)
  return () => consumptionListeners.delete(cb)
}

function emitConsumption(kind: QueueConsumptionEvent['kind'], commands: readonly QueuedCommand[]): void {
  if (commands.length === 0 || consumptionListeners.size === 0) return
  const event: QueueConsumptionEvent = { kind, commands }
  for (const l of consumptionListeners) {
    try {
      l(event)
    } catch (error) {
      passedOver(error)
    }
  }
}

type ShownBlock = NonNullable<QueueOperationMessage['blocks']>[number]

function shapeOf(blocks: Exclude<QueuedCommand['value'], string>): ShownBlock[] {
  return blocks.flatMap((block): ShownBlock[] => {
    if (block.type === 'text') return [{ type: 'text', text: block.text }]
    const type = block.type === 'image' ? (block.source as { media_type?: unknown }).media_type : undefined
    return typeof type === 'string' ? [{ type: 'image', media_type: type }] : []
  })
}

function logOperation(operation: QueueOperation, value?: QueuedCommand['value'], identity?: Pick<QueuedCommand, 'uuid' | 'mode' | 'isMeta' | 'sentAt' | 'origin' | 'agentCompletion'>, reason?: QueueOperationMessage['reason']): void {
  const entry: QueueOperationMessage = {
    type: 'queue-operation',
    operation,
    timestamp: new Date().toISOString(),
    sessionId: getSessionId(),
    ...(typeof value === 'string' ? { content: value } : value !== undefined ? { blocks: shapeOf(value) } : {}),
    ...(identity?.uuid !== undefined ? { commandUuid: String(identity.uuid) } : {}),
    ...(identity?.mode !== undefined ? { mode: identity.mode } : {}),
    ...(identity?.isMeta === true ? { isMeta: true } : {}),
    ...(identity?.sentAt !== undefined ? { sentAt: identity.sentAt } : {}),
    ...(identity?.origin !== undefined ? { origin: identity.origin } : {}),
    ...(identity?.agentCompletion !== undefined ? { agentCompletion: identity.agentCompletion } : {}),
    ...(reason !== undefined ? { reason } : {}),
  }
  void recordQueueOperation(entry)
}

const PRIORITY_ORDER: Record<QueuePriority, number> = {
  now: 0,
  next: 1,
  later: 2,
}

function bestIndexByPriority(
  filter?: (cmd: QueuedCommand) => boolean,
): number {
  let bestIdx = -1
  let bestPriority = Infinity
  for (let i = 0; i < queue.length; i++) {
    const cmd = queue[i]!
    if (filter && !filter(cmd)) continue
    const priority = PRIORITY_ORDER[cmd.priority ?? 'next']
    if (priority < bestPriority) {
      bestPriority = priority
      bestIdx = i
      if (priority === 0) break
    }
  }
  return bestIdx
}


export const subscribeToCommandQueue = queueChanged.subscribe

export function getCommandQueueSnapshot(): readonly QueuedCommand[] {
  return snapshot
}


export function getCommandQueue(): QueuedCommand[] {
  return [...queue]
}

function getCommandsByMaxPriority(
  maxPriority: QueuePriority,
): QueuedCommand[] {
  const threshold = PRIORITY_ORDER[maxPriority]
  return queue.filter(cmd => PRIORITY_ORDER[cmd.priority ?? 'next'] <= threshold)
}
export function getDrainableCommands(sleepBoundary: boolean): QueuedCommand[] {
  const waits = (cmd: QueuedCommand): boolean => cmd.localCommand === true || (wordsWaitForTurnEnd && cmd.waitsForTurnEnd === true)
  if (!sleepBoundary) return getCommandsByMaxPriority('next').filter(cmd => !waits(cmd))
  const nextThreshold = PRIORITY_ORDER['next']
  return queue.filter(cmd => {
    if (waits(cmd)) return false
    if (PRIORITY_ORDER[cmd.priority ?? 'next'] <= nextThreshold) return true
    return cmd.mode === 'task-notification'
  })
}

let wordsWaitForTurnEnd = false

export function holdQueuedWordsForTurnEnd(on: boolean): void {
  wordsWaitForTurnEnd = on
}

export function queuedWordsWaitForTurnEnd(): boolean {
  return wordsWaitForTurnEnd
}

export function queuedOperatorLines(): QueuedCommand[] {
  return queue.filter(cmd => isOperatorLine(cmd) && cmd.agentId === undefined)
}

export function releaseQueuedWordsToTurn(): number {
  let released = 0
  for (let i = 0; i < queue.length; i++) {
    const cmd = queue[i]!
    if (cmd.waitsForTurnEnd !== true) continue
    const { waitsForTurnEnd: _held, ...rest } = cmd
    queue[i] = rest
    released += 1
  }
  if (released > 0) commit()
  return released
}

let drainingNow: ReadonlySet<QueuedCommand> = new Set()

export function markDraining(commands: readonly QueuedCommand[]): void {
  drainingNow = new Set(commands)
}

let owningSessionId: string | null = null
const parkedQueues = new Map<string, QueuedCommand[]>()

function foldArgs(cmd: QueuedCommand): string | undefined {
  if (cmd.localCommand !== true || cmd.agentId !== undefined || cmd.mode !== 'prompt' || cmd.skipSlashCommands || cmd.isMeta) return undefined
  const line = typeof cmd.value === 'string' ? cmd.value : cmd.value.find(block => block.type === 'text')?.text
  const parsed = line?.startsWith('/') ? parseSlashCommand(line) : null
  return parsed?.commandName === 'compact' ? parsed.args.trim() : undefined
}

export function beginQueuedFold(owner: OwnerKey): { fresh: boolean; instructions?: string; complete: () => Array<{ uuid?: QueuedCommand['uuid']; args: string }> } | undefined {
  const { sessionId, lane } = parseOwnerKey(owner)
  const sameSession = (): boolean => sessionId === (owningSessionId ?? getSessionId())
  if (lane !== MAIN_LANE || !sameSession()) return undefined
  const ids = new Set<string>()
  let instructions: string | undefined
  let fresh = false
  for (const cmd of queue) {
    const args = foldArgs(cmd)
    if (args === undefined || cmd.queueId === undefined) continue
    ids.add(cmd.queueId)
    if (!cmd[triedFold]) fresh = true
    cmd[triedFold] = true
    if (args !== '') instructions = args
  }
  return { fresh, instructions, complete: () => {
    if (!sameSession()) return []
    return dequeueAllMatching(cmd => cmd.queueId !== undefined && (ids.has(cmd.queueId) || foldArgs(cmd) === '')).map(cmd => ({
      ...(cmd.uuid !== undefined ? { uuid: cmd.uuid } : {}),
      args: foldArgs(cmd) ?? '',
    }))
  } }
}

export function rekeyCommandQueueToSession(sessionId: string | null, opts?: { landing?: boolean }): void {
  const prevKey = owningSessionId ?? getSessionId()
  const nextKey = sessionId ?? getSessionId()
  owningSessionId = sessionId
  if (nextKey === prevKey) return
  if (opts?.landing === true) {
    const returning = parkedQueues.get(nextKey)
    if (returning !== undefined) {
      parkedQueues.delete(nextKey)
      if (returning.length > 0) {
        queue.push(...returning)
        commit()
      }
    }
    return
  }
  let moved = false
  const parked: QueuedCommand[] = []
  for (let i = queue.length - 1; i >= 0; i--) {
    if (!drainingNow.has(queue[i]!)) parked.unshift(queue.splice(i, 1)[0]!)
  }
  if (parked.length > 0) {
    const bank = parkedQueues.get(prevKey)
    if (bank) bank.push(...parked)
    else parkedQueues.set(prevKey, parked)
    moved = true
  }
  const returning = parkedQueues.get(nextKey)
  if (returning !== undefined) {
    parkedQueues.delete(nextKey)
    if (returning.length > 0) {
      queue.push(...returning)
      moved = true
    }
  }
  if (moved) commit()
}

export function peek(
  filter?: (cmd: QueuedCommand) => boolean,
): QueuedCommand | undefined {
  const idx = bestIndexByPriority(filter)
  return idx === -1 ? undefined : queue[idx]
}


function admit(command: QueuedCommand): QueuedCommand {
  const stamped: QueuedCommand = {
    ...command,
    priority: command.priority ?? 'next',
    queueId: mintQueueId(),
    ...(wordsWaitForTurnEnd && command.mode === 'prompt' && command.agentId === undefined ? { waitsForTurnEnd: true } : {}),
  }
  queue.push(stamped)
  commit()
  recordQueuedNotice(stamped)
  return stamped
}

export function enqueue(command: QueuedCommand): void {
  logOperation('enqueue', command.value, admit(command))
}

export function enqueueCarried(command: QueuedCommand): void {
  admit(command)
}

export function recordLostLine(line: Pick<QueuedCommand, 'uuid' | 'mode'>): void {
  logOperation('pop', undefined, line, 'lost')
}

export function enqueuePendingNotification(command: Omit<QueuedCommand, 'taskEnd'>): void {
  queueNotification(command)
}

type EndNoticeOwner = 'command' | 'crewmate'

export type EndNotice = {
  owe(): void
  queue(notice: Omit<QueuedCommand, 'mode' | 'taskEnd'>): void
  drop(): void
}

const endNoticesOwed = new Map<object, EndNoticeOwner>()

export function endNoticeOf(owner: EndNoticeOwner): EndNotice {
  const debt = {}
  return {
    owe: () => {
      endNoticesOwed.set(debt, owner)
    },
    queue: notice => {
      queueNotification({ ...notice, mode: 'task-notification', ...(endNoticesOwed.delete(debt) ? { taskEnd: true as const } : {}) })
    },
    drop: () => {
      endNoticesOwed.delete(debt)
    },
  }
}

export function endNoticeOwed(owner?: EndNoticeOwner): boolean {
  if (owner === undefined) return endNoticesOwed.size > 0
  for (const owedBy of endNoticesOwed.values()) {
    if (owedBy === owner) return true
  }
  return false
}

function queueNotification(command: QueuedCommand): void {
  const stamped: QueuedCommand = {
    ...command,
    priority: command.priority ?? 'later',
    queueId: mintQueueId(),
    sentAt: command.sentAt ?? new Date().toISOString(),
  }
  queue.push(stamped)
  commit()
  recordQueuedNotice(stamped)
  logOperation('enqueue', command.value, stamped)
}

export function dequeue(
  filter?: (cmd: QueuedCommand) => boolean,
): QueuedCommand | undefined {
  const idx = bestIndexByPriority(filter)
  if (idx === -1) return undefined
  const [cmd] = queue.splice(idx, 1)
  if (!cmd) return undefined
  commit()
  logOperation('dequeue', undefined, cmd)
  rememberTaken([cmd])
  consumeNotices(queuedNoticeKeys([cmd]))
  emitConsumption('dequeued', [cmd])
  return cmd
}
export function dequeueAll(): QueuedCommand[] {
  if (queue.length === 0) {
    return []
  }
  const commands = [...queue]
  queue.length = 0
  commit()
  for (const cmd of commands) {
    logOperation('dequeue', undefined, cmd)
  }
  rememberTaken(commands)
  consumeNotices(queuedNoticeKeys(commands))
  emitConsumption('dequeued', commands)
  return commands
}

export function dequeueAllMatching(
  predicate: (cmd: QueuedCommand) => boolean,
): QueuedCommand[] {
  const matched: QueuedCommand[] = []
  const remaining: (QueuedCommand & { [triedFold]?: true })[] = []
  for (const cmd of queue) {
    if (predicate(cmd)) matched.push(cmd)
    else remaining.push(cmd)
  }
  if (matched.length === 0) return []
  queue.length = 0
  queue.push(...remaining)
  commit()
  for (const cmd of matched) {
    logOperation('dequeue', undefined, cmd)
  }
  rememberTaken(matched)
  retireNotices(queuedNoticeKeys(matched), 'discarded when its crewmate was stopped')
  emitConsumption('dequeued', matched)
  return matched
}

export function remove(commandsToRemove: QueuedCommand[]): void {
  if (commandsToRemove.length === 0) return
  const toRemove = new Set(commandsToRemove)
  const removed: QueuedCommand[] = []
  for (const [key, bank] of parkedQueues) {
    for (let i = bank.length - 1; i >= 0; i--) {
      if (toRemove.has(bank[i]!)) {
        removed.unshift(bank.splice(i, 1)[0]!)
      }
    }
    if (bank.length === 0) parkedQueues.delete(key)
  }
  const prevLiveLen = queue.length
  const liveRemoved: QueuedCommand[] = []
  for (let i = queue.length - 1; i >= 0; i--) {
    if (toRemove.has(queue[i]!)) {
      liveRemoved.unshift(queue.splice(i, 1)[0]!)
    }
  }
  const liveChanged = queue.length !== prevLiveLen
  if (liveRemoved.length > 0) removed.push(...liveRemoved)
  if (removed.length === 0) return
  if (liveChanged) commit()
  for (const cmd of removed) {
    logOperation('remove', undefined, cmd)
  }
  rememberTaken(removed)
  consumeNotices(queuedNoticeKeys(removed))
  emitConsumption('removed', removed)
}

const TAKEN_MEMORY = 256
const takenUuids: string[] = []
function rememberTaken(commands: readonly QueuedCommand[]): void {
  for (const cmd of commands) {
    if (cmd.uuid === undefined) continue
    takenUuids.push(String(cmd.uuid))
  }
  if (takenUuids.length > TAKEN_MEMORY) takenUuids.splice(0, takenUuids.length - TAKEN_MEMORY)
}

export type PopReceipt =
  | { popped: true; command: QueuedCommand; text: string }
  | { popped: false; reason: 'taken' | 'unknown' }

function textOfCommand(cmd: QueuedCommand): string {
  if (typeof cmd.value === 'string') return cmd.value
  return Array.isArray(cmd.value) ? extractTextContent(cmd.value, '\n') : ''
}

export function popById(uuid: string): PopReceipt {
  if (uuid === '') return { popped: false, reason: 'unknown' }
  const idx = queue.findIndex(cmd => cmd.uuid !== undefined && String(cmd.uuid) === uuid)
  if (idx === -1) return { popped: false, reason: takenUuids.includes(uuid) ? 'taken' : 'unknown' }
  const cmd = queue[idx]!
  if (drainingNow.has(cmd)) return { popped: false, reason: 'taken' }
  queue.splice(idx, 1)
  commit()
  logOperation('pop', cmd.value, cmd)
  retireNotices(queuedNoticeKeys([cmd]), 'taken back before a turn read it')
  emitConsumption('popped', [cmd])
  return { popped: true, command: cmd, text: textOfCommand(cmd) }
}

export function resetCommandQueue(): void {
  queue.length = 0
  parkedQueues.clear()
  snapshot = Object.freeze([])
  drainingNow = new Set()
  owningSessionId = null
  takenUuids.length = 0
  wordsWaitForTurnEnd = false
}


export function isSlashCommand(cmd: QueuedCommand): boolean {
  return typeof cmd.value === 'string' && !cmd.skipSlashCommands && cmd.value.trim().startsWith('/')
}
export const RESTART_CARRY_ROW_PREFIX = 'runner restarted '
const RESTART_CARRY_TEXT = /^\s*(?:<system-reminder>\s*)?runner restarted /

function isRestartCarryText(text: string): boolean {
  return RESTART_CARRY_TEXT.test(text)
}

const HELD_NOTICE_STATUS = /<status>\s*(?:completed|failed|killed|stopped)\s*<\/status>/
const ENDED_WATCH_NOTICE = /^<monitor\b[^\n]*>\n\[Monitor (?:"|stopped)/

export function isHeldNotice(cmd: QueuedCommand): boolean {
  if (cmd.mode !== 'task-notification') return false
  const text = textOfCommand(cmd)
  return HELD_NOTICE_STATUS.test(text) || ENDED_WATCH_NOTICE.test(text) || isRestartCarryText(text)
}

export function isOperatorLine(cmd: QueuedCommand): boolean {
  return (cmd.mode === 'prompt' || cmd.mode === 'bash') && cmd.isMeta !== true
}

const HOST_NOTICE_ID = /<task-id>host-[0-9a-f]{64}<\/task-id>/

export function isHostNotice(cmd: QueuedCommand): boolean {
  return cmd.mode === 'task-notification' && HOST_NOTICE_ID.test(textOfCommand(cmd))
}


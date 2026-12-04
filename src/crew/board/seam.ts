import { createRequire } from 'node:module'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID, createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildTool, type Tool, type ToolUseContext } from '../../tools/kit/tool.js'
import { getSessionId } from '../../boot/process-state/processState.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { isReadOnlyDiagnostic } from '../../platform/logs/diagnosticReadOnly.js'
import { flushSessionStorage, swarmSwitchOfSession } from '../../sessions/transcripts/writer.js'
import { getTranscriptPath } from '../../sessions/transcripts/paths.js'
import { operatorPauseGate } from '../../engine/loop/pauseGate.js'
import type { Message } from '../../engine/message-shapes/message.js'
import { BOARD_PACKET_RULE, boardSeatName, isSeatNameRefusal, type BoardEvent, type BoardModule, type BoardPrincipal, type BoardReceipt, type BoardSeat, type BoardStore, type BoardViewSnapshot, type OwnerPostInput, type OwnerPostReceipt } from './contracts.js'
import type { CanUseToolFn } from '../../tools/kit/tool.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { enqueuePendingNotification } from '../../daemon/runner/messageQueueManager.js'
import { wrapInSystemReminder } from '../../engine/message-shapes/text.js'
import type { BoardSettlement } from './wakeState.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { startMicrotask } from '../../platform/async/timers.js'
import type { SealedPayload } from '../payloads/contracts.js'

const requireOptional = createRequire(import.meta.url)
let implementation: BoardModule | undefined
let boardTool: Tool | undefined
const sessions = new Map<string, { store: BoardStore; execution: string }>()
const roads = new Map<string, { on: boolean; execution: string; name: string; active: boolean; brief?: string; signal?: AbortSignal }>()
const leadChecks = new Set<() => void>()
const pendingLaunches = new Map<string, AbortSignal | undefined>()
const key = (agent: string): string => `${getSessionId()}:${agent}`
const EMPTY: BoardViewSnapshot = { on: true, events: [], snapshot: 0, omitted: 0, peerTurns: 0 }
const URGENT_PAUSED = 'The operator has paused it, and an urgent post does not lift a pause; it reads this post at its next boundary once the operator lets it go.'
const URGENT_UNSEEN = 'Nothing on the board was waiting for it, so its turn was not cut.'
const URGENT_STOPPING = 'It was already being stopped, so the urgent post did not cut it.'

export function swarmMasterEnabled(): boolean {
  return getSettingsForSource('userSettings')?.swarm?.enabled !== false
}

export function swarmSessionEnabled(): boolean {
  return swarmMasterEnabled() && swarmSwitchOfSession()
}

export function swarmModuleLoaded(): boolean {
  return implementation !== undefined
}

const IMPLEMENTATION_SPECIFIER = import.meta.url.endsWith('.ts') ? './implementation.ts' : './crew-board.mjs'
const SWARM_SIDECAR_MISSING = 'The crew board is unavailable — crew-board.mjs is missing beside mercury.mjs, so crewmates cannot launch; reinstall Mercury (mercury update) or rebuild (bun run build.ts).'
let sidecarMissing = false

function sidecarAbsent(error: unknown): boolean {
  const failure = error as { code?: string; message?: string }
  return failure.code === 'MODULE_NOT_FOUND' && typeof failure.message === 'string' && failure.message.includes(IMPLEMENTATION_SPECIFIER)
}

function implementationModule(): BoardModule | null {
  if (implementation !== undefined) return implementation
  if (sidecarMissing) return null
  try {
    implementation = requireOptional(IMPLEMENTATION_SPECIFIER) as BoardModule
    return implementation
  } catch (error) {
    if (!sidecarAbsent(error)) throw error
    sidecarMissing = true
    return null
  }
}

export function loadSwarm(): BoardModule {
  const module = implementationModule()
  if (module === null) throw new Error(SWARM_SIDECAR_MISSING)
  return module
}

export function swarmCensusTool(): Tool {
  const module = implementationModule()
  if (module === null) throw new Error(SWARM_SIDECAR_MISSING)
  return module.tool({ buildTool, principal: () => null, paused: () => false, observedOf: async () => [], interrupt: async () => [] }, () => null)
}

export function swarmStore(create = true): BoardStore | null {
  if (isReadOnlyDiagnostic()) return null
  const sessionId = String(getSessionId())
  const existing = sessions.get(sessionId)
  if (existing) return existing.store
  const path = join(dirname(getTranscriptPath()), sessionId, 'boards', 'wave', 'board.sqlite')
  if (!create && !existsSync(path)) return null
  const module = create ? loadSwarm() : implementationModule()
  if (module === null) return null
  const store = module.open(path, sessionId, undefined, false, agent => {
    const id = `${sessionId}:${agent}`
    const road = roads.get(id)
    if (road === undefined) return pendingLaunches.has(id) && pendingLaunches.get(id)?.aborted !== true
    return road.active === true && road.signal?.aborted !== true
  })
  const execution = randomUUID()
  sessions.set(sessionId, { store, execution })
  store.enroll({ author: { sessionId, agentId: 'main', executionId: execution }, name: 'main' })
  store.subscribe(() => { for (const check of leadChecks) check() })
  return store
}

export function watchSwarmLead(idle: () => boolean, wake: () => void, paint: (event: BoardEvent) => void): { check: () => void; stop: () => void } {
  const woken = new Map<string, { oldest: string; newest: string; out: boolean }>()
  const painted = new Map<string, number>()
  const leadContext = AsyncLocalStorage.snapshot()
  const look = (settled: boolean): void => leadContext(() => {
    if (isReadOnlyDiagnostic()) return
    const session = String(getSessionId())
    const store = sessions.get(session)?.store
    if (!store) return
    for (const event of store.leadPosts(painted.get(session) ?? store.leadPainted())) {
      painted.set(session, event.seq)
      store.markLeadPainted(event.seq)
      paint(event)
    }
    const last = woken.get(session)
    if (last !== undefined && settled) last.out = false
    if (operatorPauseGate.holds('main') || !idle()) return
    const oldest = store.leadMention()
    const newest = store.leadMentionNewest()
    if (!oldest || !newest) {
      if (last !== undefined) last.out = false
      return
    }
    if (last !== undefined && last.oldest !== oldest.eventId) last.out = false
    if (last !== undefined && (last.out || last.newest === newest.eventId)) return
    woken.set(session, { oldest: oldest.eventId, newest: newest.eventId, out: true })
    wake()
  })
  const check = (): void => look(false)
  leadChecks.add(check)
  const resume = operatorPauseGate.subscribe(check)
  check()
  return { check: () => look(true), stop: () => { leadChecks.delete(check); resume() } }
}

export function enqueueBoardWake(advice?: string): void {
  enqueuePendingNotification({ value: wrapInSystemReminder(advice ?? BOARD_PACKET_RULE), mode: 'task-notification', priority: 'next', isMeta: true })
}

export function watchSwarmBoard(check: () => void): () => void {
  leadChecks.add(check)
  return () => { leadChecks.delete(check) }
}

export function watchSwarmResumes(context: () => ToolUseContext | null, canUseTool: CanUseToolFn, ready: () => boolean, resume?: typeof import('../../tools/crewmate/resumeCrewmate.js').resumeCrewmateBackground, standing?: () => Promise<ToolUseContext | null>): { check: () => void; hasPending: () => boolean; waitingSeats: () => number; stop: () => void } {
  const leadContext = AsyncLocalStorage.snapshot()
  let running = false, pending = false, stopped = false, dispatching = false, faulted = false
  let resumeRefusal: typeof import('../../tools/crewmate/resumeCrewmate.js').boardResumeRefusal | undefined
  let admitting: string | undefined
  const check = (): void => leadContext(() => {
    if (stopped) return
    pending = true
    if (running) return
    running = true
    startMicrotask(() => { void drain() })
  })
  const drain = async (): Promise<void> => {
    try {
      while (pending && !stopped) {
        pending = false
        faulted = false
        if (!ready() || operatorPauseGate.holds('main')) continue
        const store = swarmStore(false)
        if (!store || !store.pendingWakes().length) continue
        dispatching = true
        const { boardResumeRefusal, resumeCrewmateBackground, BoardResumeDirectoryError } = await import('../../tools/crewmate/resumeCrewmate.js')
        resumeRefusal = boardResumeRefusal
        const stood = context() === null && standing !== undefined ? await standing() : null
        await flushSessionStorage()
        if (stopped || !ready()) continue
        for (const wake of store.pendingWakes()) {
          if (stopped || !ready()) break
          const current = context() ?? stood
          if (!current || boardResumeRefusal(wake.agent, current.getAppState().tasks) !== null) continue
          const principal = swarmPrincipal()
          if (!principal) continue
          const claim = store.claimWake(principal, wake)
          if (!claim) continue
          admitting = wake.agent
          try {
            const packet = store.wakePacket(principal, claim)
            if (!packet?.eventIds.includes(wake.eventId)) throw new Error('The triggering post could not be delivered; the lead can resume this crewmate.')
            const { toolUseId: _stale, ...base } = current
            void _stale
            await (resume ?? resumeCrewmateBackground)({ agentId: wake.agent, prompt: packet.text, boardEventIds: packet.eventIds, automatic: true, toolUseContext: { ...base, abortController: new AbortController() }, canUseTool, onAdmitted: () => store.admitWake(principal, claim) })
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            const held = store.holdWake(principal, claim, reason, error instanceof BoardResumeDirectoryError && error.kind === 'worktree' ? { kind: 'worktree-missing', path: error.directory } : undefined)
            if (held) enqueueBoardWake()
            logForDebugging(`crew board: ${wake.agent} could not resume: ${reason}`)
          }
          admitting = undefined
        }
      }
    } catch (error) {
      faulted = true
      logForDebugging(`crew board: wake dispatch failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      running = false
      dispatching = false
      admitting = undefined
      if (pending && !stopped) check()
    }
  }
  const waitingSeats = (): number => {
    const current = context()
    if (stopped || !ready() || operatorPauseGate.holds('main') || faulted || !current || !swarmPrincipal()) return 0
    const tasks = current.getAppState().tasks
    const seats = new Set<string>()
    for (const wake of swarmStore(false)?.pendingWakes() ?? []) if (resumeRefusal === undefined || resumeRefusal(wake.agent, tasks) === null) seats.add(wake.agent)
    if (admitting !== undefined && tasks[admitting]?.status !== 'running') seats.add(admitting)
    return seats.size
  }
  const hasPending = (): boolean => {
    if (stopped || !ready() || operatorPauseGate.holds('main')) return false
    if (dispatching) return true
    const waiting = waitingSeats() > 0
    if (waiting) check()
    return waiting
  }
  const unwatch = watchSwarmBoard(check)
  const unpause = operatorPauseGate.subscribe(check)
  check()
  return { check, hasPending, waitingSeats, stop: () => { stopped = true; unwatch(); unpause() } }
}

export function swarmRoad(agentId = 'main'): boolean {
  return agentId === 'main' || roads.get(key(agentId))?.on === true
}

export function reserveSwarmLaunch(agentId: string, input: { name?: string; description: string; team?: string; captain?: boolean }, sender = 'main'): () => void {
  if (input.captain && (!input.name?.trim() || !input.team)) throw new Error('A captain launch needs name and team.')
  if (input.captain && sender !== 'main') throw new Error('Only the lead appoints a captain.')
  const store = swarmStore()!
  const principal = swarmPrincipal(sender)
  if (!principal) throw new Error('This seat is not on the live crew board.')
  store.reserveEnrollment(principal, { agent: agentId, name: input.name ?? input.description, team: input.team, captain: input.captain, named: input.name !== undefined })
  const id = key(agentId)
  pendingLaunches.set(id, undefined)
  return () => {
    if (!pendingLaunches.delete(id)) return
    try { store.cancelEnrollment(principal, agentId) } catch (error) {
      logForDebugging(`crew board: the reservation of ${agentId} could not be released: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

export function watchSwarmLaunch(agentId: string, signal: AbortSignal): void {
  if (pendingLaunches.has(key(agentId))) pendingLaunches.set(key(agentId), signal)
}

export function swarmOwnerPost(input: OwnerPostInput): OwnerPostReceipt {
  const store = swarmStore(), principal = swarmPrincipal()
  return store && principal ? store.postOwner(principal, input) : { ok: false, reason: 'No live wave; /swarm on opens it.' }
}
export function latchSwarmCrewmate(agentId: string, name: string, team?: string, signal?: AbortSignal): void {
  if (!roads.has(key(agentId))) roads.set(key(agentId), { on: true, execution: randomUUID(), name, active: true })
  const road = roads.get(key(agentId))!
  if (!road.active) {
    road.execution = randomUUID()
    road.on = true
  }
  road.active = true
  road.signal = signal
  const seat = { author: { sessionId: String(getSessionId()), agentId, executionId: road.execution }, name, team }
  if (pendingLaunches.has(key(agentId)) && signal?.aborted === true) {
    try { swarmStore()?.enroll(seat) } catch (error) {
      if (!isSeatNameRefusal(error)) throw error
      road.on = false
    }
  } else swarmStore()?.enroll(seat)
}

function swarmBriefWords(own: BoardSeat, peers: readonly BoardSeat[], captain: BoardSeat | undefined, short: boolean): string {
  const { team } = own
  const label = (seat: BoardSeat): string => seat.captain ? `[${boardSeatName(seat)}]` : seat.name
  const others = peers.map(peer => peer.team ? `${label(peer)} (${peer.team})` : label(peer))
  return [
    `You are ${label(own)}${team ? `, team ${team},` : ''} on this session's live crew board, with the lead (main)${others.length ? ` and ${others.join(', ')}` : ''}; a seat that joins later appears in a board read.`,
    'The lead launches seats.',
    ...(short ? [] : ["CrewBoard is how the crew works as one: post a blocker when you are stuck and an ask when another seat's answer or work would move yours; answer an ask you can settle; post a result with its path when a piece lands; read the board at a boundary when another seat's work touches yours, and before you take a file another seat may hold."]),
    '@name reaches a seat, @team a team, @main the lead; what you post is read by the whole crew. The board never replaces your final report to the lead.',
    'You may park with a declared wait; the board wakes you on it, and the lead can always wake you.',
    'Before parking, post @main wake me when <event> using the wait grammar below. Do work that does not need that event first. A post that names you (@name) or matches your wait can resume you; @all on its own never resumes a parked seat.',
    'Wait grammar: seat <name-or-id> posts; about <file-or-subject>; kind <ask|answer|blocker|result|correction>; team <own-team> posts.',
    own.captain
      ? `You are captain of ${team}, with a standing wait on its traffic. Fold your team's work and send one result to @main. You remain a crewmate; main is the lead. The owner's board posts outrank the lead's.`
      : captain
        ? `${captain.name} is your team's captain. Take your team's asks, blockers and results to @${captain.name}; the captain reports the team's result to @main. The owner's board posts outrank the lead's.`
        : "The owner's board posts outrank the lead's.",
  ].join(' ')
}

export function swarmBrief(agentId: string, recorded?: string | null, short = false): string | null {
  const road = roads.get(key(agentId))
  if (!road?.on) return null
  if (road.brief === undefined && typeof recorded === 'string' && recorded !== '') road.brief = recorded
  if (road.brief !== undefined) return road.brief
  const store = swarmStore()
  if (!store) return null
  const seats = store.seats()
  const own = seats.find(seat => seat.agent === agentId) ?? { agent: agentId, name: road.name }
  road.brief = swarmBriefWords(own, seats.filter(seat => seat.agent !== agentId && seat.agent !== 'main'), own.team ? store.captain(own.team) : undefined, short)
  return road.brief
}

export function swarmPrincipal(agentId = 'main'): BoardPrincipal | null {
  if (!swarmRoad(agentId)) return null
  const store = swarmStore(false)
  if (!store) return null
  const road = roads.get(key(agentId))
  const execution = agentId === 'main' ? sessions.get(String(getSessionId()))?.execution : road?.execution
  if (!execution) return null
  return { author: { sessionId: String(getSessionId()), agentId, executionId: execution }, name: road?.name ?? 'main' }
}

async function swarmInterrupt(agents: readonly string[], context: ToolUseContext, canUseTool: CanUseToolFn, requestId: string | undefined): Promise<{ agent: string; reason?: string }[]> {
  const { interruptCrewmate } = await import('../../tools/resume-crewmate/interrupt.js')
  const store = swarmStore(false)
  const cuts = agents.map(async (agent): Promise<{ agent: string; reason?: string } | null> => {
    const task = context.getAppState().tasks[agent] as { status?: string; abortController?: AbortController } | undefined
    if (task?.status !== 'running') return null
    if (operatorPauseGate.holds(agent)) return { agent, reason: URGENT_PAUSED }
    if (task.abortController?.signal.aborted === true) return { agent, reason: URGENT_STOPPING }
    const principal = swarmPrincipal(agent)
    const packet = principal === null || store === null ? null : store.boundary(principal, new Set())
    if (packet === null) return { agent, reason: URGENT_UNSEEN }
    const cut = await interruptCrewmate(agent, context, canUseTool, { prompt: packet.text, boardEventIds: packet.eventIds, invokingRequestId: requestId })
    if (cut.outcome === 'resumed') return { agent }
    return { agent, reason: cut.outcome === 'refused' ? cut.reason : `Its turn was cut, but its next turn could not start: ${cut.reason}` }
  })
  return (await Promise.all(cuts)).filter(cut => cut !== null)
}

export function swarmTools(): Tool[] {
  const module = implementationModule()
  if (module === null) return []
  boardTool ??= module.tool({ buildTool, principal: context => swarmPrincipal(context.agentId), paused: id => operatorPauseGate.holds(id), observedOf: async agentId => (await import('../agent-results/observe.js')).passedOnRecordsOf(agentId), interrupt: swarmInterrupt }, swarmStore)
  return [boardTool]
}

export function swarmView(): BoardViewSnapshot {
  const on = swarmSessionEnabled()
  try { return { ...(swarmStore(false)?.view() ?? EMPTY), on } } catch (error) { return { ...EMPTY, on, error: error instanceof Error ? error.message : String(error) } }
}

const directWords = (text: string): string => `${Array.from(text).slice(0, 400).join('')}… (sent directly)`

export function swarmPeerMessage(context: ToolUseContext, recipient: string, text: string, resume = false, interrupt = false, payloads: readonly SealedPayload[] = []): { handled: boolean; result?: { success: boolean; message: string } } {
  const sender = context.agentId ?? 'main'
  if (sender === 'main' || recipient === 'main') {
    try {
      const board = swarmStore()
      const principal = swarmPrincipal(sender) ?? { author: { sessionId: String(getSessionId()), agentId: sender, executionId: context.toolUseId ?? sender }, name: sender }
      board?.post(principal, { clientOpId: `${resume ? 'resume' : 'message'}:${context.toolUseId ?? randomUUID()}`, kind: 'message', text: directWords(text), taskId: recipient, refs: [{ uri: `mercury://agent/${recipient}`, digest: createHash('sha256').update(text).digest('hex') }] }, 'mirror')
    } catch (error) { passedOver(error) }
    return { handled: false }
  }
  if (!swarmRoad(sender) && !swarmRoad(recipient)) return { handled: false }
  if (interrupt && sender !== 'main') return { handled: true, result: { success: false, message: 'Only the lead can interrupt a crewmate.' } }
  if (interrupt) return { handled: false }
  const board = swarmStore()
  if (board === null) return { handled: true, result: { success: false, message: 'The board is unavailable; nothing was sent.' } }
  const principal = swarmPrincipal(sender) ?? { author: { sessionId: String(getSessionId()), agentId: sender, executionId: context.toolUseId ?? sender }, name: sender }
  const onBoard = recipient === 'main' || (swarmRoad(recipient) && board.member(recipient))
  const op = context.toolUseId ?? randomUUID()
  const result = board.post(principal, { clientOpId: `message:${op}`, kind: 'message', text, taskId: recipient, mentions: onBoard ? [recipient] : [], ...(payloads.length ? { payloads } : {}) }, onBoard ? undefined : 'mirror')
  if (!result.ok) return { handled: true, result: { success: false, message: result.reason } }
  if (!onBoard) return { handled: false }
  return { handled: true, result: { success: true, message: `Posted for ${recipient}; it reads the message at its next active boundary. No turn was started.` } }
}

export function swarmPayloadNotice(byAgent: string, toAgents: readonly string[], text: string, payloads: readonly SealedPayload[]): boolean {
  if (payloads.length === 0 || !swarmRoad(byAgent)) return false
  try {
    const board = swarmStore(false)
    const principal = swarmPrincipal(byAgent)
    if (board === null || principal === null) return false
    const seated = [...new Set(toAgents)].filter(agent => agent !== byAgent && (agent === 'main' || (swarmRoad(agent) && board.member(agent))))
    if (seated.length === 0) return false
    const receipt = board.post(principal, { clientOpId: `payloads:${createHash('sha256').update(JSON.stringify([seated, payloads])).digest('hex').slice(0, 40)}`, kind: 'result', text, taskId: seated[0]!, mentions: seated, payloads })
    if (!receipt.ok) logForDebugging(`crew board: the payload notice for ${seated.join(', ')} was not posted: ${receipt.reason}`)
    return receipt.ok
  } catch (error) {
    logForDebugging(`crew board: the payload notice for ${toAgents.join(', ')} was not posted: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export function swarmBoundary(agentId: string | undefined, seen: ReadonlySet<string>): { text: string; eventIds: string[] }[] {
  if (!swarmRoad(agentId) || operatorPauseGate.holds(agentId ?? 'main')) return []
  const principal = swarmPrincipal(agentId)
  if (!principal) return []
  const packet = swarmStore()?.boundary(principal, seen)
  return packet ? [packet] : []
}

function readPackets(messages: readonly Message[]): { packetId: string; eventIds: string[] }[] {
  const calls = new Set(messages.flatMap(message => message.type === 'assistant' && Array.isArray(message.message.content) ? message.message.content.flatMap(block => block.type === 'tool_use' && block.name === 'CrewBoard' ? [block.id] : []) : []))
  const packets: { packetId: string; eventIds: string[] }[] = []
  for (const message of messages) {
    if (message.type !== 'user' || !Array.isArray(message.message.content)) continue
    for (const block of message.message.content) {
      if (block.type !== 'tool_result' || !calls.has(block.tool_use_id)) continue
      try {
        const text = typeof block.content === 'string' ? block.content : (block.content ?? []).flatMap(part => part.type === 'text' ? [part.text] : []).join('')
        const data: unknown = JSON.parse(text)
        if (data && typeof data === 'object' && 'packetId' in data && typeof data.packetId === 'string' && 'events' in data && Array.isArray(data.events)) packets.push({ packetId: data.packetId, eventIds: data.events.flatMap(event => event && typeof event === 'object' && typeof event.eventId === 'string' ? [event.eventId] : []) })
      } catch (error) { passedOver(error) }
    }
  }
  return packets
}

export function swarmEventIds(messages: readonly Message[]): Set<string> {
  return new Set([
    ...messages.flatMap(message => message.type === 'attachment' && message.attachment.type === 'queued_command' ? message.attachment.boardEventIds ?? [] : []),
    ...readPackets(messages).flatMap(packet => packet.eventIds),
  ])
}

export function swarmPresented(agentId: string | undefined, messages: readonly Message[], requestId: string): void {
  if (!swarmRoad(agentId)) return
  const ids = [...swarmEventIds(messages)]
  const packets = readPackets(messages).map(packet => packet.packetId)
  const principal = swarmPrincipal(agentId)
  if (principal && (ids.length || packets.length)) swarmStore()?.presented(principal, ids, requestId, packets)
}

export function mirrorSwarmNotice(agentId: string, text: string, summary: string, outcome?: BoardSettlement, result?: string): { receipt: BoardReceipt | null; parked: boolean } {
  if (!swarmRoad(agentId)) return { receipt: null, parked: false }
  try {
    const principal = swarmPrincipal(agentId)
    if (!principal) return { receipt: null, parked: false }
    const hash = createHash('sha256').update(text).digest('hex')
    const store = swarmStore()
    const settled = outcome === undefined || store?.member(agentId) !== true ? undefined : store?.complete(principal, outcome)
    const lifecycle = settled?.kind === 'parked' && result ? { ...settled, result } : settled
    const receipt = store?.post(principal, { clientOpId: `notice:${hash}`, kind: 'notice', text: summary, taskId: agentId, refs: [{ uri: `mercury://agent/${agentId}`, digest: hash }], ...(lifecycle ? { lifecycle } : {}) }, 'mirror') ?? null
    return { receipt, parked: lifecycle?.kind === 'parked' }
  } catch (error) {
    return { receipt: { ok: false, reason: error instanceof Error ? error.message : String(error) }, parked: false }
  }
}

export function swarmResumeAdmitted(agentId: string): void {
  const principal = swarmPrincipal(agentId)
  if (principal) swarmStore()?.resumeAdmitted(principal)
}

export function settleSwarmCrewmate(agentId: string): void {
  const road = roads.get(key(agentId))
  if (road) {
    const state = isReadOnlyDiagnostic() ? undefined : sessions.get(String(getSessionId()))
    if (road.on && state && state.store.member(agentId)) state.store.settle({ author: { sessionId: String(getSessionId()), agentId, executionId: road.execution }, name: road.name })
    road.active = false
  }
}

export function mirrorSwarmResume(context: ToolUseContext, recipient: string, text: string): BoardReceipt | null {
  if (!swarmRoad(recipient)) return null
  try {
    const store = swarmStore()
    if (!store) return null
    const sender = context.agentId ?? 'main'
    const principal = swarmPrincipal(sender) ?? { author: { sessionId: String(getSessionId()), agentId: sender, executionId: context.toolUseId ?? sender }, name: sender }
    const hash = createHash('sha256').update(text).digest('hex')
    return store.post(principal, { clientOpId: `resume:${context.toolUseId ?? hash}`, kind: 'notice', text: directWords(text), taskId: recipient, refs: [{ uri: `mercury://agent/${recipient}`, digest: hash }] }, 'mirror')
  } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) } }
}

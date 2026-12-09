
import type { AttentionViewV1 } from '../../screen/attention/viewModel.js'
import {
  healthOf,
  sourceEmpty,
  sourceReady,
  sourceUnavailable,
  type SourceHealth,
  type SourceState,
} from '../../platform/substrate/sourceState.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { type SerialCoalescer } from '../../screen/workbench/serialCoalescer.js'
import {
  resolveWorkbenchSnapshot,
  withLiveAttention,
} from '../../screen/workbench/projection.js'
import type { WorkbenchSnapshot, WorkbenchThreadRow } from '../../screen/workbench/contracts.js'
import {
  crewDirectoryEnabled,
  displayLabelsOf,
  listAgents,
  listAgentBindings,
  listAgentRoles,
  listAgentSessions,
  type AgentIdentityV1,
  type AgentRoleLinkV1,
  type AgentSessionV1,
  type CrewAgentId,
} from './identity.js'

const PRESENCE_STATES = ['online', 'away', 'offline', 'unknown'] as const
type CrewPresence = (typeof PRESENCE_STATES)[number]

const LIFECYCLE_STATES = [
  'starting',
  'working',
  'waiting',
  'held',
  'finishing',
  'completed',
  'failed',
] as const
type CrewLifecycle = (typeof LIFECYCLE_STATES)[number]

export interface CrewMemberV1 {
  agentId: CrewAgentId
  displayName: string
  label: string
  visualToken: string
  presence: { state: CrewPresence; source: string; observedAt: number }
  lifecycle?: { state: CrewLifecycle; source: string }
  focus?: { label: string; source: string; ref?: string }
  roles: AgentRoleLinkV1[]
  sessions: AgentSessionV1[]
  worktreeRef?: string
  latestActivity?: { label: string; atMs: number; source: string }
  refs: string[]
}

export interface CrewSnapshotV1 {
  v: 1
  version: number
  refreshedAt: number
  members: CrewMemberV1[]
  sources: {
    identity: SourceHealth
    workbench: SourceHealth
  }
  attention?: AttentionViewV1
}


const THREAD_LIFECYCLE: Partial<Record<string, CrewLifecycle>> = {
  running: 'working',
  working: 'working',
  active: 'working',
  paused: 'held',
  completed: 'completed',
  settled: 'completed',
  failed: 'failed',
  killed: 'failed',
}


interface CrewSources {
  identity: SourceState<AgentIdentityV1[]>
  workbench: SourceState<WorkbenchSnapshot>
}

let snapshot: CrewSnapshotV1 | null = null
let coalescer: SerialCoalescer | null = null

type SourceName = 'identity' | 'workbench'

const STICKY_FAULT_LIMIT = 1
const sourceFaults: Record<SourceName, number> = { identity: 0, workbench: 0 }
const lastReady: { identity?: SourceState<AgentIdentityV1[]>; workbench?: SourceState<WorkbenchSnapshot> } = {}
const injectedFaults: Record<SourceName, number> = { identity: 0, workbench: 0 }

function takeInjectedFault(source: SourceName): boolean {
  if (injectedFaults[source] <= 0) return false
  injectedFaults[source] -= 1
  return true
}

function keepLastObservation<T>(source: SourceName, previous: SourceState<T> | undefined, fault: string): SourceState<T> {
  sourceFaults[source] += 1
  if (previous !== undefined && previous.state === 'ready' && sourceFaults[source] <= STICKY_FAULT_LIMIT) {
    logForDebugging(`[crew/projection] ${source} gather faulted once — the last observation stands: ${fault}`)
    return previous
  }
  return sourceUnavailable(fault, true) as SourceState<T>
}

async function gatherSources(): Promise<CrewSources> {
  let identity: SourceState<AgentIdentityV1[]>
  try {
    if (takeInjectedFault('identity')) throw new Error('injected identity fault')
    const agents = await listAgents()
    identity = agents.length === 0 ? (sourceEmpty() as SourceState<AgentIdentityV1[]>) : sourceReady(agents)
    sourceFaults.identity = 0
    if (identity.state === 'ready') lastReady.identity = identity
  } catch (e) {
    identity = keepLastObservation('identity', lastReady.identity, `identity store unreadable: ${String(e).slice(0, 80)}`)
  }
  let workbench: SourceState<WorkbenchSnapshot>
  try {
    if (takeInjectedFault('workbench')) throw new Error('injected workbench fault')
    const wb = await resolveWorkbenchSnapshot()
    workbench = wb
      ? sourceReady(wb)
      : sourceUnavailable('the workbench projection is disabled (MERCURY_WORKBENCH=0)', false)
    sourceFaults.workbench = 0
    if (workbench.state === 'ready') lastReady.workbench = workbench
  } catch (e) {
    workbench = keepLastObservation('workbench', lastReady.workbench, `workbench gather failed: ${String(e).slice(0, 80)}`)
  }
  return { identity, workbench }
}

async function composeCrewSnapshot(version: number): Promise<CrewSnapshotV1> {
  const sources = await gatherSources()
  const agents = sources.identity.state === 'ready' ? sources.identity.value : []
  const labels = displayLabelsOf(agents)
  const wb = sources.workbench.state === 'ready' ? sources.workbench.value : null
  const threadsByAgent = new Map<string, WorkbenchThreadRow>()
  if (wb) {
    for (const row of wb.threads) {
      if (row.agentId) threadsByAgent.set(`subagent:${row.agentId}`, row)
    }
  }

  const members: CrewMemberV1[] = []
  for (const agent of agents) {
    const bindings = await listAgentBindings(agent.agentId)
    const roles = await listAgentRoles(agent.agentId)
    const allSessions = (await listAgentSessions()).filter(s => s.agentId === agent.agentId)
    const open = allSessions.filter(s => s.endedAt === undefined)
    const closed = allSessions.filter(s => s.endedAt !== undefined).sort((a, b) => b.startedAt - a.startedAt)
    const sessions = [...open, ...closed.slice(0, 1)]

    const member: CrewMemberV1 = {
      agentId: agent.agentId,
      displayName: agent.displayName,
      label: labels.get(agent.agentId) ?? agent.displayName,
      visualToken: agent.visualToken,
      presence: { state: 'unknown', source: 'none-observed', observedAt: Date.now() },
      roles,
      sessions,
      refs: [`mercury://crew/agent/${agent.agentId}`],
    }

    const isMain = bindings.some(b => b.bindingKind === 'principal' && b.bindingId === 'agent-mercury')
    const seatBinding = bindings.find(b => b.bindingKind === 'native' && b.bindingId.startsWith('seat:'))
    const subagentBinding = bindings.find(
      b => b.bindingKind === 'native' && b.bindingId.startsWith('subagent:'),
    )
    const adapterBinding = bindings.find(b => b.bindingKind === 'adapter')

    if (isMain) {
      member.presence = { state: 'online', source: 'session', observedAt: Date.now() }
      const root = wb?.root
      if (root) {
        const mapped = THREAD_LIFECYCLE[root.state]
        if (root.blocker) member.lifecycle = { state: 'waiting', source: 'workbench:root.blocker' }
        else if (mapped) member.lifecycle = { state: mapped, source: 'workbench:root.state' }
        if (root.title) member.focus = { label: root.title, source: 'workbench:root', ref: root.refs[0] }
        if (root.worktreePath) member.worktreeRef = root.worktreePath
        const previous = snapshot?.members.find(p => p.agentId === member.agentId)?.latestActivity
        const unchanged = previous !== undefined && previous.source === 'workbench:root' && previous.label === root.phase
        member.latestActivity = {
          label: root.phase,
          atMs: unchanged ? previous.atMs : root.updatedAt,
          source: 'workbench:root',
        }
      }
    } else if (seatBinding) {
      member.presence = { state: 'offline', source: 'seat:retired', observedAt: Date.now() }
    } else if (subagentBinding) {
      const row = threadsByAgent.get(subagentBinding.bindingId)
      if (row) {
        member.presence = { state: 'online', source: 'workbench:thread', observedAt: Date.now() }
        const mapped = THREAD_LIFECYCLE[row.state]
        if (row.blocker) member.lifecycle = { state: 'waiting', source: 'workbench:thread.blocker' }
        else if (mapped) member.lifecycle = { state: mapped, source: 'workbench:thread.state' }
        member.focus = { label: row.title, source: 'workbench:thread', ref: row.refs[0] }
        if (row.worktreePath) member.worktreeRef = row.worktreePath
        member.latestActivity = { label: row.phase, atMs: row.updatedAt, source: 'workbench:thread' }
        member.refs.push(...row.refs.slice(0, 2))
      } else if (sources.workbench.state === 'ready') {
        member.presence = { state: 'offline', source: 'workbench:no-live-thread', observedAt: Date.now() }
      }
    } else if (adapterBinding) {
      member.presence = { state: 'unknown', source: `adapter:${adapterBinding.adapterKind ?? 'external'}:unobserved`, observedAt: Date.now() }
    }

    members.push(member)
  }

  members.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))

  const snap: CrewSnapshotV1 = {
    v: 1,
    version,
    refreshedAt: Date.now(),
    members,
    sources: {
      identity: healthOf(sources.identity),
      workbench: healthOf(sources.workbench),
    },
  }
  return withLiveAttention(snap)
}

export async function resolveCrewSnapshot(): Promise<CrewSnapshotV1 | null> {
  if (!crewDirectoryEnabled()) return null
  if (coalescer) {
    await coalescer.settled()
    if (snapshot) return snapshot
  }
  return composeCrewSnapshot(0)
}

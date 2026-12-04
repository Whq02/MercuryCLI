
import type { AppState } from '../../screen/app-state/AppState.js'
import type { TaskState } from '../tasks/taskState.js'
import type { WorkRowV1 } from '../connector/types.js'
import { crewmateFactsOf, crewStateLabel, crewWaitLine } from '../connector/crewFacts.js'
import { workRowRuns } from '../connector/workCounts.js'
import { isCrewmateTask } from '../tasks/local-agent/crewmateTask.js'
import { TASK_ID_TAG } from '../message-shapes/messageTags.js'
import { getTaskOutputPath } from '../task-framework/diskOutput.js'
import { projectWorkRoster } from '../connector/workRoster.js'
import { swarmWaiting } from '../../crew/board/seam.js'
import type { AgentRosterAttachment, AgentRosterRow } from '../attachment-shapes/attachmentTypes.js'

type AgentRosterInput = {
  tasks: AppState['tasks'] | undefined
  crewmateNameRegistry?: ReadonlyMap<string, string>
  excludeAgentId?: string
  queuedNoticeIds?: ReadonlySet<string>
}

export function queuedNoticeTaskIds(
  queue: ReadonlyArray<{ mode?: string; value?: unknown }>,
): Set<string> {
  const ids = new Set<string>()
  const tag = new RegExp(`<${TASK_ID_TAG}>([^<]+)</${TASK_ID_TAG}>`, 'g')
  for (const command of queue) {
    if (command.mode !== 'task-notification' || typeof command.value !== 'string') continue
    for (const match of command.value.matchAll(tag)) ids.add((match[1] ?? '').trim())
  }
  return ids
}

const OWED_NOTICE_QUEUED =
  'its completion notice is already queued and arrives on the next turn — collect it there, never re-derive its result'
const OWED_NOTICE_PENDING = 'its completion reaches you as a task notification — never re-spawn it'

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const statusWordOf = (status: string): string => (status === 'killed' ? 'stopped' : status)

function owedLine(parts: Array<string | null>): string | null {
  const kept = parts.filter((p): p is string => p !== null && p !== '')
  return kept.length === 0 ? null : kept.join('; ')
}

function pendingFor(row: WorkRowV1, posts: ReadonlyMap<string, number>): string | null {
  const n = row.kind === 'agent' ? posts.get(row.id) ?? 0 : 0
  return n > 0 ? `${plural(n, 'message')} queued for its next tool round` : null
}

function asksFor(row: WorkRowV1): string | null {
  const n = row.pendingAsks ?? 0
  return n > 0 ? `${plural(n, 'permission ask')} parked` : null
}

function rowFor(
  row: WorkRowV1,
  task: TaskState | undefined,
  input: AgentRosterInput,
  nameOfId: ReadonlyMap<string, string>,
  posts: ReadonlyMap<string, number>,
): AgentRosterRow | null {
  const noticeQueued = input.queuedNoticeIds?.has(row.id) === true
  const running = workRowRuns(row)
  const outputFilePath = getTaskOutputPath(row.id)
  const description = task?.description ?? row.description ?? row.name
  if (row.kind === 'agent') {
    const facts = crewmateFactsOf(row, null)
    if (facts === null) return null
    return {
      taskId: row.id,
      taskType: 'local_agent',
      name: facts.name,
      address: row.kind === 'agent' ? (nameOfId.get(row.id) ?? row.id) : facts.name,
      status: crewStateLabel(facts),
      wait: crewWaitLine(facts),
      description: facts.description ?? description,
      owed: owedLine([
        running ? OWED_NOTICE_PENDING : noticeQueued ? OWED_NOTICE_QUEUED : null,
        pendingFor(row, posts),
        asksFor(row),
      ]),
      error: facts.error,
      outputFilePath,
    }
  }
  const taskType: AgentRosterRow['taskType'] =
    row.kind === 'shell' ? 'local_bash' : 'monitor_mcp'
  return {
    taskId: row.id,
    taskType,
    name: row.name,
    address: null,
    status: statusWordOf(row.status),
    wait: null,
    description,
    owed: owedLine([running ? OWED_NOTICE_PENDING : noticeQueued ? OWED_NOTICE_QUEUED : null, asksFor(row)]),
    error: row.error ?? null,
    outputFilePath,
  }
}

export function getAgentRosterAttachment(input: AgentRosterInput): AgentRosterAttachment[] {
  const tasks = input.tasks ?? {}
  const nameOfId = new Map<string, string>()
  for (const [name, id] of input.crewmateNameRegistry ?? []) nameOfId.set(String(id), name)
  const rows: AgentRosterRow[] = []
  const posts = swarmWaiting()
  for (const row of projectWorkRoster(tasks)) {
    const task = tasks[row.id]
    if (input.excludeAgentId !== undefined) {
      if (row.id === input.excludeAgentId) continue
      if (task !== undefined && isCrewmateTask(task) && task.agentId === input.excludeAgentId) continue
    }
    const built = rowFor(row, task, input, nameOfId, posts)
    if (built !== null) rows.push(built)
  }
  if (rows.length === 0) return []
  const runningWord = (status: string): boolean => status === 'running' || status === 'waiting' || status === 'pending'
  rows.sort((a, b) => {
    const ra = runningWord(a.status)
    const rb = runningWord(b.status)
    if (ra !== rb) return ra ? -1 : 1
    return 0
  })
  return [{ type: 'agent_roster', rows }]
}

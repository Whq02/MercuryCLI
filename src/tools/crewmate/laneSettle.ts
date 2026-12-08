import { noteObservedPayloads } from '../../crew/agent-results/observedLedger.js'
import { settleObservedPayloads } from '../../crew/agent-results/observe.js'
import { foldAsked, foldFinishedLane, type FoldPorts } from '../../crew/fold/door.js'
import { grantLaunchLeases, settleLaneLeases } from '../../crew/leases/door.js'
import { getCwd } from '../../platform/files/cwd.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { AgentId } from '../../sessions/transcripts/ids.js'
import type { CrewmateMetadata } from '../../sessions/transcripts/paths.js'
import { amendCrewmateResultPayloads } from './resultFile.js'

export type LaneAsk = NonNullable<CrewmateMetadata['lane']>

export function laneAskOf(input: { merge_back?: boolean; leases?: string[]; strict_leases?: boolean }): LaneAsk | undefined {
  if (input.merge_back === undefined && input.leases === undefined && input.strict_leases === undefined) return undefined
  return {
    ...(input.merge_back !== undefined ? { mergeBack: input.merge_back } : {}),
    ...(input.leases !== undefined ? { leases: input.leases } : {}),
    ...(input.strict_leases !== undefined ? { strictLeases: input.strict_leases } : {}),
  }
}

export async function takeLaunchLeases(agentId: AgentId, launch: { lane?: LaneAsk; worktreePath?: string; name?: string }, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return
  const lane = launch.lane ?? {}
  const granted = await grantLaunchLeases(agentId, {
    root: launch.worktreePath ?? getCwd(),
    ...(lane.leases !== undefined ? { leases: lane.leases } : {}),
    ...(lane.strictLeases !== undefined ? { strict_leases: lane.strictLeases } : {}),
    ...(launch.name !== undefined ? { seat: launch.name } : {}),
    untilSettled: launch.worktreePath !== undefined && foldAsked(lane.mergeBack),
  }).catch((error: unknown) => {
    if (signal.aborted) return null
    throw error
  })
  if (granted !== null && !granted.ok) throw new Error(granted.message)
}

export async function foldLaneAtSettle(lane: { agentId: AgentId; worktreePath: string; completed: boolean; name?: string; ask?: LaneAsk }, ports: FoldPorts): Promise<boolean> {
  const ask = lane.ask ?? {}
  const verdict = await foldFinishedLane(
    {
      agentId: lane.agentId,
      worktreePath: lane.worktreePath,
      completed: lane.completed,
      ...(ask.mergeBack !== undefined ? { mergeBack: ask.mergeBack } : {}),
      ...(ask.leases !== undefined ? { leases: ask.leases } : {}),
      ...(lane.name !== undefined ? { name: lane.name } : {}),
    },
    ports,
  ).catch(async (error: unknown) => {
    await settleLaneLeases(lane.worktreePath, lane.agentId)
    throw error
  })
  if (verdict === null) {
    if (ask.leases !== undefined && ask.leases.length > 0) await settleLaneLeases(lane.worktreePath, lane.agentId)
    return false
  }
  noteObservedPayloads(lane.agentId, [verdict])
  await amendCrewmateResultPayloads(lane.agentId, await settleObservedPayloads(lane.agentId))
  logForDebugging(`AgentTool: fold ${verdict.status}${verdict.reason !== undefined ? ` (${verdict.reason})` : ''}`)
  return true
}

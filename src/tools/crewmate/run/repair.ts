import type { Message, UserMessage } from '../../../engine/message-shapes/message.js'
import type { AgentId } from '../../../sessions/transcripts/ids.js'
import { swarmStore } from '../../../crew/board/seam.js'
import { settleObservedPayloads } from '../../../crew/agent-results/observe.js'
import { routeOfModel, strictArgumentsOf } from '../../../models/roads/toolRules.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../kit/names/structuredOutput.js'
import type { StructuredContract } from '../../structured-output/contract.js'
import { refusalRetryRowOf } from '../refusalRetry.js'
import { acceptedOutcomeOf, writeCrewmateResultFile, type RepairFinalTurn, type RunEnd } from '../resultFile.js'
import { REPAIR_TURNS, repairOwed, repairRowOf, saidTextOf, settleStructuredYield } from '../structuredResult.js'
import type { ToolPermissionContext } from '../../kit/tool.js'
import type { CrewmateRun } from './watch.js'

export type RepairLedger = { turns: number; finalTurn?: RepairFinalTurn }

export function strictToolField(contract: StructuredContract | undefined): { strictTool?: { name: string; schema: unknown } } {
  return contract === undefined ? {} : { strictTool: { name: STRUCTURED_OUTPUT_TOOL_NAME, schema: contract.schema } }
}

function seatHoldsWait(agentId: AgentId): boolean {
  return swarmStore(false)?.seats().find(seat => seat.agent === agentId)?.wait !== undefined
}

export function followUpRowOf(args: {
  agentId: AgentId
  lastAssistant: Message | undefined
  retriedRefusals: Set<string>
  model: string
  contract: StructuredContract | undefined
  runRows: readonly Message[]
  swarm: boolean
  run: CrewmateRun
  repair: RepairLedger
}): UserMessage | null {
  const { agentId, contract, run, repair } = args
  const retry = refusalRetryRowOf(args.lastAssistant, args.retriedRefusals, args.model)
  if (retry !== null) {
    logForDebugging(`runAgent: ${agentId} ended on a refused ${retry.refusalClass} — one retry from its transcript`)
    args.retriedRefusals.add(retry.refusalClass)
    return retry.row
  }
  if (contract === undefined) return null
  const owed = repairOwed({ contract, rows: args.runRows, parked: args.swarm && seatHoldsWait(agentId) })
  if (owed === null) return null
  repair.turns = owed.repairTurns + 1
  if (repair.turns >= REPAIR_TURNS) {
    repair.finalTurn = { forced: false, why: 'the turn ended before its request was sent' }
    run.forcedTool = {
      name: STRUCTURED_OUTPUT_TOOL_NAME,
      settled: verdict => {
        repair.finalTurn = verdict.forced ? { forced: true } : { forced: false, why: verdict.why }
      },
    }
  }
  logForDebugging(`runAgent: ${agentId} ended with a ${owed.status} ${STRUCTURED_OUTPUT_TOOL_NAME} — repair turn ${repair.turns} of ${REPAIR_TURNS}`)
  return repairRowOf(owed, contract.mode)
}

export async function publishCrewmateResult(args: {
  agentId: AgentId
  agentType: string
  model: string
  contract: StructuredContract | undefined
  runRows: readonly Message[]
  repair: RepairLedger
  ended: RunEnd
  permission: ToolPermissionContext
}): Promise<void> {
  const { agentId, contract, repair } = args
  const settled = settleStructuredYield(args.runRows)
  const payloads = await settleObservedPayloads(agentId, { text: saidTextOf(args.runRows, contract), permission: args.permission })
  const settledAt = new Date().toISOString()
  try {
    const accepted = settled.status === 'valid' || settled.status === 'repaired'
    const kept = accepted ? null : await acceptedOutcomeOf(agentId)
    await writeCrewmateResultFile(agentId, {
      schema: 1,
      agentId,
      agentType: args.agentType,
      ...(kept ?? {
        status: settled.status,
        ...(settled.data !== undefined ? { data: settled.data } : {}),
        ...(settled.issues !== undefined ? { issues: settled.issues } : {}),
        ...(accepted ? { acceptedAt: settledAt } : {}),
      }),
      ...(contract !== undefined ? { contract: { source: contract.source, mode: contract.mode } } : {}),
      road: { route: routeOfModel(args.model), model: args.model, ...(contract !== undefined ? strictArgumentsOf(routeOfModel(args.model), { model: args.model, schema: contract.schema }) : { strictArguments: false }) },
      repair: { turns: repair.turns, ...(repair.finalTurn !== undefined ? { finalTurn: repair.finalTurn } : {}) },
      run: { ended: args.ended, yielded: settled.status, ...(kept !== null && settled.issues !== undefined ? { issues: settled.issues } : {}) },
      payloads,
      settledAt,
    })
  } catch (error) {
    logForDebugging(`runAgent: the result file of crewmate ${agentId} could not be written: ${errorMessage(error)}`, { level: 'error' })
  }
}

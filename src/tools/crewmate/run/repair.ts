import type { Message, UserMessage } from '../../../engine/message-shapes/message.js'
import type { AgentId } from '../../../sessions/transcripts/ids.js'
import { swarmStore } from '../../../crew/board/seam.js'
import { settleObservedPayloads } from '../../../crew/agent-results/observe.js'
import { routeOfModel, strictArgumentsOf, type StrictToolAsk } from '../../../models/roads/toolRules.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../kit/names/structuredOutput.js'
import type { StructuredContract } from '../../structured-output/contract.js'
import { refusalRetryRowOf } from '../refusalRetry.js'
import { acceptedOutcomeOf, readCrewmateResultFile, writeCrewmateResultFile, type CrewmateResultFile, type RepairFinalTurn, type RunEnd } from '../resultFile.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { REPAIR_TURNS, repairOwed, repairRowOf, reportStands, saidTextOf, settleStructuredYield } from '../structuredResult.js'
import type { ToolPermissionContext, ToolUseContext } from '../../kit/tool.js'
import type { CrewmateRun } from './watch.js'

export type RepairLedger = { turns: number; finalTurn?: RepairFinalTurn }

export async function strictToolField(agentId: AgentId, model: string, contract: StructuredContract | undefined): Promise<{ strictTool?: StrictToolAsk }> {
  if (contract === undefined) return {}
  const before = (await readCrewmateResultFile(agentId).catch(passedOverAs(null)))?.road
  const held = before !== undefined && before.route === 'anthropic' && before.model === model && before.strict !== undefined
  return {
    strictTool: {
      name: STRUCTURED_OUTPUT_TOOL_NAME,
      schema: contract.schema,
      ...(held ? { held: { model, strict: before.strictArguments, ...(before.unconstrainedWhy !== undefined ? { why: before.unconstrainedWhy } : {}) }, accepted: before.strict!.accepted === true } : {}),
    },
  }
}

function roadOf(launched: string, contract: StructuredContract | undefined, asked: StrictToolAsk | undefined, answeredOn: string | undefined): CrewmateResultFile['road'] {
  const model = answeredOn ?? launched
  const route = routeOfModel(model)
  if (contract === undefined) return { route, model, strictArguments: false }
  if (route !== 'anthropic' || asked === undefined) return { route, model, ...strictArgumentsOf(route, { model, schema: contract.schema }) }
  const held = asked.held?.model === model ? asked.held : undefined
  return {
    route,
    model,
    ...(held === undefined ? strictArgumentsOf(route, { model, schema: contract.schema }) : { strictArguments: held.strict, ...(held.why !== undefined ? { unconstrainedWhy: held.why } : {}) }),
    strict: { flagged: asked.sent?.flagged ?? 0, plain: asked.sent?.plain ?? 0, accepted: asked.accepted === true, ...(asked.resend !== undefined ? { resend: asked.resend } : {}) },
  }
}

function seatHoldsWait(agentId: AgentId): boolean {
  return swarmStore(false)?.seats().find(seat => seat.agent === agentId)?.wait !== undefined
}

function repairOwedTo(args: { agentId: AgentId; contract: StructuredContract; rows: readonly Message[]; swarm: boolean }): ReturnType<typeof repairOwed> {
  return repairOwed({ contract: args.contract, rows: args.rows, parked: args.swarm && seatHoldsWait(args.agentId) })
}

export function repairAskOwed(args: { agentId: AgentId; rows: readonly Message[]; retriedRefusals: ReadonlySet<string>; model: string; contract: StructuredContract | undefined; swarm: boolean }): boolean {
  const { contract } = args
  if (contract === undefined) return false
  const lastAssistant = args.rows.findLast(row => row.type === 'assistant')
  return refusalRetryRowOf(lastAssistant, args.retriedRefusals, args.model) === null && repairOwedTo({ agentId: args.agentId, contract, rows: args.rows, swarm: args.swarm }) !== null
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
  const owed = repairOwedTo({ agentId, contract, rows: args.runRows, swarm: args.swarm })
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
  return repairRowOf(owed, contract, reportStands(args.runRows, contract, args.model))
}

export function citingPermissionOf(helper: ToolUseContext | undefined, launcher: ToolUseContext): ToolPermissionContext {
  return (helper ?? launcher).getAppState().toolPermissionContext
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
  strictTool: StrictToolAsk | undefined
  engineOf: (row: Message) => string | undefined
}): Promise<void> {
  const { agentId, contract, repair } = args
  const settled = settleStructuredYield(args.runRows)
  const answering = settled.answeredIn ?? args.runRows.findLast(row => row.type === 'assistant')
  const payloads = await settleObservedPayloads(agentId, { text: saidTextOf(args.runRows, contract, args.model), permission: args.permission })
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
      road: roadOf(args.model, contract, args.strictTool, answering === undefined ? undefined : args.engineOf(answering)),
      repair: { turns: repair.turns, ...(repair.finalTurn !== undefined ? { finalTurn: repair.finalTurn } : {}) },
      run: { ended: args.ended, yielded: settled.status, ...(kept !== null && settled.issues !== undefined ? { issues: settled.issues } : {}) },
      payloads,
      settledAt,
    })
  } catch (error) {
    logForDebugging(`runAgent: the result file of crewmate ${agentId} could not be written: ${errorMessage(error)}`, { level: 'error' })
  }
}

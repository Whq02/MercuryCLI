import type { SchemaMode } from '../../crew/agents/agentDefinition.js'
import type { ContractSource, ResultStatus } from '../structured-output/contract.js'

export type RepairFinalTurn = { forced: true } | { forced: false; why: string }

export type CrewmateResultFile = {
  schema: 1
  agentId: string
  agentType: string
  status: ResultStatus
  data?: unknown
  issues?: string
  contract: { source: ContractSource; mode: SchemaMode }
  road: { route: string; model: string; strictArguments: boolean; unconstrainedWhy?: string }
  repair: { turns: number; finalTurn?: RepairFinalTurn }
  settledAt: string
}

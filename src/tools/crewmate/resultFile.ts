import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SchemaMode } from '../../crew/agents/agentDefinition.js'
import type { CrewPayload } from '../../crew/payloads/contracts.js'
import { isFsInaccessible } from '../../platform/errors/errors.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { durableAtomicPublish } from '../../platform/substrate/durablePublish.js'
import type { AgentId } from '../../sessions/transcripts/ids.js'
import { getCrewmateTranscriptPath } from '../../sessions/transcripts/paths.js'
import type { ContractSource, ResultStatus } from '../structured-output/contract.js'
import type { StrictToolAsk } from '../../models/roads/toolRules.js'

export type RepairFinalTurn = { forced: true } | { forced: false; why: string }

export type RunEnd = 'completed' | 'stopped' | 'failed'

export type CrewmateResultFile = {
  schema: 1
  agentId: string
  agentType: string
  status: ResultStatus
  data?: unknown
  issues?: string
  acceptedAt?: string
  contract?: { source: ContractSource; mode: SchemaMode }
  road: { route: string; model: string; strictArguments: boolean; unconstrainedWhy?: string; strict?: { flagged: number; plain: number; accepted: boolean; resend?: NonNullable<StrictToolAsk['resend']> } }
  repair: { turns: number; finalTurn?: RepairFinalTurn }
  run: { ended: RunEnd; yielded: ResultStatus; issues?: string }
  payloads: CrewPayload[]
  settledAt: string
}

const STATUSES: readonly ResultStatus[] = ['valid', 'repaired', 'missing', 'invalid']

function crewmateResultFilePath(agentId: AgentId): string {
  return join(dirname(getCrewmateTranscriptPath(agentId)), `${agentId}.json`)
}

export async function writeCrewmateResultFile(agentId: AgentId, file: CrewmateResultFile): Promise<void> {
  await durableAtomicPublish(crewmateResultFilePath(agentId), JSON.stringify(file))
}

export async function readCrewmateResultFile(agentId: AgentId): Promise<CrewmateResultFile | null> {
  let content: string
  try {
    content = await readFile(crewmateResultFilePath(agentId), 'utf-8')
  } catch (error) {
    if (isFsInaccessible(error)) return null
    throw error
  }
  const parsed: unknown = JSON.parse(content)
  if (!isRecord(parsed) || parsed.schema !== 1 || !STATUSES.includes(parsed.status as ResultStatus)) return null
  return parsed as CrewmateResultFile
}

type AcceptedOutcome = Required<Pick<CrewmateResultFile, 'status' | 'acceptedAt'>> & Pick<CrewmateResultFile, 'data'>

export async function acceptedOutcomeOf(agentId: AgentId): Promise<AcceptedOutcome | null> {
  const file = await readCrewmateResultFile(agentId).catch(passedOverAs(null))
  if (file === null || (file.status !== 'valid' && file.status !== 'repaired')) return null
  return { status: file.status, data: file.data, acceptedAt: file.acceptedAt ?? file.settledAt }
}

export async function amendCrewmateResultPayloads(agentId: AgentId, payloads: CrewPayload[]): Promise<void> {
  const file = await readCrewmateResultFile(agentId)
  if (file !== null) await writeCrewmateResultFile(agentId, { ...file, payloads })
}

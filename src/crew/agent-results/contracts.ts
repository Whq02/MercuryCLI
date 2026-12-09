import type { CrewPayload } from '../payloads/contracts.js'

export const CREWMATE_ENVELOPE_VERSION = 2

type CheckState = 'requested' | 'observed' | 'stale' | 'failed' | 'skipped' | 'unknown'

export interface EnvelopeCheck {
  name: string
  state: CheckState
  origin: 'observed' | 'declared'
  detail?: string
  record?: string
}

export interface DeclaredOutcome {
  summary?: string
  findings?: readonly string[]
  unresolved?: readonly string[]
  checks?: readonly string[]
  recommendedNextAction?: string
}

export interface CrewmateResultEnvelope {
  version: typeof CREWMATE_ENVELOPE_VERSION
  agentId: string
  agentType?: string
  status: 'completed' | 'failed' | 'stopped' | 'paused'
  summary: string
  findings: string[]
  findingsOmitted?: number
  changedPaths: string[]
  failedAttempts: number
  checks: EnvelopeCheck[]
  unresolved: string[]
  unresolvedOmitted?: number
  recommendedNextAction?: string
  usage?: { totalTokens?: number; toolUseCount?: number; durationMs?: number }
  fullOutputRef: string
  evidenceRefs?: string[]
  payloads: CrewPayload[]
}

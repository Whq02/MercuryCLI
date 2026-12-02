import { isRecord } from '../../platform/primitives/isRecord.js'
import { conformEnumCase } from './enumCase.js'

export type CrewmateOutcome = {
  outcome: 'done' | 'partial' | 'blocked'
  summary: string
  findings: string[]
  unresolved: string[]
  checks: string[]
  recommendedNextAction: string
}

export const CREWMATE_OUTCOME_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    outcome: {
      type: 'string',
      enum: ['done', 'partial', 'blocked'],
      description: 'done: the assignment is complete. partial: part of it is. blocked: it could not proceed.',
    },
    summary: { type: 'string', description: 'One paragraph: what was done and what was found.' },
    findings: {
      type: 'array',
      items: { type: 'string' },
      description: 'Facts established, one per entry, each with its path, line or command.',
    },
    unresolved: {
      type: 'array',
      items: { type: 'string' },
      description: 'What remains open, one per entry; empty when nothing does.',
    },
    checks: {
      type: 'array',
      items: { type: 'string' },
      description: 'The verification commands actually run, one per entry; empty when none ran.',
    },
    recommendedNextAction: {
      type: 'string',
      description: 'The one next step for the caller; an empty string when there is none.',
    },
  },
  required: ['outcome', 'summary', 'findings', 'unresolved', 'checks', 'recommendedNextAction'],
}

const OUTCOMES: readonly string[] = ['done', 'partial', 'blocked']
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

function isCrewmateOutcome(value: unknown): value is CrewmateOutcome {
  return (
    isRecord(value) &&
    typeof value.outcome === 'string' &&
    OUTCOMES.includes(value.outcome) &&
    typeof value.summary === 'string' &&
    strings(value.findings) &&
    strings(value.unresolved) &&
    strings(value.checks) &&
    typeof value.recommendedNextAction === 'string'
  )
}

export function crewmateOutcomeOf(value: unknown): CrewmateOutcome | undefined {
  const conformed = conformEnumCase(CREWMATE_OUTCOME_SCHEMA, value)
  return isCrewmateOutcome(conformed) ? conformed : undefined
}

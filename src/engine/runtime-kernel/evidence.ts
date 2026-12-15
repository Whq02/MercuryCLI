
import type { OwnerKey } from '../run-owner/ownerKey.js'

export const EVIDENCE_CONTRACT_VERSION = 1

const EVIDENCE_KINDS = [
  'change',
  'check',
  'diagnostic',
  'execution',
  'artifact',
  'observation',
] as const

export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]

const EVIDENCE_ORIGINS = ['observed', 'derived', 'declared'] as const

export type EvidenceOrigin = (typeof EVIDENCE_ORIGINS)[number]

const EVIDENCE_STATES = ['present', 'expired', 'unavailable', 'superseded'] as const

type EvidenceState = (typeof EVIDENCE_STATES)[number]

export interface EvidenceRecord {
  version: typeof EVIDENCE_CONTRACT_VERSION
  id: string
  owner: OwnerKey
  kind: EvidenceKind
  origin: EvidenceOrigin
  claim: string
  state: EvidenceState
  observedAt: number
  refs: string[]
  details?: Record<string, unknown>
}


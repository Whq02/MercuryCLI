
import { join } from 'node:path'
import { getMercuryHome, isEnvDefinedFalsy } from '../../../platform/environment/envUtils.js'
import type { LineEndingType } from '../../../platform/files/syncFileRead.js'
import type { BoundedDiff } from './diffBudget.js'
import { changeTransactionEnabled } from './contracts.js'
import { editHunksEnabled, type EditHunkInput, type HunkSpan } from './hunks.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'

export const CHANGESET_CONTRACT_VERSION = 1

export function changeSetEnabled(): boolean {
  return (
    changeTransactionEnabled() &&
    editHunksEnabled() &&
    !isEnvDefinedFalsy(flagEnv('MERCURY_CHANGESET'))
  )
}

function changeSetHomeDir(): string {
  return join(getMercuryHome(), 'changesets')
}

export function changeSetJournalDir(): string {
  return join(changeSetHomeDir(), 'journal')
}

export function changeSetBundleRoot(): string {
  return join(changeSetHomeDir(), 'bundles')
}


export const CHANGESET_BOUNDS = {
  maxFiles: 32,
  maxHunksPerFile: 32,
  maxHunksTotal: 128,
  maxStagedBytes: 4_000_000,
  maxDiffLines: 240,
  planRing: 16,
  planTtlMs: 30 * 60_000,
  bundleKeepTerminal: 8,
} as const


export interface ChangeSetMemberEdit {
  old_string: string
  new_string: string
  replace_all?: boolean
}

export type ExactEditOutcome =
  | { ok: true; actual: string; replacement: string }
  | { ok: false; message: string }

export type MatchedEdit = { actual: string; replaceAll: boolean }

export type ChangeSetMemberInput =
  | { op: 'create'; file_path: string; content: string }
  | ExistingMember

interface ExistingMember {
  file_path: string
  expected_anchor?: string
  relocated?: boolean
  hunks?: EditHunkInput[]
  edits?: ChangeSetMemberEdit[]
  op?: 'edit' | 'delete' | 'move'
  new_path?: string
}


export interface ChangeSetTargetPlan {
  requestedPath: string
  canonicalPath: string
  expectedAnchor: string | null
  observedAnchor: string | null
  landedAnchor: string | null
  originalDigest: string
  plannedDigest: string
  originalByteLength: number
  plannedByteLength: number
  encoding: BufferEncoding
  lineEndings: LineEndingType
  finalNewline: boolean
  mode: number
  hunkSpans: HunkSpan[]
  plannedContent: string
  diskContent?: string
  diff: BoundedDiff
  changed: boolean
  fileOp?: 'create' | 'delete' | 'move'
  newPath?: string
  staleRecovery?: string
}

export interface ChangeSetTargetBytes {
  canonicalPath: string
  originalBytes: Buffer
  plannedBytes: Buffer
}


export type ChangeSetPlanState =
  | 'prepared'
  | 'applied'
  | 'no-change'
  | 'stale'
  | 'failed'
  | 'indeterminate'
  | 'discarded'
  | 'expired'
  | 'cancelled'
  | 'recovered'

export interface ChangeSetPlan {
  version: typeof CHANGESET_CONTRACT_VERSION
  id: string
  digest: string
  ownerKey: string
  createdAt: number
  expiresAt: number
  state: ChangeSetPlanState
  targets: ChangeSetTargetPlan[]
  changedPaths: string[]
  noChangePaths: string[]
  totalHunks: number
  note?: string
  appliedAt?: number
  operationId?: string
}


type ChangeSetRefusalCode =
  | 'schema'
  | 'bounds'
  | 'duplicate-path'
  | 'missing'
  | 'directory'
  | 'notebook'
  | 'binary'
  | 'encoding'
  | 'not-read'
  | 'stale-anchor'
  | 'malformed-anchor'
  | 'hunks'
  | 'edits'
  | 'destination'
  | 'scope'
  | 'denied'
  | 'absent'
  | 'expired'
  | 'discarded'
  | 'already-applied'
  | 'foreign-owner'
  | 'stale-plan'
  | 'cancelled'
  | 'in-flight'
  | 'io'

export interface ChangeSetMemberFailure {
  path: string
  code: ChangeSetRefusalCode
  message: string
}

export interface ChangeSetRefusal {
  ok: false
  code: ChangeSetRefusalCode
  message: string
  failures?: ChangeSetMemberFailure[]
  recovery: string
}

interface ChangeSetPlanned {
  ok: true
  plan: ChangeSetPlan
  bytes: Map<string, ChangeSetTargetBytes>
}

export type ChangeSetPlanResult = ChangeSetPlanned | ChangeSetRefusal

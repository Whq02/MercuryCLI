import type { TxContribution } from '../../integrations/ide/ideTransaction.js'
import type { CombinedRun } from './combined.js'
import { basename } from 'node:path'
import type { LeaseHolder } from '../leases/door.js'
import type { MergeVerdictFact } from '../payloads/observed.js'
import type { ObservedPayload } from '../payloads/contracts.js'

const FOLD_STEPS = [
  'fold-enqueue',
  'fold-capture',
  'fold-merge',
  'fold-stage',
  'fold-verify',
  'fold-sync',
  'fold-index',
  'fold-cas',
  'fold-unlock',
  'fold-cleanup',
  'fold-settle',
  'fold-restore',
  'fold-recover',
] as const

export type FoldStep = (typeof FOLD_STEPS)[number]
export type FoldVerdict = ObservedPayload<'merge_verdict'>
export type FoldFacts = Omit<MergeVerdictFact, 'record'>
export type FoldReason = NonNullable<FoldFacts['reason']>
export type FoldStage = NonNullable<FoldFacts['stage']>
export type FoldVerification = FoldFacts['verification']

const LANE_BRANCH_PREFIX = 'mercury/lane/'
export const FOLD_STORE_FOLDER = 'mercury-fold'
export const FOLD_STORE_FILE = 'queue.sqlite'
export const DEFAULT_VERIFY_LIMIT_MS = 30 * 60 * 1000
export const FOREIGN_RECORD_WORDS = "This queue row names a worktree, file or commit that is not this repository's own, so nothing it names was touched; it is set aside."

export type FoldRequest = {
  worktreePath: string
  target?: string
  verifyCmd?: string
  verifyTimeoutMs?: number
  leases?: readonly string[]
  autoReconcile?: boolean
  batchSize?: number
  name?: string
  again?: string
}

export type FoldWaiting = {
  laneId: string
  position: number
  ahead: Array<{ laneId: string; step: string; ownerPid: number; forMs: number }>
}

export type ReconcileConflict = { path: string; regions: Array<{ startLine: number; endLine: number }>; lane?: string[]; target?: string[] }

export type ReconcileRequest = {
  laneId: string
  worktreePath: string
  target: string
  paths: string[]
  failure?: string
  conflicts: ReconcileConflict[]
  verifyCmd?: string
}

type StructuralFile = { path: string; base: string | null; ours: string | null; theirs: string | null }
type StructuralAnswer = { outcome: 'PROVEN' | 'VERIFIED'; blob: string }

export type LeaseDoor = {
  holder?: LeaseHolder
  outside(root: string, leases: readonly string[], paths: readonly string[]): string[]
  heldElsewhere(root: string, paths: readonly string[], holder?: LeaseHolder): { unowned: boolean; paths: string[]; words: string; holders?: string[] } | null
  handOver(root: string, paths: readonly string[]): Promise<(() => Promise<void>) | void>
  settle(root: string): Promise<void>
}

type LaneDiagnosed = { errors: ReadonlyArray<{ path: string }>; checked: readonly string[]; unchecked: readonly string[] }

export type CombinedTest = { dir: string; path: string; framework?: string; between?: number }
export type ImportLink = { chain: readonly string[]; named?: string }
export type Reached = { file: string; links: ReadonlyArray<readonly ImportLink[]> }
export type CombinedDiscovery = {
  reach(root: string, sets: readonly (readonly string[])[]): Promise<{ files: readonly Reached[]; limits: readonly string[] }>
  tests(root: string, related: readonly string[], paired: readonly string[]): Promise<readonly CombinedTest[]>
}

export type FoldPorts = {
  recordRoot?: string
  members?: TxContribution[]
  beforeCombined?: () => Promise<TxContribution[]>
  checked?: (result: FoldVerification) => void
  runChecks?: CombinedRun
  discovery?: CombinedDiscovery
  onWaiting?: (waiting: FoldWaiting) => void
  reconcile?: (request: ReconcileRequest) => Promise<void>
  structuralMerge?: (file: StructuralFile) => Promise<StructuralAnswer | null>
  diagnostics?: (asked: { worktreePath: string; paths: string[] }) => Promise<LaneDiagnosed | null>
  leases?: LeaseDoor
  signal?: AbortSignal | undefined
}

export type QueueRow = {
  seq: number
  laneId: string
  state: 'queued' | 'running' | 'settled'
  step: string
  ownerPid: number
  enqueuedAt: number
  startedAt: number | null
  settledAt: number | null
  verdict: FoldVerdict | null
}

export function laneBranchOf(laneId: string): string {
  return `${LANE_BRANCH_PREFIX}${laneId}`
}

export function laneIdOf(worktreePath: string): string {
  return basename(worktreePath)
}

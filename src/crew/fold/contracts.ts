import type { MergeVerdictFact } from '../payloads/observed.js'
import type { ObservedPayload } from '../payloads/contracts.js'

export const FOLD_STEPS = [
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

export const LANE_BRANCH_PREFIX = 'mercury/lane/'
export const DEFAULT_VERIFY_LIMIT_MS = 30 * 60 * 1000

export type FoldRequest = {
  worktreePath: string
  target?: string
  verifyCmd?: string
  verifyTimeoutMs?: number
  leases?: readonly string[]
  autoReconcile?: boolean
  batchSize?: number
  name?: string
}

export type FoldWaiting = {
  laneId: string
  position: number
  ahead: Array<{ laneId: string; step: string; ownerPid: number; forMs: number }>
}

export type ReconcileRequest = {
  laneId: string
  worktreePath: string
  target: string
  paths: string[]
  verifyCmd?: string
}

export type StructuralFile = { path: string; base: string | null; ours: string | null; theirs: string | null }
export type StructuralAnswer = { outcome: 'PROVEN' | 'VERIFIED'; blob: string }

export type LeaseDoor = {
  outside(root: string, leases: readonly string[], paths: readonly string[]): string[]
  heldElsewhere(root: string, paths: readonly string[]): { unowned: boolean; paths: string[]; words: string } | null
  handOver(root: string, paths: readonly string[]): Promise<void>
  settle(root: string): Promise<void>
}

export type FoldPorts = {
  onWaiting?: (waiting: FoldWaiting) => void
  reconcile?: (request: ReconcileRequest) => Promise<void>
  structuralMerge?: (file: StructuralFile) => Promise<StructuralAnswer | null>
  diagnostics?: (request: { worktreePath: string; paths: string[] }) => Promise<number | null>
  leases?: LeaseDoor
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

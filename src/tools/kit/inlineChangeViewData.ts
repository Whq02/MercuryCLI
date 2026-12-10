import type { StructuredPatchHunk } from 'diff'

export interface InlineChangeViewData {
  state:
    | 'proposed'
    | 'applied'
    | 'prepared'
    | 'no-change'
    | 'stale'
    | 'failed'
    | 'indeterminate'
    | 'recovered'
    | 'discarded'
    | 'expired'
  action: string
  files: {
    file: string
    hunks: StructuredPatchHunk[]
    omittedHunks?: number
    changedLines: number
    added?: number
    removed?: number
  }[]
  matchCount?: number
  diagnostics?: { planned: number } | { clean: number; failed: number }
  refs: string[]
  noChangePaths?: string[]
  hunkCount?: number
  planMeta?: { id: string; digest12: string; ageMs: number; expiresInMs?: number }
  nextAction?: string
}

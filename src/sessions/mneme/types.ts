export interface LedgerEngine {
  model: string
  at: string
}

interface LedgerHandoff {
  text: string
  at: string
  workedAfter?: true
}

export interface LedgerEntry {
  ordinal: number
  sessionId: string
  startedAt: string
  endedAt: string | null
  askedAt?: string | null
  engines: LedgerEngine[]
  rulings: string[]
  retained: string[]
  corrected: string[]
  files: string[]
  outcome: string | null
  handoff: LedgerHandoff | null
  pid?: number
  pidAt?: string
}

export interface LiveSession {
  sessionId: string
  startedAt: string
}

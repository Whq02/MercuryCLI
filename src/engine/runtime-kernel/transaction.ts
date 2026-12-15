
import type { OwnerKey } from '../run-owner/ownerKey.js'

export const TRANSACTION_CONTRACT_VERSION = 1

export const TRANSACTION_STATES = [
  'created',
  'prepared',
  'proposed',
  'authorised',
  'applying',
  'applied',
  'checking',
  'verified',
  'settled',
  'failed',
  'cancelled',
  'stale',
] as const

export type TransactionState = (typeof TRANSACTION_STATES)[number]

const TERMINAL_TRANSACTION_STATES: readonly TransactionState[] = [
  'settled',
  'failed',
  'cancelled',
  'stale',
]

export function isTerminalTransactionState(state: TransactionState): boolean {
  return TERMINAL_TRANSACTION_STATES.includes(state)
}

export interface TransactionFailure {
  code: string
  message: string
  recoverable: boolean
}

export interface TransactionRecord {
  version: typeof TRANSACTION_CONTRACT_VERSION
  id: string
  owner: OwnerKey
  kind: string
  state: TransactionState
  createdAt: number
  updatedAt: number
  inputRefs: string[]
  expectedVersions: string[]
  executionRef?: string
  effectRef?: string
  evidenceRefs: string[]
  resultRefs: string[]
  failure?: TransactionFailure
}

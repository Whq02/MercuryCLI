import { MENTION_DROPPED_CODE, PARTIAL_ROW_TYPES, ROW_TYPES, ROWS_SCHEMA, type NoticeRow, type OutcomeRow, type StepRow, type TurnRow } from './vocabulary.js'

export type LooseRow = { type: string; seq?: number; session_id?: string; turn?: number; parent_call_id?: string; [key: string]: unknown }

export class RowSchemaMismatch extends Error {
  constructor(readonly rowType: string, readonly schema: unknown) {
    super(`${rowType} row schema ${String(schema)} is not supported; expected ${ROWS_SCHEMA}`)
    this.name = 'RowSchemaMismatch'
  }
}
const ROW_TYPE_SET: ReadonlySet<string> = new Set([...ROW_TYPES, ...PARTIAL_ROW_TYPES])

export function rowOf(value: unknown): LooseRow | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.jsonrpc === '2.0') {
    if (record.method !== 'row') return null
    return rowOf(record.params)
  }
  if (typeof record.type !== 'string') return null
  if ((record.type === 'session' || record.type === 'outcome') && record.schema !== ROWS_SCHEMA) throw new RowSchemaMismatch(record.type, record.schema)
  if (!ROW_TYPE_SET.has(record.type)) return null
  return record as LooseRow
}

export const isOutcome = (row: LooseRow | { type?: string; method?: unknown } | null | undefined): row is OutcomeRow & LooseRow => row?.type === 'outcome'
export const turnOpened = (row: LooseRow | null | undefined): row is TurnRow & LooseRow => row?.type === 'turn' && row.state === 'started'
export const turnWaiting = (row: LooseRow | null | undefined): row is TurnRow & LooseRow => row?.type === 'turn' && row.state === 'waiting'
export const mainThreadStep = (row: LooseRow | null | undefined): row is StepRow & LooseRow => row?.type === 'step' && row.parent_call_id === undefined
export const mentionDropped = (row: LooseRow | null | undefined): row is NoticeRow & LooseRow => row?.type === 'notice' && row.code === MENTION_DROPPED_CODE

export function outcomeErrorText(row: OutcomeRow | LooseRow): string | undefined {
  const error = (row as { error?: { message?: unknown } }).error
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message
  return undefined
}

export function outcomeFailed(row: OutcomeRow | LooseRow): boolean {
  return (row as { status?: unknown }).status !== 'completed'
}

import { agyOwnsTranscript } from '../../models/catalogue/utilityModel.js'
import { getLastCacheSafeParams } from '../../crew/agents/forkedAgent.js'
import { isUnattendedRun } from '../../engine/posture/runtimePosture.js'
import type { NonNullableUsage } from '../../engine/request-parts/emptyUsage.js'
import { askForHandoff, handoffAsked, handoffNotice, inThousands, type AskRunner } from './handoffAsk.js'
import { ledgerEntryOf } from './ledger.js'
import { lineageJoined, openLineageSession } from './lineageSession.js'

export const HANDOFF_EXIT_BUDGET_MS = 20_000
export const HANDOFF_EXIT_NOTICE = 'writing the handoff for the next session… (ctrl-c skips)'

export type ExitNoteOutcome = 'stored' | 'skipped' | 'none'

let keptChars: number | null = null

export function exitNoteCharsKept(): number | null {
  return keptChars
}

export function exitFarewell(farewell: string, note: ExitNoteOutcome | 'writing', chars: number | null | undefined): string {
  const [first, ...rest] = farewell.split('. ')
  const then = rest.length > 0 ? ` ${rest.join('. ')}` : ''
  if (note === 'writing') return `${first}, and its note for the next session is being written.${then}`
  if (note !== 'stored' || chars === null || chars === undefined) return farewell
  return `${first}, note kept (${inThousands(chars)} characters).${then}`
}

function exitHandoffInput() {
  if (!lineageJoined() || isUnattendedRun()) return null
  const session = openLineageSession()
  if (session === null || agyOwnsTranscript(session.engine) || handoffAsked(session.sessionId)) return null
  const entry = ledgerEntryOf(session.projectKey, session.sessionId)
  if (entry === null || entry.handoff !== null) return null
  const cacheSafeParams = getLastCacheSafeParams(session)
  return cacheSafeParams === null ? null : { cacheSafeParams, sessionId: session.sessionId, localExit: session.engine.startsWith('local/') || session.engine.startsWith('compat/') }
}

export function exitNoteDue(): boolean {
  return exitHandoffInput() !== null
}

export async function leaveNoteBeforeExit(opts: { signal?: AbortSignal; budgetMs?: number; run?: AskRunner; onNotice?: (text: string) => void; onUsage?: (usage: NonNullableUsage) => void } = {}): Promise<ExitNoteOutcome> {
  const input = exitHandoffInput()
  if (input === null) return 'skipped'
  const note = await askForHandoff({
    ...input,
    signal: opts.signal,
    budgetMs: opts.budgetMs ?? HANDOFF_EXIT_BUDGET_MS,
    run: opts.run,
    onUsage: opts.onUsage,
  })
  if (note === null) return 'none'
  if (!note.stored) {
    const notice = handoffNotice(note)
    if (opts.onNotice) opts.onNotice(notice)
    else process.stderr.write(`${notice}\n`)
    return 'none'
  }
  keptChars = note.text.length
  return 'stored'
}

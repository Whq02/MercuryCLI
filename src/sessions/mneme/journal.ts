import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isSessionPersistenceDisabled } from '../../boot/process-state/processState.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import { journalSettingOn } from './journalSetting.js'
import { ledgerClock } from './ledger.js'
import { memoryOffRefusal } from './memorySwitch.js'
import { clearMnemeUnread, recordMnemeUnread } from './mnemeUnread.js'
import { isMnemeEnabled, mnemeProjectKey, projectRecordsDir } from './paths.js'
import { registerSessionCloseAsk, registerSessionCloser, type SessionCloseAsk, type SessionCloseContext } from './sessionClose.js'
import { JOURNAL_ENTRY_SHAPE, JOURNAL_TOOL_NAME } from '../../tools/journal/prompt.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export const JOURNAL_ENTRY_CAP = 4000
const JOURNAL_FILE = 'journal.md'

const ENTRY_MARK = /^## (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))$/

export interface JournalEntry {
  at: string
  text: string
}

export type JournalStageOutcome = { staged: true; chars: number; replaced: boolean } | { staged: false; reason: string }

export function journalEnabled(): boolean {
  if (!isMnemeEnabled()) return false
  return journalSettingOn(getInitialSettings())
}

export function journalOnEntryPage(): boolean {
  return journalEnabled() && getInitialSettings().memory?.journalOnEntryPage === true
}

export function journalPath(projectKey: string = mnemeProjectKey()): string {
  return join(projectRecordsDir(projectKey), 'journal', JOURNAL_FILE)
}

function shieldMarks(text: string): string {
  return text
    .split('\n')
    .map(line => (ENTRY_MARK.test(line) ? ` ${line}` : line))
    .join('\n')
}

export function serializeJournalEntry(entry: JournalEntry): string {
  return `## ${entry.at}\n\n${shieldMarks(entry.text.trim())}\n\n`
}

export function parseJournal(raw: string): JournalEntry[] {
  const out: JournalEntry[] = []
  let current: { at: string; lines: string[] } | null = null
  const flush = (): void => {
    if (current === null) return
    const text = current.lines.join('\n').trim()
    if (text !== '') out.push({ at: current.at, text })
    current = null
  }
  for (const line of raw.replaceAll('\r\n', '\n').split('\n')) {
    const mark = ENTRY_MARK.exec(line)
    if (mark) {
      flush()
      current = { at: mark[1]!, lines: [] }
      continue
    }
    if (current !== null) current.lines.push(line)
  }
  flush()
  return out
}

export function readJournal(projectKey: string = mnemeProjectKey()): JournalEntry[] {
  const path = journalPath(projectKey)
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (isENOENT(error)) clearMnemeUnread(path)
    else recordMnemeUnread(path, error)
    passedOver(error)
    return []
  }
  clearMnemeUnread(path)
  return parseJournal(raw)
}

export function lastJournalEntry(projectKey: string = mnemeProjectKey()): JournalEntry | null {
  let newest: JournalEntry | null = null
  for (const entry of readJournal(projectKey)) {
    if (newest === null || entry.at >= newest.at) newest = entry
  }
  return newest
}

export function appendJournalEntry(projectKey: string, text: string): JournalEntry | null {
  const body = text.trim()
  if (body === '') return null
  const entry: JournalEntry = { at: ledgerClock(), text: body }
  const path = journalPath(projectKey)
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, serializeJournalEntry(entry), 'utf8')
  return entry
}

const staged = new Map<string, string>()
let closerInstalled: (() => void) | null = null

const EPHEMERAL_JOURNAL_REFUSAL = 'this run is ephemeral (--ephemeral): nothing of it is kept, the journal included'

function journalStageRefusal(text: string): string | null {
  const memoryOff = memoryOffRefusal()
  if (memoryOff !== null) return memoryOff
  if (!journalEnabled()) return 'the session journal is off (memory.journal in /config)'
  if (isSessionPersistenceDisabled()) return EPHEMERAL_JOURNAL_REFUSAL
  const body = text.trim()
  if (body === '') return 'the entry is empty'
  if (body.length > JOURNAL_ENTRY_CAP) return `the entry is ${body.length} characters; the journal keeps an entry under ${JOURNAL_ENTRY_CAP} — say less`
  return null
}

export function stageJournalEntry(sessionId: string, text: string): JournalStageOutcome {
  const refusal = journalStageRefusal(text)
  if (refusal !== null) return { staged: false, reason: refusal }
  const body = text.trim()
  const replaced = staged.has(sessionId)
  staged.set(sessionId, body)
  installJournalCloser()
  return { staged: true, chars: body.length, replaced }
}

export function stagedJournalEntry(sessionId: string): string | null {
  return staged.get(sessionId) ?? null
}

async function journalCloser(ctx: SessionCloseContext): Promise<void> {
  const text = staged.get(ctx.sessionId)
  staged.delete(ctx.sessionId)
  if (text === undefined || !journalEnabled()) return
  try {
    appendJournalEntry(ctx.projectKey, text)
  } catch (error) {
    logForDebugging(`journal write failed for ${ctx.sessionId}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function installJournalCloser(): void {
  if (closerInstalled !== null) return
  closerInstalled = registerSessionCloser(journalCloser)
}

export const JOURNAL_ASK = `Before the session ends, write a brief entry into the journal with the ${JOURNAL_TOOL_NAME} tool: ${JOURNAL_ENTRY_SHAPE}`

export function journalAsk(sessionId: string): SessionCloseAsk | null {
  if (!journalEnabled() || isSessionPersistenceDisabled() || staged.has(sessionId)) return null
  return { line: JOURNAL_ASK, tools: [JOURNAL_TOOL_NAME] }
}

let askInstalled: (() => void) | null = null

export function installJournalAsk(): void {
  if (askInstalled !== null) return
  askInstalled = registerSessionCloseAsk(journalAsk)
}

export function _resetJournalForTesting(): void {
  staged.clear()
  if (closerInstalled !== null) closerInstalled()
  closerInstalled = null
  if (askInstalled !== null) askInstalled()
  askInstalled = null
}

installJournalAsk()

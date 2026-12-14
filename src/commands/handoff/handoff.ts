import { getIsNonInteractiveSession } from '../../boot/process-state/processState.js'
import { clearFocusedSession } from '../../daemon/switchboard/hopIntoSession.js'
import { getFocusedSessionConnector, hasFocusedSession } from '../../engine/connector/focusedConnector.js'
import { getMessagesAfterFoldBoundary } from '../../engine/messages/messages.js'
import { LOCAL_COMMAND_STDERR_TAG, LOCAL_COMMAND_STDOUT_TAG } from '../../engine/message-shapes/messageTags.js'
import { INTERRUPT_MESSAGE } from '../../engine/message-shapes/turnCut.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { withWorkingWords } from '../../screen/spinner/workingWords.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { askForHandoff, handoffNotice } from '../../sessions/mneme/handoffAsk.js'
import { ledgerEntryOf } from '../../sessions/mneme/ledger.js'
import { lineageJoined, noteHandoffKept, openLineageSession } from '../../sessions/mneme/lineageSession.js'
import { mnemeProjectKeyFor } from '../../sessions/mneme/paths.js'
import { reAppendSessionMetadata } from '../../sessions/transcripts/sessionListings.js'
import type { LocalCommandCall, LocalCommandResult } from '../catalogue/command.js'
import { conversationCacheSafeParams } from '../compact/compact.js'

const NOTE_WAIT_MS = 180_000
const TURN_END_WAIT_MS = 15_000
const WRITING_THE_NOTE = 'Writing a note for the next session'
const ENDS_THE_TURN = [`<${LOCAL_COMMAND_STDOUT_TAG}>`, `<${LOCAL_COMMAND_STDERR_TAG}>`, INTERRUPT_MESSAGE]
const said = (value: string): LocalCommandResult => ({ type: 'text', value })

const NO_RECORD = 'No note was kept: this session keeps no record of itself.'

const inTheSession: LocalCommandCall = async (_args, context) => {
  if (!lineageJoined()) return said(NO_RECORD)
  const cacheSafeParams = await conversationCacheSafeParams(getMessagesAfterFoldBoundary(context.messages), context)
  const session = openLineageSession()
  if (session === null) return said(NO_RECORD)
  if (ledgerEntryOf(session.projectKey, session.sessionId)?.askedAt === null) return said('No note was kept: nothing has been asked in this session yet.')
  const note = await askForHandoff({
    cacheSafeParams,
    sessionId: session.sessionId,
    signal: context.abortController.signal,
    localExit: session.engine.startsWith('local/') || session.engine.startsWith('compat/'),
  })
  if (context.abortController.signal.aborted) return said('No note was kept: stopped before it was written.')
  if (note?.stored !== true) return said(handoffNotice(note))
  noteHandoffKept()
  reAppendSessionMetadata()
  const forAScript = getIsNonInteractiveSession() && flagEnv('MERCURY_CONCOURSE_WORKER') !== '1'
  return said(forAScript ? note.text : handoffNotice(note))
}

const fromTheWindow = async (): Promise<LocalCommandResult> => {
  if (!hasFocusedSession()) return said('No note was kept: no session is open in this window.')
  const focused = getFocusedSessionConnector()
  if (focused.turnActive()) return said('this session is mid-turn — esc to interrupt it, then /handoff')
  const sessionId = focused.sessionId()
  const noteAt = (): string | undefined => ledgerEntryOf(mnemeProjectKeyFor(focused.workspace().projectRoot), sessionId)?.handoff?.at
  const before = noteAt()
  const rowsBefore = focused.records().length
  const sent = await focused.dispatchSlash('/handoff')
  if (sent.state === 'refused') return said(`No note was kept: ${sent.detail}`)
  const answered = (): true | undefined => {
    const since = JSON.stringify(focused.records().slice(rowsBefore))
    return ENDS_THE_TURN.some(mark => since.includes(mark)) ? true : undefined
  }
  await withWorkingWords(WRITING_THE_NOTE, async () => {
    await pollUntil(answered, 100, NOTE_WAIT_MS, () => false)
    await pollUntil(() => (focused.turnActive() ? undefined : true), 100, TURN_END_WAIT_MS, () => false)
  })
  if (!hasFocusedSession() || getFocusedSessionConnector() !== focused || noteAt() === before) return { type: 'skip' }
  const fresh = await clearFocusedSession()
  return fresh.ok ? { type: 'skip' } : said(`The note is kept. ${fresh.reason}`)
}

export const call: LocalCommandCall = (args, context) => (getIsNonInteractiveSession() ? inTheSession(args, context) : fromTheWindow())

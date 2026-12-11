import React, { useRef } from 'react'
import { useLoad } from '../../screen/effects/effects.js'
import { Box, Text, useInput } from '../../screen/themedRenderer.js'
import { exitNoteCharsKept, exitNoteDue, HANDOFF_EXIT_NOTICE, leaveNoteBeforeExit, type ExitNoteOutcome } from '../../sessions/mneme/exitHandoff.js'
import { getFocusedSessionConnector, hasFocusedSession } from '../../engine/connector/focusedConnector.js'
import { closeLocalTitleAsk } from '../../screen/concourse-model/sessionTitleMint.js'
import { FAINT } from '../../screen/theme/mercuryPalette.js'
import { startTimeout } from '../../platform/async/timers.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { leaveNoteToDaemon } from '../../daemon/control/ownedDaemon.js'

const HANDOFF_SKIP_GRACE_MS = 1_500
const HANDOFF_WAIT_AT_THE_SCREEN_MS = 2_000

export function noteAskedAtExit(): boolean {
  return hasFocusedSession() || exitNoteDue()
}

export type ExitNoteReceipt = { note: ExitNoteOutcome | 'writing'; noteChars?: number; detail?: string }

async function leaveNoteAtExit(signal: AbortSignal): Promise<ExitNoteReceipt> {
  closeLocalTitleAsk('the session is being left')
  if (!hasFocusedSession()) {
    const note = await leaveNoteBeforeExit({ signal })
    const kept = note === 'stored' ? exitNoteCharsKept() : null
    return { note, ...(kept === null ? {} : { noteChars: kept }) }
  }
  const left = getFocusedSessionConnector().leave({ signal })
  const receipt = await withDeadline(left, HANDOFF_WAIT_AT_THE_SCREEN_MS, () => null)
  if (receipt === null && !signal.aborted && leaveNoteToDaemon()) return { note: 'writing' }
  const settled = receipt ?? (await left)
  return {
    note: settled.note,
    ...(settled.noteChars === undefined ? {} : { noteChars: settled.noteChars }),
    ...(settled.detail === undefined ? {} : { detail: settled.detail }),
  }
}

export function ExitHandoff({ onSettled }: { onSettled: (receipt: ExitNoteReceipt) => void }): React.ReactNode {
  const controller = useRef(new AbortController())
  const settled = useRef(false)
  const settle = (receipt: ExitNoteReceipt): void => {
    if (settled.current) return
    settled.current = true
    onSettled(receipt)
  }
  useLoad(() => {
    leaveNoteAtExit(controller.current.signal).then(settle, () => settle({ note: 'none' }))
  }, [])
  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      controller.current.abort(new Error('the handoff was skipped by ctrl-c'))
      startTimeout(() => settle({ note: 'none' }), HANDOFF_SKIP_GRACE_MS)
    }
  })
  return (
    <Box>
      <Text color={FAINT}>{HANDOFF_EXIT_NOTICE}</Text>
    </Box>
  )
}

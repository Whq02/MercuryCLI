import { deliberateAnswerKey } from '../../permissions/cards/deliberateAnswerKey.js'
import * as React from 'react'
import { useCallback, useState } from 'react'
import { useLoad } from '../../screen/effects/effects.js'
import { AMBER, CRIMSON, FAINT, IVORY, SECOND, TEAL } from '../../screen/theme/mercuryPalette.js'
import { CommandCenter, SectionHeader } from '../../screen/widgets/components.js'
import { padTo, truncateToWidth } from '../../screen/theme/glyphs.js'
import { CursorCell } from '../../screen/widgets/LiveGlyphs.js'
import { CursorRow } from '../../screen/widgets/CursorRow.js'
import { useSessionAccent } from '../../screen/widgets/sessionAccent.js'
import { useTerminalSize } from '../../screen/fullscreen-layout/useTerminalSize.js'
import { useModalOrTerminalSize } from '../../screen/overlays/modalContext.js'
import { Box, Text, useInput } from '../../screen/themedRenderer.js'
import { usePopupListNavigation } from '../../screen/select/popup-list.js'
import { useOpenEventGate } from '../../screen/widgets/useOpenEventGate.js'
import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import {
  flushRun,
  getRunSnapshot,
  noteRunEvent,
  reconcileOnResume,
  subscribeRuns,
  syncDeliverablesFromTasks,
  syncVerification,
} from '../../engine/run/runCoordinator.js'
import {
  getBootRecovery,
  subscribeBootRecovery,
} from '../../platform/substrate/recoveryOrchestrator.js'
import { missionEnabled } from '../../sessions/mission/contracts.js'
import { buildMissionRow, gatherMissionView, type MissionRow } from '../../sessions/mission/projection.js'
import { getCwd } from '../../platform/files/cwd.js'
import { buildBootRecoveryRow, buildRunRows, type RunRow } from './runInspectorModel.js'


const TONE: Record<RunRow['tone'], string> = {
  ok: TEAL,
  warn: AMBER,
  fail: CRIMSON,
  neutral: SECOND,
  accent: IVORY,
}

const SECTION_W = 13

function MercuryRunInspector({ onClose }: { onClose: () => void }): React.ReactNode {
  const accent = useSessionAccent().accent
  const { columns, rows: terminalRows } = useModalOrTerminalSize(useTerminalSize())
  const owner = React.useMemo(() => processMainOwner(), [])
  const subscribeOwnerRuns = useCallback(
    (listener: () => void) =>
      subscribeRuns(changed => {
        if (changed === owner) listener()
      }),
    [owner],
  )
  const getOwnerRunSnapshot = useCallback(() => getRunSnapshot(owner), [owner])
  const snapshot = React.useSyncExternalStore(
    subscribeOwnerRuns,
    getOwnerRunSnapshot,
    getOwnerRunSnapshot,
  )
  const [sel, setSel] = useState(0)
  const [openIdx, setOpenIdx] = useState<number | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const confirmRef = React.useRef(false)
  confirmRef.current = confirmCancel
  const pastEnterBuffer = useOpenEventGate()

  const recovery = React.useSyncExternalStore(subscribeBootRecovery, getBootRecovery, getBootRecovery)

  const [missionRow, setMissionRow] = useState<MissionRow | null>(null)
  useLoad(signal => {
    if (!missionEnabled()) return
    void gatherMissionView().then(view => {
      if (!signal.aborted) setMissionRow(buildMissionRow(view))
    })
  }, [snapshot])

  const rows = React.useMemo(() => {
    const base = snapshot ? buildRunRows(snapshot, Date.now()) : []
    const recoveryRow = buildBootRecoveryRow(recovery)
    const withRecovery = recoveryRow ? [...base, recoveryRow] : base
    return missionRow ? [...withRecovery, missionRow as RunRow] : withRecovery
  }, [snapshot, recovery, missionRow])
  const rowsRef = React.useRef<RunRow[]>([])
  rowsRef.current = rows
  const selRef = React.useRef(0)

  const reconcile = useCallback(() => {
    void (async () => {
      if (getRunSnapshot(owner) === null) {
        await reconcileOnResume(owner, getCwd())
      } else {
        await syncDeliverablesFromTasks(owner)
        syncVerification(owner, getCwd())
        await flushRun(owner)
      }
    })()
  }, [owner])

  usePopupListNavigation(sel, rows.length, Math.max(1, terminalRows - 8), next => { selRef.current = next; setSel(next) }, !confirmCancel)
  useInput((input, key) => {
    if (confirmRef.current) {
      if (!key.escape && !deliberateAnswerKey(key)) return
      if (input === 'y') {
        noteRunEvent(owner, { type: 'cancelled', at: Date.now(), reason: 'operator cancel via /run' })
        setConfirmCancel(false)
      } else if (key.escape || input === 'n') {
        setConfirmCancel(false)
      }
      return
    }
    if (key.escape) {
      onClose()
      return
    }
    if (!pastEnterBuffer()) return
    if (key.return) {
      setOpenIdx(o => (o === selRef.current ? null : selRef.current))
      return
    }
    if (input === 'g') {
      reconcile()
      return
    }
    const snap = getRunSnapshot(owner)
    if (!snap) return
    if (input === 'p' && snap.lifecycle === 'active') {
      noteRunEvent(owner, { type: 'paused', at: Date.now(), reason: 'operator pause via /run' })
      return
    }
    if (input === 'o' && (snap.lifecycle === 'paused' || snap.lifecycle === 'blocked')) {
      noteRunEvent(owner, { type: 'resumed', at: Date.now(), reason: 'operator resume via /run' })
      return
    }
    if (
      input === 'c' &&
      !key.ctrl && !key.meta &&
      snap.lifecycle !== 'completed' &&
      snap.lifecycle !== 'cancelled' &&
      snap.lifecycle !== 'failed'
    ) {
      setConfirmCancel(true)
    }
  })

  const innerW = Math.max(40, columns - 4)
  const snap = snapshot
  const controls: string[] =
    snap && rows.length > 0 ? ['↑↓ select', 'pgup/pgdn page', '↵ evidence', 'g reconcile'] : ['g reconcile']
  if (snap?.lifecycle === 'active') controls.push('p pause')
  if (snap?.lifecycle === 'paused' || snap?.lifecycle === 'blocked') controls.push('o resume')
  if (snap && !['completed', 'cancelled', 'failed'].includes(snap.lifecycle)) controls.push('c cancel')
  controls.push('esc close')

  return (
    <CommandCenter view="run" subtitle="live run inspector" onClose={onClose} captureInput={false} bodyOwnsPageKeys footer={controls.join(' · ')}>
      <Box marginTop={1} flexDirection="column">
        {!snap ? (
          <Box flexDirection="column">
            <Text color={FAINT}>
              no run this conversation yet — a substantive coding request creates one (task items,
              file mutations); pure Q&amp;A stays lightweight on purpose.
            </Text>
            {rows.map((row, i) => (
              <Text key={`${row.section}-${i}`} wrap="truncate-end">
                <Text color={FAINT}>{padTo(row.section, SECTION_W)}</Text>
                <Text color={TONE[row.tone]}>
                  {truncateToWidth(row.line, Math.max(10, innerW - SECTION_W - 4))}
                </Text>
              </Text>
            ))}
          </Box>
        ) : (
          <>
            <Text wrap="truncate-end">
              <Text color={accent} bold>
                {truncateToWidth(snap.objective, innerW - 2)}
              </Text>
            </Text>
            {confirmCancel ? (
              <Box borderStyle="round" borderColor={CRIMSON} paddingX={1} flexDirection="column">
                <Text color={CRIMSON} bold>
                  cancel this run?
                </Text>
                <Text color={FAINT}>
                  the run record becomes a cancelled receipt (the transcript and files stay) — y
                  confirms · n/esc keeps it
                </Text>
              </Box>
            ) : null}
            {rows.map((row, i) => (
              <CursorRow key={`${row.section}-${i}`} selected={i === sel} flexDirection="column">
                <Text wrap="truncate-end">
                  <CursorCell focused={i === sel} color={accent} />
                  <Text color={FAINT}>{padTo(row.section, SECTION_W)}</Text>
                  <Text color={TONE[row.tone]}>
                    {truncateToWidth(row.line, Math.max(10, innerW - SECTION_W - 4))}
                  </Text>
                </Text>
                {openIdx === i && row.detail.length > 0 ? (
                  <Box flexDirection="column" marginLeft={4} marginBottom={1}>
                    {row.detail.slice(0, 16).map((d, j) => (
                      <Text key={j} color={SECOND} wrap="truncate-end">
                        {truncateToWidth(d, innerW - 6)}
                      </Text>
                    ))}
                    {row.detail.length > 16 ? (
                      <Text color={FAINT}>… +{row.detail.length - 16} more</Text>
                    ) : null}
                  </Box>
                ) : null}
              </CursorRow>
            ))}
            <Box marginTop={1}>
              <SectionHeader>ONE TRUTH</SectionHeader>
            </Box>
            <Text color={FAINT} wrap="truncate-end">
              this is the exact snapshot the stop evaluator reads — g re-syncs tasks + evidence
              through the coordinator and flushes the sidecar atomically
            </Text>
          </>
        )}
      </Box>
    </CommandCenter>
  )
}

export const call = async (onDone: () => void): Promise<React.ReactNode> => {
  return <MercuryRunInspector onClose={onDone} />
}

export { MercuryRunInspector }

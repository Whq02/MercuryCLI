import figures from 'figures'
import * as React from 'react'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import type { SendReceiptV1 } from '../../engine/connector/types.js'
import { modelPickerCentred } from '../../commands/model/picker/MercuryModelPicker.js'
import { MODEL_PICKER_PANEL } from '../../models/facts/modelPickerGroups.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import { saveGlobalConfig } from '../../platform/settings/config.js'
import type { CopyeditEngineRow } from '../../tools/copyedit/engine.js'
import { installCopyeditFile } from '../../tools/copyedit/engines/local/files.js'
import { stopOrphanedCopyeditEngines } from '../../tools/copyedit/engines/local/host.js'
import { copyeditVoiceWords } from '../../tools/copyedit/voice.js'
import { useLoad } from '../effects/effects.js'
import { useTerminalSize } from '../fullscreen-layout/useTerminalSize.js'
import { useModalOrTerminalSize } from '../overlays/modalContext.js'
import { isTopOverlayNow, useRegisterOverlay } from '../overlays/overlayHooks.js'
import { PopupFrameContext } from '../overlays/PopupGutter.js'
import { FAINT, IVORY, SAND } from '../theme/mercuryPalette.js'
import { padTo } from '../theme/glyphs.js'
import { Box, Text, useInput } from '../themedRenderer.js'
import { ProductLockup } from '../widgets/components.js'
import { panelWidth as panelWidthFor } from '../widgets/geometry.js'
import { InteractiveRow } from '../widgets/InteractiveRow.js'
import { decodeNavKey } from '../widgets/navSemantics.js'
import { useSessionAccent } from '../widgets/sessionAccent.js'
import { useElevatedSurface } from '../widgets/useElevatedSurface.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { useOpenEventGate } from '../widgets/useOpenEventGate.js'
import { readCopyeditFacts, type CopyeditFacts } from './copyeditFacts.js'
import { COPYEDIT_WORDS as W, copyeditAdvice, copyeditAskWords, copyeditReadFailure, copyeditCard, copyeditCells, copyeditLabelWidth, copyeditLanding, copyeditMachineWords, copyeditMemoryHint, copyeditStateWords } from './copyeditRows.js'

interface CopyeditPanelIo {
  facts?: () => Promise<CopyeditFacts>
  install?: (row: CopyeditEngineRow, progress: (words: string) => void, signal: AbortSignal) => Promise<void>
  send?: (words: string) => Promise<SendReceiptV1>
  remember?: (id: string) => void
}

const COMPACT_ROWS = 18

export function CopyeditPanel({ onDone, io = {} }: { onDone: (words?: string) => void; io?: CopyeditPanelIo }): React.ReactNode {
  const surfaceRef = useElevatedSurface()
  const accent = useSessionAccent().accent
  const tokens = useMercuryTokens()
  const [facts, setFacts] = React.useState<CopyeditFacts | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)
  const [cursor, setCursor] = React.useState<number | null>(null)
  const [ask, setAsk] = React.useState<string | null>(null)
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const life = React.useRef<AbortController | null>(null)
  const alive = React.useRef(true)
  const read = async (): Promise<void> => {
    try {
      const next = await (io.facts ?? readCopyeditFacts)()
      if (alive.current) setFacts(next)
    } catch (error) {
      if (alive.current) setFailure(copyeditReadFailure(errorMessage(error)))
    }
  }
  useLoad(() => {
    alive.current = true
    void stopOrphanedCopyeditEngines().catch(logError)
    void read()
    return () => {
      alive.current = false
      life.current?.abort()
    }
  }, [])
  const { columns, rows: terminalRows } = useTerminalSize()
  const slot = useModalOrTerminalSize({ rows: terminalRows, columns })
  const popup = React.useContext(PopupFrameContext)
  const pastOpenEvent = useOpenEventGate()
  const overlayToken = useRegisterOverlay('model-picker', true)
  const stops = facts === null ? 0 : facts.rows.length + 1
  const at = facts === null ? 0 : Math.min(cursor ?? copyeditLanding(facts), stops - 1)
  const move = (to: number): void => {
    if (busy) return
    setCursor(Math.max(0, Math.min(stops - 1, to)))
    setAsk(null)
    setNotice(null)
  }
  const sendThenClose = async (words: string): Promise<void> => {
    const receipt = await (io.send ?? (said => getFocusedSessionConnector().sendWords(said)))(words)
    if (!alive.current) return
    if (receipt.state === 'refused') {
      setNotice(receipt.detail)
      return
    }
    onDone()
  }
  const activate = async (index: number): Promise<void> => {
    if (facts === null || busy) return
    const picked = facts.rows[index]
    if (picked === undefined) {
      await sendThenClose('/copyedit off')
      return
    }
    if (!picked.fit.fits) {
      setNotice(picked.fit.sentence)
      return
    }
    if (picked.place.state === 'absent' && ask !== picked.row.id) {
      setAsk(picked.row.id)
      setNotice(null)
      return
    }
    setAsk(null)
    if (picked.place.state !== 'ready') {
      const control = new AbortController()
      life.current = control
      setBusy(true)
      try {
        await (io.install ?? ((row, progress, signal) => installCopyeditFile(row, { signal, progress })))(picked.row, words => alive.current && setNotice(words), control.signal)
      } catch (error) {
        if (!alive.current) return
        setBusy(false)
        setNotice(control.signal.aborted ? `Stopped: ${picked.row.label} is not ready, and ↵ on its row starts it again.` : errorMessage(error))
        void read()
        return
      }
      if (!alive.current) return
      setBusy(false)
      setNotice(null)
    }
    ;(io.remember ?? (id => saveGlobalConfig(current => ({ ...current, copyeditEngine: id }))))(picked.row.id)
    await sendThenClose(`/copyedit use ${picked.row.id}`)
  }
  useInput((input, key, event) => {
    const action = decodeNavKey(input, key, { orientation: 'vertical' })
    if (action === 'cancel') {
      if (overlayToken !== null && !isTopOverlayNow(overlayToken)) return
      event.stopImmediatePropagation()
      if (busy) life.current?.abort()
      else if (ask !== null) setAsk(null)
      else onDone()
      return
    }
    if (action === null) return
    event.stopImmediatePropagation()
    if (action === 'moveNext') move(at + 1)
    else if (action === 'movePrevious') move(at - 1)
    else if (action === 'first') move(0)
    else if (action === 'last') move(stops - 1)
    else if (action === 'activate' && pastOpenEvent()) void activate(at)
  })
  const panelWidth = Math.min(popup?.width ?? slot.columns, panelWidthFor(slot.columns, MODEL_PICKER_PANEL))
  if (facts === null) {
    if (failure === null) return null
    return (
      <Box flexDirection="column" alignItems={modelPickerCentred() ? 'center' : 'flex-start'}>
        <Box ref={surfaceRef} flexDirection="column" borderStyle="round" borderColor={tokens.borderStrong} paddingX={1} width={panelWidth} flexShrink={0}>
          <ProductLockup view="copyedit" separator=" · " plain />
          <Text color={tokens.info}>{failure}</Text>
        </Box>
      </Box>
    )
  }
  const inner = panelWidth - 4
  const compact = slot.rows < COMPACT_ROWS
  const labelWidth = copyeditLabelWidth(facts)
  const ink = { faint: FAINT, warn: SAND, info: tokens.info } as const
  const asked = ask === null ? undefined : facts.rows.find(candidate => candidate.row.id === ask)
  return (
    <Box flexDirection="column" alignItems={modelPickerCentred() ? 'center' : 'flex-start'}>
      <Box ref={surfaceRef} flexDirection="column" borderStyle="round" borderColor={tokens.borderStrong} paddingX={1} width={panelWidth} flexShrink={0}>
        <ProductLockup view="copyedit" separator=" · " plain />
        <Text color={FAINT} wrap="truncate-end">{copyeditMachineWords(facts)}</Text>
        <Text color={facts.on === undefined ? FAINT : IVORY} wrap="truncate-end">{copyeditStateWords(facts)}</Text>
        <Text color={FAINT} wrap="truncate-end">{W.local}</Text>
        {copyeditVoiceWords(facts.voice) !== undefined ? <Text color={FAINT}>{copyeditVoiceWords(facts.voice)}</Text> : null}
        {copyeditAdvice(facts).map(line => (
          <Text key={line} color={SAND}>{line}</Text>
        ))}
        {compact ? null : <Box height={1} />}
        {facts.rows.map((candidate, index) => {
          const on = index === at
          return (
            <InteractiveRow key={candidate.row.id} id={`copyedit:row:${candidate.row.id}`} selected={on} onSelect={() => move(index)} onActivate={() => void activate(index)} flexDirection="column" selectionBand={true}>
              <Box paddingRight={1} flexDirection="column">
                <Text wrap="truncate-end">
                  <Text color={on ? accent : FAINT}>{on ? `${figures.pointer} ` : '  '}</Text>
                  <Text bold color={candidate.fit.fits ? IVORY : FAINT}>{padTo(candidate.row.label, labelWidth)}</Text>
                  {copyeditCells(facts, candidate, inner - 3 - labelWidth).map((cell, k) => (
                    <Text key={k} color={ink[cell.tone]}>{cell.text}</Text>
                  ))}
                </Text>
                {on && !compact ? <Box paddingLeft={4}><Text color={SAND} wrap="truncate-end">{copyeditCard(facts, candidate)}</Text></Box> : null}
                {on && !compact && copyeditMemoryHint(facts, candidate) !== undefined ? <Box paddingLeft={4}><Text color={SAND} wrap="truncate-end">{copyeditMemoryHint(facts, candidate)}</Text></Box> : null}
              </Box>
            </InteractiveRow>
          )
        })}
        <InteractiveRow id="copyedit:row:off" selected={at === stops - 1} onSelect={() => move(stops - 1)} onActivate={() => void activate(stops - 1)} width={inner} height={1} selectionBand={true}>
          <Text wrap="truncate-end">
            <Text color={at === stops - 1 ? accent : FAINT}>{at === stops - 1 ? `${figures.pointer} ` : '  '}</Text>
            <Text bold color={IVORY}>{padTo(W.off, labelWidth)}</Text>
            <Text color={FAINT}>{W.offWords}</Text>
          </Text>
        </InteractiveRow>
        {compact ? null : <Box height={1} />}
        {asked !== undefined ? <Text color={tokens.info}>{copyeditAskWords(facts, asked)}</Text> : null}
        {notice !== null ? <Text color={tokens.info}>{notice}</Text> : null}
        <Text color={FAINT} wrap="truncate-end">{busy ? W.busyFooter : asked !== undefined ? W.askFooter : W.footer}</Text>
      </Box>
    </Box>
  )
}

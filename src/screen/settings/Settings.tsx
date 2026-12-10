import React, { createContext, Suspense, useCallback, useContext, useMemo, useState } from 'react'
import { LOCAL_COMMAND_STDOUT_TAG } from '../../engine/message-shapes/messageTags.js'
import { useNotifications } from '../notifications/notifications.js'
import type { Notification } from '../../engine/notifications/notificationQueue.js'
import { isTopOverlayNow, useRegisterOverlay } from '../overlays/overlayHooks.js'
import { useExitChord } from '../keys/useExitChord.js'
import { Box, Text } from '../themedRenderer.js'
import { useKeybinding } from '../keys/useKeybinding.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import type { EngineConnectorV1 } from '../../engine/connector/types.js'
import { PopupCompactContext } from '../overlays/popupFormContext.js'
import { SETTINGS_POPUP_COMPACT_HINT, SETTINGS_POPUP_COMPACT_PAGE_HINT, closeSettingsPopup, settingsPopupHintText, wrapSettingsPopupHint, type SettingsPopupRequest } from '../cockpit/settingsPopup.js'
import { estateGroundBg } from '../theme/mercuryTokens.js'
import { createCommandInputMessage, createUserMessage, formatCommandInputTags } from '../../engine/messages/messages.js'
import { cutToWidth } from '../fullscreen-layout/MercuryFilesMenu.js'
import { ProductLockup } from '../widgets/components.js'
import { MenuFilterLine } from '../widgets/menuFold.js'
import { useElevatedSurface } from '../widgets/useElevatedSurface.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { SETTINGS_POPUP_COMPACT_CHROME_ROWS } from '../overlays/settingsPopupChrome.js'
import type { SettingsPopupPlacement } from '../overlays/SettingsPopupSlot.js'

let settingsOpens = 0
export function nextSettingsOpen(): number {
  settingsOpens += 1
  return settingsOpens
}

export type SettingsPopupFrame = {
  close: (summary?: string) => void
  setLine: (line: string | null) => void
  setHint: (hint: string | null) => void
  setWarning: (warning: string | null) => void
  setOwnsEscape: (owns: boolean) => void
  setMarker: (marker: string | null) => void
  setSubtitle: (subtitle: string | null) => void
  setSearch: (search: SettingsPopupSearch | null) => void
}

type SettingsPopupSearch = { focused: boolean; text: string; placeholder: string; onFocus: () => void }

const SettingsPopupFrameContext = createContext<SettingsPopupFrame | null>(null)

export function useSettingsPopupFrame(): SettingsPopupFrame {
  const frame = useContext(SettingsPopupFrameContext)
  if (frame === null) throw new Error('useSettingsPopupFrame must be used inside the settings popup')
  return frame
}

export function useSettingsPopupFrameIfAny(): SettingsPopupFrame | null {
  return useContext(SettingsPopupFrameContext)
}

const RECEIPT_TIMEOUT_MS = 8000


function settingsPopupReceipt(
  view: string,
  summary: string,
  addNotification: (notification: Notification) => void,
  focused: Pick<EngineConnectorV1, 'addDisplayRow'> = getFocusedSessionConnector(),
): 'rows' | 'notification' | 'none' {
  const lines = summary.split(/\r?\n/).filter(line => line.trim() !== '')
  if (lines.length === 0) return 'none'
  if (lines.length > 1) {
    if (focused.addDisplayRow !== undefined) {
      focused.addDisplayRow(createUserMessage({ content: formatCommandInputTags(view, '') }))
      focused.addDisplayRow(createCommandInputMessage(`<${LOCAL_COMMAND_STDOUT_TAG}>${summary}</${LOCAL_COMMAND_STDOUT_TAG}>`))
      return 'rows'
    }
    addNotification({ key: `command-${view}`, text: summary, priority: 'immediate', timeoutMs: RECEIPT_TIMEOUT_MS })
    return 'notification'
  }
  addNotification({ key: `command-${view}`, text: summary, priority: 'immediate' })
  return 'notification'
}

export function Settings({
  request,
  geometry,
}: {
  request: SettingsPopupRequest
  geometry: SettingsPopupPlacement
}): React.ReactNode {
  const tok = useMercuryTokens()
  const token = useRegisterOverlay('settings', !request.bodyOwnsEscape)
  const surfaceRef = useElevatedSurface()
  const { addNotification } = useNotifications()
  const [line, setLine] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [marker, setMarker] = useState<string | null>(null)
  const [subtitle, setSubtitle] = useState<string | null>(null)
  const [search, setSearch] = useState<SettingsPopupSearch | null>(null)
  const [bodyOwnsEscape, setOwnsEscape] = useState(false)
  const view = request.view
  const close = useCallback(
    (summary?: string): void => {
      closeSettingsPopup()
      if (summary !== undefined) settingsPopupReceipt(view, summary, addNotification)
    },
    [view, addNotification],
  )
  const frame = useMemo<SettingsPopupFrame>(() => ({ close, setLine, setHint, setWarning, setOwnsEscape, setMarker, setSubtitle, setSearch }), [close])
  const compactFrame = useMemo(() => ({ compact: geometry.compact && (geometry.rows === null || geometry.rows > SETTINGS_POPUP_COMPACT_CHROME_ROWS), setMarker }), [geometry.compact, geometry.rows])
  useKeybinding(
    'confirm:no',
    () => {
      if (token !== null && !isTopOverlayNow(token)) return false
      close()
    },
    { context: 'Settings', isActive: !bodyOwnsEscape && !request.bodyOwnsEscape },
  )
  useExitChord()
  const ground = estateGroundBg(tok)
  const inner = geometry.inner
  const fixed = geometry.rows !== null
  const tight = fixed && geometry.rows! <= SETTINGS_POPUP_COMPACT_CHROME_ROWS
  const compact = compactFrame.compact
  const folded = tight || compact
  const hintText = settingsPopupHintText(hint ?? request.hint, inner)
  const compactHint = inner >= ('Mercury · ' + view + ' · ' + SETTINGS_POPUP_COMPACT_PAGE_HINT).length + 1 + String(marker ?? '').length + 1 ? SETTINGS_POPUP_COMPACT_PAGE_HINT : SETTINGS_POPUP_COMPACT_HINT
  const hintLines = wrapSettingsPopupHint(hintText, Math.max(1, inner))
  const hintRows = compact ? 0 : Math.min(Math.max(1, geometry.rowBudget), hintLines.length)
  const searchRow = search !== null && !tight
  const warningLines = warning === null ? [] : wrapSettingsPopupHint(warning, Math.max(1, inner))
  const bodyBudget = Math.max(1, geometry.rowBudget - warningLines.length - Math.max(0, hintRows - 1) - (searchRow && compact ? 1 : 0))
  if (request.bodyOwnsFrame === true) {
    return (
      <Box ref={surfaceRef} flexDirection="column" width={geometry.width} {...(fixed ? { height: geometry.rows as number } : {})} flexShrink={0} overflow="hidden">
        <SettingsPopupFrameContext.Provider value={frame}>
          <PopupCompactContext.Provider value={compactFrame}>
            <Suspense fallback={null}>{request.body({ ...geometry, inner: Math.max(0, geometry.width - 2), rowBudget: fixed ? Math.max(1, (geometry.rows as number) - 2) : geometry.rowBudget, compact })}</Suspense>
          </PopupCompactContext.Provider>
        </SettingsPopupFrameContext.Provider>
      </Box>
    )
  }
  return (
    <Box
      ref={surfaceRef}
      flexDirection="column"
      width={geometry.width}
      {...(fixed ? { height: geometry.rows as number } : {})}
      flexShrink={0}
      borderStyle={tight ? undefined : 'round'}
      borderColor={tok.borderStrong}
      paddingX={tight ? 0 : 1}
      opaque={true}
      {...(ground !== undefined ? { backgroundColor: ground } : {})}
    >
      <Box flexShrink={0} height={tight && geometry.rows! < 2 ? 0 : 1} overflow="hidden">
        <ProductLockup view={view} separator=" · " {...(subtitle !== null ? { subtitle } : {})} />
        {compact ? <Text color={tok.textMuted}> · {compactHint}</Text> : null}
        <Box flexGrow={1} />
        {compact && marker !== null && marker !== '' ? (
          <Box flexShrink={0} marginLeft={1}>
            <Text color={tok.textMuted}>{marker}</Text>
          </Box>
        ) : null}
      </Box>
      {searchRow ? (
        <MenuFilterLine focused={search.focused} text={search.text} placeholder={search.placeholder} accent={tok.accent} muted={tok.textMuted} primary={tok.textPrimary} id="settings:search" onFocus={search.onFocus} />
      ) : (
        <Box height={(tight && geometry.rows! < 3) || compact ? 0 : 1} flexShrink={0} overflow="hidden">
          <Text color={tok.textMuted} wrap="truncate-end">{cutToWidth(tight ? `wants at least ${SETTINGS_POPUP_COMPACT_CHROME_ROWS + 1} rows` : line ?? request.line, inner)}</Text>
        </Box>
      )}
      <Box height={folded ? 0 : 1} flexShrink={0} />
      <Box flexDirection="column" width={inner + 2} marginLeft={-1} marginRight={-1} paddingX={1} overflow="hidden" {...(fixed ? { flexGrow: 1, flexShrink: 1, minHeight: 0 } : { flexShrink: 0, maxHeight: geometry.rowBudget })}>
        <SettingsPopupFrameContext.Provider value={frame}>
          <PopupCompactContext.Provider value={compactFrame}>
            <Suspense fallback={null}>{request.body({ ...geometry, rowBudget: bodyBudget, compact })}</Suspense>
          </PopupCompactContext.Provider>
        </SettingsPopupFrameContext.Provider>
      </Box>
      {warningLines.map((text, index) => <Text key={index} color={tok.warning}>{text}</Text>)}
      <Box height={folded ? 0 : 1} flexShrink={0} />
      <Box height={hintRows} flexShrink={0} width={inner} overflow="hidden" flexDirection="column">
        {hintLines.slice(0, Math.max(1, hintRows)).map((text, index) => (
          <Text key={index} color={tok.textMuted} wrap="truncate-end">{text}</Text>
        ))}
      </Box>
    </Box>
  )
}

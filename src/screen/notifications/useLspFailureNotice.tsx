import { useCallback, useRef, useState } from 'react'
import { useTimer } from '../effects/effects.js'
import { getIsRemoteMode } from '../../boot/process-state/processState.js'
import { getIsScrollDraining } from '../../platform/async/scrollActivity.js'
import { useNotifications } from './notifications.js'
import { Text } from '../themedRenderer.js'
import { GLYPH } from '../theme/glyphs.js'
import { sessionLspFacts } from '../../integrations/lsp/lspFacts.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { collapseAndClip } from '../../platform/text/strings.js'
import { startFailureCause } from '../../integrations/lsp/failureWords.js'

const POLL_INTERVAL_MS = 5000
const NOTIFICATION_TIMEOUT_MS = 8000

export function useLspFailureNotice(): void {
  const { addNotification } = useNotifications()
  const reportedRef = useRef<Set<string>>(new Set())
  const managerToldRef = useRef<string | undefined>(undefined)
  const serverToldRef = useRef<Map<string, string>>(new Map())
  const [shouldPoll, setShouldPoll] = useState(true)

  const notify = useCallback(
    (source: string, message: string, withReason: boolean) => {
      logForDebugging(`LSP error from ${source}: ${message}`)
      const displaySource = source.startsWith('ext:') ? source.slice(4) : source
      addNotification({
        key: `lsp-error-${source}`,
        priority: 'medium',
        timeoutMs: NOTIFICATION_TIMEOUT_MS,
        jsx: (
          <Text>
            <Text color="error">{GLYPH.fail}</Text>
            {` LSP failed for ${displaySource}${withReason ? `: ${collapseAndClip(message, 120)}` : ''}`}
            <Text dimColor>{' — /health for details'}</Text>
          </Text>
        ),
      })
    },
    [addNotification],
  )

  const reportError = useCallback(
    (source: string, message: string) => {
      const dedupeKey = `${source}\0${message}`
      if (reportedRef.current.has(dedupeKey)) return
      reportedRef.current.add(dedupeKey)
      notify(source, message, false)
    },
    [notify],
  )

  const checkForErrors = useCallback((): boolean => {
    if (getIsRemoteMode() || getIsScrollDraining()) return false
    const facts = sessionLspFacts()
    if (facts.manager === 'failed') {
      reportError('lsp-manager', facts.error)
      setShouldPoll(false)
      return true
    }
    if (facts.startError === undefined) managerToldRef.current = undefined
    else if (managerToldRef.current !== facts.startError) {
      managerToldRef.current = facts.startError
      notify('lsp-manager', facts.startError, true)
    }
    if (facts.manager === 'pending' || facts.manager === 'not-started') return false
    for (const server of facts.servers) {
      if (server.state === 'running') serverToldRef.current.delete(server.name)
      if (server.state !== 'error' || server.error === undefined) continue
      const reason = startFailureCause(server.name, server.error)
      if (serverToldRef.current.get(server.name) === reason) continue
      serverToldRef.current.set(server.name, reason)
      notify(server.name, reason, true)
    }
    return false
  }, [notify, reportError])

  useTimer(signal => {
    if (!shouldPoll) return
    let skipImmediate = true
    void pollUntil(
      () => {
        if (skipImmediate) {
          skipImmediate = false
          return undefined
        }
        return checkForErrors() ? true : undefined
      },
      POLL_INTERVAL_MS,
      Number.POSITIVE_INFINITY,
      () => undefined,
      { signal, onAbort: () => undefined },
    )
  }, [shouldPoll, checkForErrors])
}

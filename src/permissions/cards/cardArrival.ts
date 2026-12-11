import { featureReached } from '../../platform/substrate/featureReached.js'
import { ReadStream } from 'node:tty'
import { useContext, useRef } from 'react'
import { useClaim, useLayoutClaim, usePublish } from '../../screen/effects/effects.js'
import { useStdin } from '../../screen/themedRenderer.js'
import { ScreenInstanceContext } from '../../screen/renderer/elements/ScreenInstanceContext.js'
import { type InputEvent, markInputConsumedThroughCurrentSeq } from '../../screen/renderer/events/input-event.js'
import { trySeedComposer } from '../../screen/cockpit/composerSeed.js'
import type { ToolUseConfirm } from './PermissionRequest.js'
import { startImmediate, startTimeout, stopTimeout } from '../../platform/async/timers.js'

export const CARD_KEY_HOLD_MS = 400

export function usePermissionRequestLogging(toolUseConfirm: ToolUseConfirm, screen?: 'ChangeSetPermissionRequest' | 'MediaPermissionRequest'): void {
  const lastLoggedId = useRef<string | null>(null)

  usePublish(() => {
    if (lastLoggedId.current === toolUseConfirm.toolUseID) return
    lastLoggedId.current = toolUseConfirm.toolUseID
    if (screen) featureReached('screen', screen)
  }, [toolUseConfirm.toolUseID, screen])
}

export function useKeysHeldPastFirstPaint(): void {
  const ink = useContext(ScreenInstanceContext)
  const { stdin, internal_eventEmitter } = useStdin()
  const phase = useRef<'typed-ahead' | 'held' | 'open'>('typed-ahead')

  useLayoutClaim(() => {
    if (!ink) return undefined
    phase.current = 'typed-ahead'
    let release: ReturnType<typeof startTimeout> | undefined
    const stop = ink.subscribeFrame(() => {
      stop()
      const painted = (): void => {
        if (phase.current === 'typed-ahead') phase.current = 'held'
      }
      if (stdin instanceof ReadStream) startImmediate(() => startImmediate(painted))
      else painted()
      release = startTimeout(() => {
        phase.current = 'open'
      }, CARD_KEY_HOLD_MS)
    })
    ink.scheduleRender()
    return () => {
      stop()
      if (release !== undefined) stopTimeout(release)
    }
  }, [ink, stdin])

  useClaim(() => {
    if (!ink) return undefined
    const hold = (event: InputEvent): void => {
      if (phase.current === 'open') return
      const { input, key } = event
      if (key.ctrl || event.wheelStep) return
      if (phase.current === 'typed-ahead' && trySeedComposer(input, key)) event.stopImmediatePropagation()
      else markInputConsumedThroughCurrentSeq()
    }
    internal_eventEmitter.prependListener('input', hold)
    return () => {
      internal_eventEmitter.removeListener('input', hold)
    }
  }, [ink, internal_eventEmitter])
}

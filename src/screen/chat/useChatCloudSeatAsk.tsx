import * as React from 'react'
import { useClaim } from '../effects/effects.js'
import type { SetToolJSXFn } from '../../tools/kit/tool.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { CLOUD_RUNNER_MODE_DEFAULT } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'

const isAskMode = (): boolean =>
  (getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT) === 'ask'

export function useChatCloudSeatAsk(sessionId: string, setToolJSX: SetToolJSXFn): void {
  useClaim(() => {
    if (!sessionId || !process.stdin.isTTY) return
    let active = true
    let stopHost: (() => void) | undefined
    let starting = false

    const sync = (): void => {
      if (!active) return
      if (!isAskMode()) {
        stopHost?.()
        stopHost = undefined
        return
      }
      if (stopHost !== undefined || starting) return
      starting = true
      void (async () => {
        try {
          const [{ openCloudSeatAskHost }, { CloudSeatAskCard }] = await Promise.all([
            import('../../commands/cloud/seatAsk.js'),
            import('../../commands/cloud/CloudSeatAskCard.js'),
          ])
          if (!active || !isAskMode()) return
          stopHost = await openCloudSeatAskHost(sessionId, (plan, signal) => new Promise<boolean>(resolve => {
            let done = false
            const finish = (approved: boolean): void => {
              if (done) return
              done = true
              signal.removeEventListener('abort', onAbort)
              setToolJSX(null)
              resolve(approved)
            }
            const onAbort = (): void => finish(false)
            signal.addEventListener('abort', onAbort, { once: true })
            setToolJSX({
              jsx: React.createElement(CloudSeatAskCard, { plan, onDecision: finish }),
              shouldHideComposer: true,
              isImmediate: true,
            })
          }))
        } catch (error) {
          passedOver(error)
        } finally {
          starting = false
        }
      })()
    }

    sync()
    const unsubscribe = settingsChangeDetector.subscribe(() => sync())
    return () => {
      active = false
      unsubscribe()
      stopHost?.()
      stopHost = undefined
    }
  }, [sessionId, setToolJSX])
}

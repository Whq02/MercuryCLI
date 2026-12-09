import * as React from 'react'
import { useClaim } from '../effects/effects.js'
import type { SetToolJSXFn } from '../../tools/kit/tool.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { callerInsideMercury } from '../../platform/processes/operatorCaller.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { CLOUD_RUNNER_MODE_DEFAULT } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import type { CloudSeatCardPlan } from '../../commands/cloud/seatAsk.js'

const isAskMode = (): boolean =>
  (getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT) === 'ask'

type QueuedAsk =
  | { readonly id: string; readonly source: 'daemon'; readonly plan: CloudSeatCardPlan }
  | { readonly id: string; readonly source: 'in-process'; readonly plan: CloudSeatCardPlan; readonly finish: (approved: boolean) => void }

export function useChatCloudSeatAsk(sessionId: string, setToolJSX: SetToolJSXFn): void {
  useClaim(() => {
    if (!sessionId || !process.stdin.isTTY) return
    let active = true
    let stop: (() => void) | undefined
    let starting = false

    const sync = (): void => {
      if (!active) return
      if (!isAskMode()) {
        stop?.()
        stop = undefined
        return
      }
      if (stop !== undefined || starting) return
      starting = true
      void (async () => {
        try {
          if ((await callerInsideMercury()) !== null) return
          if (!active || !isAskMode()) return
          const [
            { answerCloudSeatAskThroughDaemon, registerInProcessCloudSeatAskHandler, sanitizeCloudSeatCardPlan },
            { CloudSeatAskCard },
            { readSessionAsks, sessionAsksDir, sessionAsksPath },
            { ProjectionFeed },
          ] = await Promise.all([
            import('../../commands/cloud/seatAsk.js'),
            import('../../commands/cloud/CloudSeatAskCard.js'),
            import('../../engine/connector/seatProjections.js'),
            import('../../engine/connector/projectionFeed.js'),
          ])
          if (!active || !isAskMode()) return

          const daemonQueue: QueuedAsk[] = []
          const localQueue: QueuedAsk[] = []
          const answeredDaemonIds = new Set<string>()
          let paintedId: string | null = null
          let localSeq = 0

          const repaint = (): void => {
            if (!active) return
            const head = localQueue[0] ?? daemonQueue[0]
            if (head === undefined) {
              if (paintedId !== null) {
                paintedId = null
                setToolJSX(null)
              }
              return
            }
            if (paintedId === head.id) return
            paintedId = head.id
            setToolJSX({
              jsx: React.createElement(CloudSeatAskCard, {
                key: head.id,
                plan: head.plan,
                onDecision: (approved: boolean) => {
                  if (head.source === 'in-process') {
                    head.finish(approved)
                    return
                  }
                  answeredDaemonIds.add(head.id)
                  const idx = daemonQueue.findIndex(item => item.id === head.id)
                  if (idx !== -1) daemonQueue.splice(idx, 1)
                  paintedId = null
                  repaint()
                  void answerCloudSeatAskThroughDaemon(sessionId, head.id, approved)
                },
              }),
              shouldHideComposer: true,
              isImmediate: true,
              isLocalJSXCommand: true,
            })
          }

          const readProjected = (): void => {
            if (!active) return
            const projected = readSessionAsks(sessionId)?.cloudSeatAsks ?? []
            const liveIds = new Set(projected.map(row => row.requestId))
            for (const id of [...answeredDaemonIds]) {
              if (!liveIds.has(id)) answeredDaemonIds.delete(id)
            }
            daemonQueue.length = 0
            for (const row of projected) {
              if (answeredDaemonIds.has(row.requestId)) continue
              const plan = sanitizeCloudSeatCardPlan(row.card)
              if (plan === null) continue
              daemonQueue.push({ id: row.requestId, source: 'daemon', plan })
            }
            repaint()
          }

          const unregisterLocal = registerInProcessCloudSeatAskHandler(sessionId, (plan, signal) => new Promise<boolean>(resolve => {
            const id = `local:${++localSeq}`
            let done = false
            const finish = (approved: boolean): void => {
              if (done) return
              done = true
              signal.removeEventListener('abort', onAbort)
              const idx = localQueue.findIndex(item => item.id === id)
              if (idx !== -1) localQueue.splice(idx, 1)
              if (paintedId === id) paintedId = null
              repaint()
              resolve(approved)
            }
            const onAbort = (): void => finish(false)
            signal.addEventListener('abort', onAbort, { once: true })
            localQueue.push({ id, source: 'in-process', plan, finish })
            repaint()
          }))

          const feed = new ProjectionFeed(sessionAsksDir(), sessionAsksPath(sessionId), readProjected, () => 250)
          feed.start()
          readProjected()

          stop = () => {
            feed.stop()
            unregisterLocal()
            const leftover = localQueue.splice(0, localQueue.length)
            for (const item of leftover) {
              if (item.source === 'in-process') item.finish(false)
            }
            daemonQueue.length = 0
            if (paintedId !== null) {
              paintedId = null
              setToolJSX(null)
            }
          }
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
      stop?.()
      stop = undefined
    }
  }, [sessionId, setToolJSX])
}

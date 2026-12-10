import { useCallback } from 'react'
import { useMount } from '../effects/effects.js'
import { useAppStateStore, useSetAppState } from '../app-state/AppState.js'
import { enqueueNotification, promoteNotification, removeNotification as removeQueuedNotification, type Notification } from '../../engine/notifications/notificationQueue.js'

export function useNotifications(): {
  addNotification: (notification: Notification) => void
  removeNotification: (key: string) => void
} {
  const store = useAppStateStore()
  const setAppState = useSetAppState()

  useMount(() => {
    if (store.getState().notifications.queue.length > 0) {
      promoteNotification(setAppState)
    }
  })

  const addNotification = useCallback(
    (notification: Notification) => {
      enqueueNotification(setAppState, notification)
    },
    [setAppState],
  )

  const removeNotification = useCallback(
    (key: string) => {
      removeQueuedNotification(setAppState, key)
    },
    [setAppState],
  )

  return { addNotification, removeNotification }
}

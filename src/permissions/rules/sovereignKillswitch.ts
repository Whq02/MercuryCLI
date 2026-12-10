import type { ToolPermissionContext } from '../../tools/kit/tool.js'
import type { AppState } from '../../screen/app-state/AppStateStore.js'
import { enqueueNotification } from '../../engine/notifications/notificationQueue.js'
import { modeBypassesPermissions } from './permissionMode.js'
import {
  createSovereignDisabledContext,
  isSovereignDisabled,
} from './permissionSetup.js'

type SetAppState = (updater: (prev: AppState) => AppState) => void

let sovereignCheckRan = false

export function resetSovereignCheck(): void {
  sovereignCheckRan = false
}

export async function checkAndDisableSovereignIfNeeded(
  context: ToolPermissionContext,
  setAppState: SetAppState,
): Promise<void> {
  if (sovereignCheckRan) return
  if (!context.isBypassPermissionsModeAvailable) return
  sovereignCheckRan = true
  if (isSovereignDisabled()) {
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: createSovereignDisabledContext(prev.toolPermissionContext),
    }))
    enqueueNotification(setAppState, {
      key: 'bypass-killswitch',
      text: modeBypassesPermissions(context.mode)
        ? "bypass permissions was turned off by your organization's security policy — this session's mode is reset to default"
        : "bypass permissions was turned off by your organization's security policy",
      priority: 'high',
      color: 'warning',
      timeoutMs: 30_000,
    })
  }
}

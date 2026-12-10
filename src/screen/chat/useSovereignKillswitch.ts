import { useRef } from 'react'
import type { ToolPermissionContext } from '../../tools/kit/tool.js'
import { getIsRemoteMode } from '../../boot/process-state/processState.js'
import { checkAndDisableSovereignIfNeeded } from '../../permissions/rules/sovereignKillswitch.js'
import { useAppState, useSetAppState } from '../app-state/AppState.js'
import { useLoad } from '../effects/effects.js'

export function useKickOffCheckAndDisableSovereignIfNeeded(): void {
  const toolPermissionContext = useAppState(
    state => state.toolPermissionContext as ToolPermissionContext,
  )
  const setAppState = useSetAppState()
  const started = useRef(false)
  useLoad(() => {
    if (started.current) return
    started.current = true
    if (getIsRemoteMode()) return
    void checkAndDisableSovereignIfNeeded(toolPermissionContext, setAppState)
  }, [])
}

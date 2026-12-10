import * as React from 'react'
import { useCallback, useContext, useMemo, useRef } from 'react'
import { useClaim, useMount } from '../effects/effects.js'
import { createStore } from '../../platform/primitives/store.js'
import { fluxMark } from '../../integrations/media-flux/fluxProbe.js'
import {
  getDefaultAppState,
  type AppState,
  type AppStateStore,
} from './AppStateStore.js'
import { onChangeAppState } from './onChangeAppState.js'
import {
  createSovereignDisabledContext,
  isSovereignDisabled,
} from '../../permissions/rules/permissionSetup.js'
import { applySettingsChange } from '../../platform/settings/applySettingsChange.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { MailboxProvider } from './mailbox.js'
import { AppStoreContext, useAppState, useAppStateMaybeOutsideOfProvider, useStoreOrThrow } from './appStoreContext.js'

export { AppStoreContext, useAppState, useAppStateMaybeOutsideOfProvider }
export {
  IDLE_SPECULATION_STATE,
} from './AppStateStore.js'
export type {
  AppState,
  AppStateStore,
  SpeculationState,
} from './AppStateStore.js'

const HasAppStateProviderContext: React.Context<boolean> = React.createContext<boolean>(false)

export function AppStateProvider({
  children,
  initialState,
}: {
  children: React.ReactNode
  initialState?: AppState
}): React.ReactNode {
  const alreadyInsideProvider = useContext(HasAppStateProviderContext)
  if (alreadyInsideProvider) {
    throw new Error('AppStateProvider components cannot be nested')
  }

  const storeRef = useRef<AppStateStore | null>(null)
  if (storeRef.current === null) {
    storeRef.current = createStore<AppState>(
      initialState ?? getDefaultAppState(),
      change => {
        fluxMark('appstate:set')
        onChangeAppState(change)
      },
    )
  }
  const store = storeRef.current

  useMount(() => {
    const context = store.getState().toolPermissionContext
    if (context.isBypassPermissionsModeAvailable && isSovereignDisabled()) {
      logForDebugging(
        'sovereign mode disabled by remotely-loaded policy settings that arrived before mount; correcting the permission context',
      )
      store.setState(prev => ({
        ...prev,
        toolPermissionContext: createSovereignDisabledContext(
          prev.toolPermissionContext,
        ),
      }))
    }
  })

  const applyChangedSourceRef = useRef((source: Parameters<typeof applySettingsChange>[0]) => {
    applySettingsChange(source, store.setState)
  })
  useClaim(() => {
    const unsubscribe = settingsChangeDetector.subscribe(source => {
      applyChangedSourceRef.current(source)
    })
    return unsubscribe
  }, [])

  return (
    <HasAppStateProviderContext.Provider value={true}>
      <AppStoreContext.Provider value={store}>
        <MailboxProvider>{children}</MailboxProvider>
      </AppStoreContext.Provider>
    </HasAppStateProviderContext.Provider>
  )
}

export function useSetAppState(): (updater: (prevState: AppState) => AppState) => void {
  const store = useStoreOrThrow()
  return useCallback(updater => store.setState(updater), [store])
}

export function useAppStateStore(): AppStateStore {
  return useStoreOrThrow()
}

export function useSetAppStateMaybe(): ((updater: (prevState: AppState) => AppState) => void) | null {
  const store = useContext(AppStoreContext)
  return useMemo(() => (store === null ? null : updater => store.setState(updater)), [store])
}

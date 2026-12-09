import * as React from 'react'
import { useContext, useSyncExternalStore } from 'react'
import type { AppState, AppStateStore } from './AppStateStore.js'

export const AppStoreContext: React.Context<AppStateStore | null> = React.createContext<AppStateStore | null>(null)

export function useStoreOrThrow(): AppStateStore {
  const store = useContext(AppStoreContext)
  if (!store) {
    throw new ReferenceError('useAppState/useSetAppState must be used inside an AppStateProvider')
  }
  return store
}

export function useAppState<Selected>(selector: (state: AppState) => Selected): Selected {
  const store = useStoreOrThrow()
  const getSnapshot = () => selector(store.getState())
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot)
}

const NOOP_SUBSCRIBE = (): (() => void) => () => {}

export function useAppStateMaybeOutsideOfProvider<Selected>(
  selector: (state: AppState) => Selected,
): Selected | undefined {
  const store = useContext(AppStoreContext)
  const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE
  const getSnapshot = () => (store ? selector(store.getState()) : undefined)
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

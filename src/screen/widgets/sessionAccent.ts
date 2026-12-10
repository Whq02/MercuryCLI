import { useSyncExternalStore } from 'react'
import {
  getSessionAccent,
  getSessionAccentSnapshotKey,
  isCritterShown,
  subscribeSessionCritter,
  type Critter,
} from './sessionAccentState.js'

export {
  ALL_CRITTERS,
  CRITTERS,
  cycleSessionCritter,
  getSessionAccent,
  getSessionAccentOverride,
  getSessionCritterKey,
  isCritterShown,
  persistSessionCritter,
  setCritterShown,
  setSessionAccentOverride,
  setSessionCritter,
  type Critter,
} from './sessionAccentState.js'

export function useSessionAccent(): Critter {
  useSyncExternalStore(
    subscribeSessionCritter,
    getSessionAccentSnapshotKey,
    getSessionAccentSnapshotKey,
  )
  return getSessionAccent()
}

export function useCritterShown(): boolean {
  return useSyncExternalStore(
    subscribeSessionCritter,
    isCritterShown,
    isCritterShown,
  )
}

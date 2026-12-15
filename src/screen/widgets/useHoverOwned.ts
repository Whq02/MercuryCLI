import { useSyncExternalStore } from 'react'
import {
  getHoverOwner,
  subscribeHover,
} from '../cockpit/hoverOwner.js'

export function useHoverOwned(id: string): boolean {
  return useSyncExternalStore(
    subscribeHover,
    () => getHoverOwner() === id,
    () => false,
  )
}

export { claimHover, releaseHover } from '../cockpit/hoverOwner.js'

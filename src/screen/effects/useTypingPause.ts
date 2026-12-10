import { useSyncExternalStore } from 'react'
import {
  isTypingActive,
  subscribeTypingActivity,
} from '../../boot/process-state/typingActivity.js'

export function useTypingPause(): boolean {
  return useSyncExternalStore(
    subscribeTypingActivity,
    isTypingActive,
    isTypingActive,
  )
}

import { useSyncExternalStore } from 'react'
import {
  governedMotionLevel,
  idleMotionLevel,
  subscribeIdleMotion,
  type IdleMotionLevel,
  type IdleMotionPart,
} from '../cockpit/motionGovernor.js'
import { primeMotionSetting } from '../cockpit/motionSetting.js'

export function useIdleMotion(part: IdleMotionPart): IdleMotionLevel {
  primeMotionSetting()
  return useSyncExternalStore(
    subscribeIdleMotion,
    () => idleMotionLevel(part),
    () => idleMotionLevel(part),
  )
}

export function useGovernedMotion(part: IdleMotionPart): IdleMotionLevel {
  primeMotionSetting()
  return useSyncExternalStore(
    subscribeIdleMotion,
    () => governedMotionLevel(part),
    () => governedMotionLevel(part),
  )
}

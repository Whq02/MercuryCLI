import { SLEEP_TOOL_NAME } from '../names/sleep.js'
import { clampWait } from '../waitCeiling.js'
import type { ToolMeta } from '../toolMeta.js'

export const MIN_SLEEP_SECONDS = 1
export const MAX_SLEEP_SECONDS = 3600

export const TRACKED_SETTLE_MODEL_TAIL =
  ' Mercury tracks crewmate tasks and your own background commands for you; their completion arrives on its own, so a wait ' +
  'never needs to run its full duration to poll one.'

export function paintedSleepWait(seconds: unknown): string | null {
  if (typeof seconds !== 'number') return null
  const wait = clampWait('seconds', seconds, MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS, 's')
  const label = `${Math.round(wait.value)}s`
  return wait.clause === null ? label : `${label} · ${wait.clause}`
}

export interface SleepMetaInput {
  seconds?: number
}

export const SLEEP_TOOL_META: ToolMeta<SleepMetaInput> = {
  name: SLEEP_TOOL_NAME,
  userFacingName: () => 'Sleep',
  getActivityDescription(input) {
    const wait = paintedSleepWait(input?.seconds)
    return wait === null ? 'Sleeping' : `Sleeping for ${wait}`
  },
  isReadOnly: () => true,
}

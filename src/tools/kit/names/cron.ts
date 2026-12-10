import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { isEnvTruthy } from '../../../platform/environment/envUtils.js'

export const CRON_CREATE_TOOL_NAME = 'CronCreate'
export const CRON_DELETE_TOOL_NAME = 'CronDelete'
export const CRON_LIST_TOOL_NAME = 'CronList'

export function isSaturnSchedulingEnabled(): boolean {
  return !isEnvTruthy(flagEnv('MERCURY_SATURN_DISABLE'))
}

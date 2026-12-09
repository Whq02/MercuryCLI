import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import type { Utilization } from '../../usage/anthropicUsageFetch.js'

export function mockUtilizationPayload(): Utilization | null {
  if (flagEnv('MERCURY_MOCK_LIMITS') === undefined) return null
  const raw = flagEnv('MERCURY_MOCK_USAGE_PAYLOAD')
  if (raw === undefined || raw === '') return null
  try {
    return JSON.parse(raw) as Utilization
  } catch {
    return null
  }
}

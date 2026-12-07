import { spawnSelfStamped, stampSpawnReceipt } from '../substrate/envStamps.js'
import { flagEnv, stampFlagOnEnv } from '../substrate/flagRegistry.js'

const GENERATION_ENV = 'MERCURY_AGY_EXEMPT_GENERATION'
let exempt = spawnSelfStamped().get(GENERATION_ENV) === flagEnv(GENERATION_ENV) ? flagEnv(GENERATION_ENV) ?? '' : ''

export function agyExemptGeneration(): string {
  return exempt
}

export function adoptAgyGeneration(generation: string): void {
  exempt = generation
}

export function stampAgyGeneration(env: NodeJS.ProcessEnv, generation = agyExemptGeneration()): void {
  stampFlagOnEnv(env, GENERATION_ENV, generation)
  stampSpawnReceipt(env, [GENERATION_ENV])
}

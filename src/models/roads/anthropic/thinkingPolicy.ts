import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { isFirstPartyAnthropicBaseUrl } from '../../facts/providers.js'
import { THINKING_BINDING_CONTROLS_BETA_HEADER } from '../betaHeaders.js'

type PrefixMismatchBehavior = 'drop_block' | 'error'

type ThinkingBlockBinding = {
  block_binding: { prefix_mismatch_behavior: PrefixMismatchBehavior }
}

interface ThinkingBindingSetting {
  behavior: PrefixMismatchBehavior | null
  explicit: boolean
}

function resolveThinkingBindingSetting(raw: string | undefined): ThinkingBindingSetting {
  if (raw === undefined || raw.trim() === '') return { behavior: 'drop_block', explicit: false }
  const value = raw.trim().toLowerCase()
  if (value === 'error') return { behavior: 'error', explicit: true }
  if (value === 'drop_block' || value === 'drop' || value === '1' || value === 'true') {
    return { behavior: 'drop_block', explicit: true }
  }
  if (value === '0' || value === 'off' || value === 'false' || value === 'none') {
    return { behavior: null, explicit: true }
  }
  logForDebugging(
    `MERCURY_THINKING_BINDING=${raw}: not a known value (drop_block · error · off) — riding drop_block`,
    { level: 'warn' },
  )
  return { behavior: 'drop_block', explicit: true }
}

function bindingBehavior(): PrefixMismatchBehavior | null {
  const setting = resolveThinkingBindingSetting(flagEnv('MERCURY_THINKING_BINDING'))
  return setting.explicit || isFirstPartyAnthropicBaseUrl() ? setting.behavior : null
}

export function applyThinkingBinding<T extends { type: string }>(
  thinking: T | undefined,
  betas: string[],
): T | (T & ThinkingBlockBinding) | undefined {
  if (thinking === undefined) return thinking
  const behavior = bindingBehavior()
  if (behavior === null) return thinking
  if (!betas.includes(THINKING_BINDING_CONTROLS_BETA_HEADER)) {
    betas.push(THINKING_BINDING_CONTROLS_BETA_HEADER)
  }
  return { ...thinking, block_binding: { prefix_mismatch_behavior: behavior } }
}

export function thinkingCarryRides(): boolean {
  return bindingBehavior() === 'drop_block'
}

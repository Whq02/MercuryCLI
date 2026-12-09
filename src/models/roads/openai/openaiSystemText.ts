import { renderOpenaiInstructions, renderOpenaiSystemText, type BehaviourContract } from '../../../engine/system-prompt/behaviourContract.js'
import { parseGptModelId } from '../../facts/pins/gptPins.js'
import { openaiGatewayHost } from '../deferralWire.js'
import type { OpenaiAccountSourceKind } from './openaiAccounts.js'
import type { OpenaiPromptCacheBreakpoint } from './openaiWire.js'

export type OpenaiPromptCacheTtl = '30m' | '12h'

function isLoopbackHost(host: string | null): boolean {
  if (!host) return false
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
}

function meetsMajorMinor(identity: { major: number; minor: number } | undefined, floor: { major: number; minor: number }): boolean {
  return identity !== undefined && (identity.major > floor.major || (identity.major === floor.major && identity.minor >= floor.minor))
}

export function openaiSystemText(
  contract: BehaviourContract,
  model: string,
  source: OpenaiAccountSourceKind,
  promptCacheTtl: OpenaiPromptCacheTtl = '30m',
): {
  instructions: string
  developer?: string
  developerCacheBreakpoint?: OpenaiPromptCacheBreakpoint
  sessionText?: string
  sessionRole?: 'developer' | 'user'
} {
  const split = renderOpenaiSystemText(contract)
  if (split.shared === '') return { instructions: renderOpenaiInstructions(contract) }
  const identity = parseGptModelId(model)
  const endpoint = openaiGatewayHost()
  const sessionRole: 'developer' | 'user' = source === 'api-key' ? 'developer' : 'user'
  const explicit12h =
    promptCacheTtl === '12h' &&
    source === 'api-key' &&
    meetsMajorMinor(identity, { major: 5, minor: 6 }) &&
    (endpoint.firstParty || isLoopbackHost(endpoint.host))
  if (explicit12h) {
    return {
      instructions: split.turn,
      developer: split.shared,
      developerCacheBreakpoint: { mode: 'explicit', ttl: '12h' },
      ...(split.session !== '' ? { sessionText: split.session, sessionRole } : {}),
    }
  }
  const takesDeveloperMessage = source === 'api-key' && meetsMajorMinor(identity, { major: 6, minor: 2 })
  if (!takesDeveloperMessage || !endpoint.firstParty) {
    const sessionText = [split.session, split.turn].filter(Boolean).join('\n\n')
    return { instructions: split.shared, ...(sessionText !== '' ? { sessionText, sessionRole } : {}) }
  }
  return {
    instructions: split.turn,
    developer: split.shared,
    ...(split.session !== '' ? { sessionText: split.session, sessionRole } : {}),
  }
}

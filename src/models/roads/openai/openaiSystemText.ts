import { renderOpenaiInstructions, renderOpenaiSystemText, type BehaviourContract } from '../../../engine/system-prompt/behaviourContract.js'
import { gptDisplayPin, parseGptModelId } from '../../facts/pins/gptPins.js'
import { openaiGatewayHost } from '../deferralWire.js'
import type { OpenaiAccountSourceKind } from './openaiAccounts.js'
import { openaiCacheBreakpointRefused } from './openaiCacheBreakpoint.js'
import type { OpenaiPromptCacheBreakpoint } from './openaiWire.js'

export type OpenaiPromptCacheTtl = '30m' | '12h'

function isLoopbackHost(host: string | null): boolean {
  if (!host) return false
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
}

export function nativeOpenaiPromptHost(): boolean {
  const endpoint = openaiGatewayHost()
  return endpoint.firstParty || isLoopbackHost(endpoint.host)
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
  const native = nativeOpenaiPromptHost()
  if (split.shared === '') {
    if (native && source === 'api-key' && gptDisplayPin(model)?.promptCache?.instructions === 'after-input') {
      return { instructions: split.turn, developer: split.session }
    }
    return { instructions: renderOpenaiInstructions(contract) }
  }
  const sessionRole: 'developer' | 'user' = source === 'api-key' ? 'developer' : 'user'
  const identity = parseGptModelId(model)
  const atLeast = (major: number, minor: number): boolean =>
    identity !== undefined && (identity.major > major || (identity.major === major && identity.minor >= minor))
  const marksSharedPrefix = source === 'api-key' && atLeast(5, 6) && native
  const turnInInstructions = marksSharedPrefix && atLeast(6, 2)
  const sessionText = [split.session, ...(turnInInstructions ? [] : [split.turn])].filter(Boolean).join('\n\n')
  const session = sessionText !== '' ? { sessionText, sessionRole } : {}
  if (!marksSharedPrefix) return { instructions: split.shared, ...session }
  return {
    instructions: turnInInstructions ? split.turn : '',
    developer: split.shared,
    ...(openaiCacheBreakpointRefused(model) ? {} : { developerCacheBreakpoint: { mode: 'explicit', ...(promptCacheTtl === '12h' ? { ttl: promptCacheTtl } : {}) } }),
    ...session,
  }
}

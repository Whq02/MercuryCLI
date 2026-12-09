import { renderOpenaiInstructions, renderOpenaiSystemText, type BehaviourContract } from '../../../engine/system-prompt/behaviourContract.js'
import { parseGptModelId } from '../../facts/pins/gptPins.js'
import { openaiGatewayHost } from '../deferralWire.js'
import type { OpenaiAccountSourceKind } from './openaiAccounts.js'

export function openaiSystemText(
  contract: BehaviourContract,
  model: string,
  source: OpenaiAccountSourceKind,
): { instructions: string; developer?: string; sessionText?: string; sessionRole?: 'developer' | 'user' } {
  const split = renderOpenaiSystemText(contract)
  if (split.shared === '') return { instructions: renderOpenaiInstructions(contract) }
  const developerMessageFrom: Partial<Record<OpenaiAccountSourceKind, { major: number; minor: number }>> = {
    'api-key': { major: 6, minor: 2 },
  }
  const from = developerMessageFrom[source]
  const identity = parseGptModelId(model)
  const takesDeveloperMessage = from !== undefined && identity !== undefined && (identity.major > from.major || (identity.major === from.major && identity.minor >= from.minor))
  const sessionRole: 'developer' | 'user' = source === 'api-key' ? 'developer' : 'user'
  if (!takesDeveloperMessage || !openaiGatewayHost().firstParty) {
    const sessionText = [split.session, split.turn].filter(Boolean).join('\n\n')
    return { instructions: split.shared, ...(sessionText !== '' ? { sessionText, sessionRole } : {}) }
  }
  return {
    instructions: split.turn,
    developer: split.shared,
    ...(split.session !== '' ? { sessionText: split.session, sessionRole } : {}),
  }
}

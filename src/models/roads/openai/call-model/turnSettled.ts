import { noteWireEffortAccepted } from '../qualificationStore.js'
import { clearOpenaiUsageLimit } from '../openaiLimitState.js'
import { recordLaneTurnSettled } from '../../laneBillingState.js'
import { captureSignInRequest, observeSignInResponse } from '../../signInRefusal.js'
import { priorConversation4xx } from './resumeTrim.js'
import type { OpenaiTurn } from './turnState.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'

export async function settleOpenaiTurn(
  turn: OpenaiTurn,
  signInRequest: ReturnType<typeof captureSignInRequest>,
  attemptStartedAtMs: number,
): Promise<void> {
  const { conversation4xxKey, auth, turnStartedAtMs, modelId, profile } = turn
  priorConversation4xx.delete(conversation4xxKey)
  observeSignInResponse(signInRequest, 200)
  clearOpenaiUsageLimit(auth.account.kind)
  try {
    const { logAPISuccessAndDuration } = await import('../../../../engine/requests/apiCallLogging.js')
    logAPISuccessAndDuration({ start: attemptStartedAtMs, startIncludingRetries: turnStartedAtMs })
  } catch (error) {
    passedOver(error)
  }
  recordLaneTurnSettled('openai')
  if (profile.wireEffort !== undefined) {
    noteWireEffortAccepted({ modelId, sourceKind: auth.account.kind, word: profile.wireEffort })
  }
}

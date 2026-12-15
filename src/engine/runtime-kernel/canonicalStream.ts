
import type { OwnerKey } from '../run-owner/ownerKey.js'
import {
  getExecution,
  registerExecution,
  settleExecution,
} from '../execution-plane/executionPlane.js'
import { isTerminalExecutionState } from '../execution-plane/execution.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const TURN_EXECUTION_ID = 'model-turn'

export function beginModelTurnExecution(owner: OwnerKey, label: string): void {
  try {
    const current = getExecution(owner, TURN_EXECUTION_ID)
    if (current && !isTerminalExecutionState(current.state)) {
      settleExecution(owner, TURN_EXECUTION_ID, 'indeterminate', {
        outcome: { reason: 'turn record still live at next turn start (abnormal exit)' },
      })
    }
    registerExecution({
      owner,
      id: TURN_EXECUTION_ID,
      kind: 'model-turn',
      label,
      lifecycle: 'owner',
      initialState: 'running',
    })
  } catch (error) {
    passedOver(error)
  }
}

export function settleModelTurnExecution(
  owner: OwnerKey,
  outcome: { aborted: boolean; reason: string },
): void {
  try {
    const current = getExecution(owner, TURN_EXECUTION_ID)
    if (!current || isTerminalExecutionState(current.state)) return
    const state = outcome.aborted
      ? 'cancelled'
      : /error|fail/i.test(outcome.reason)
        ? 'failed'
        : 'succeeded'
    settleExecution(owner, TURN_EXECUTION_ID, state, {
      outcome: { reason: outcome.reason },
    })
  } catch (error) {
    passedOver(error)
  }
}

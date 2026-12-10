import type { LegacyTurnYield } from '../loop/project-legacy.js'
import type { TurnParams } from '../loop/turn-machine.js'
import type { Terminal } from './transitions.js'

export type StartTurn = (params: TurnParams) => AsyncGenerator<LegacyTurnYield, Terminal>

export const noInProcessTurn: StartTurn = () => {
  throw new Error('a daemon-hosted session has no in-process turn loop')
}

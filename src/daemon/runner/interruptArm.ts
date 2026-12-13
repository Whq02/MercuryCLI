import { hostCutWords } from './hostCut.js'
import type { RunnerPorts } from './runnerPorts.js'
import type { RunnerArms } from './runnerMethods.js'
import type { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'

const INTERRUPT_DEDUPE_CAP = 200

export type InterruptPorts = Pick<RunnerPorts, 'driver' | 'getAppState' | 'interruptOutcomes' | 'isConcourseWorker' | 'isLocalShellTask' | 'killTask' | 'live' | 'setAppState'>

export function interruptArm({ driver, getAppState, interruptOutcomes, isConcourseWorker, isLocalShellTask, killTask, live, setAppState }: InterruptPorts): RunnerArms[typeof SESSION_VERBS.interrupt.runner.name] {
  return params => {
    if (params.op_id !== undefined && interruptOutcomes.has(params.op_id)) return { interrupted: interruptOutcomes.get(params.op_id)! }
    if (params.turn_id !== undefined && params.turn_id !== live.currentTurnId) return { interrupted: false }
    const interrupted = live.inFlightAbort !== null
    if (params.op_id !== undefined) {
      interruptOutcomes.set(params.op_id, interrupted)
      if (interruptOutcomes.size > INTERRUPT_DEDUPE_CAP) interruptOutcomes.delete(interruptOutcomes.keys().next().value!)
    }
    live.inFlightAbort?.abort(hostCutWords(isConcourseWorker))
    driver.releaseHold()
    if (params.hard === true) {
      for (const task of Object.values(getAppState().tasks)) {
        if (isLocalShellTask(task) && task.status === 'running') void killTask(task.id, setAppState)
      }
    }
    return { interrupted }
  }
}

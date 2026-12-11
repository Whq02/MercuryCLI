import { getSessionId } from '../../boot/process-state/processState.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export function hostCutWords(isConcourseWorker: boolean): string | undefined {
  if (!isConcourseWorker) return undefined
  try {
    const workers = require('src/daemon/concourse-workers/concourseWorkers.js') as typeof import('src/daemon/concourse-workers/concourseWorkers.js')
    return workers.windowClosedWordsOf(String(getSessionId()), process.pid)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

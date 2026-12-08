import { writeSync } from 'node:fs'
import { passedOver } from '../../platform/errors/passedOver.js'
import { releaseLauncherFrame } from '../../platform/substrate/launcherFrame.js'
import { answersInRows } from '../sessionArgs.js'

export async function reportStartupFailure(error: unknown): Promise<void> {
  releaseLauncherFrame()
  try {
    const { inspectRunArgs } = await import('../../daemon/runner/runArgs.js')
    if (answersInRows(inspectRunArgs(process.argv.slice(2)))) {
      const { refusedOutcome } = await import('../../daemon/runner/refusalEnvelope.js')
      const outcome = refusedOutcome([error instanceof Error ? error.message : String(error)], 'internal', 'failed')
      writeSync(1, `${JSON.stringify(outcome)}\n`)
    }
  } catch (failure) {
    passedOver(failure)
  }
  const { loadGracefulShutdown } = await import('./app.js')
  const { failLoud } = await loadGracefulShutdown()
  failLoud(error, 'boot')
}

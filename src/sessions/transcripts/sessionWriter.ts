import { registerSyncExit } from '../../platform/processes/syncExit.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { acquirePidLock, acquirePidLockWithRetry, noteLockRelease, releasePidLock } from '../../platform/substrate/pidLock.js'
import { describeTranscriptStoreFailure } from './writer/storeHealth.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const owner = randomUUID()
const held = new Set<string>()
let exitHook = false

const RECOVERING = 'recovery:'

function writerLock(transcriptPath: string): string {
  const directory = dirname(resolve(transcriptPath))
  try {
    mkdirSync(directory, { recursive: true })
    return join(realpathSync(directory), `${basename(transcriptPath)}.writer.lock`)
  } catch (error) {
    throw describeTranscriptStoreFailure(resolve(transcriptPath), error)
  }
}

export async function tryRecoveryWriter(transcriptPath: string, act: () => boolean): Promise<boolean> {
  const path = writerLock(transcriptPath)
  const temporary = RECOVERING + randomUUID()
  if (!(await acquirePidLock(path, temporary, { liveness: 'assume-alive' })).held) return false
  try {
    return act()
  } finally {
    noteLockRelease('transcript recovery', await releasePidLock(path, temporary))
  }
}

export async function claimSessionWriter(transcriptPath: string): Promise<void> {
  const path = writerLock(transcriptPath)
  if (held.has(path)) return
  const claim = await acquirePidLock(path, owner, { liveness: 'assume-alive' })
  if (!claim.held && claim.by?.owner.startsWith(RECOVERING)) await acquirePidLockWithRetry(path, owner, { liveness: 'assume-alive' })
  else if (!claim.held) throw new Error(`Session ${basename(transcriptPath, '.jsonl')} is already open in another process. Close it before resuming.`)
  held.add(path)
  if (exitHook) return
  exitHook = true
  registerSyncExit(() => {
    for (const lock of held) {
      try {
        const holder = JSON.parse(readFileSync(lock, 'utf8'))
        if (holder.owner === owner && holder.pid === process.pid) unlinkSync(lock)
      } catch (error) { passedOver(error) }
    }
  })
}

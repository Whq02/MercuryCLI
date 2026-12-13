import { existsSync } from 'node:fs'
import { readSessionAsks, readSessionFacts, sessionAsksPath, sessionFactsPath } from '../../engine/connector/seatProjections.js'
import { workRowRuns } from '../../engine/connector/workCounts.js'
import { parkingThisRunner, retireConcourseSession } from './park.js'
import { ARCHIVE_REASON, type ConcourseWorkerRecordV1, isNewbornRecord, stampParked, turnInFlightOf } from './record.js'
import { readSessionWorkers, updateConcourseWorkers } from './store.js'
import { workerPidAlive } from './workerIdentity.js'

const busy = { outcome: 'refused', detail: 'This chat is still active. Nothing was archived.' } as const
const unavailable = { outcome: 'refused', detail: 'Mercury could not confirm that this chat is idle.' } as const
const applied = { outcome: 'applied' } as const

function refusal(rec: ConcourseWorkerRecordV1) {
  if (rec.endedAt !== undefined || rec.crash?.respawning || rec.stopRequestedAt !== undefined || parkingThisRunner(rec)) return unavailable
  if (rec.attachedAt !== undefined || rec.attachRequestedAt !== undefined || rec.parkRequestedAt !== undefined || turnInFlightOf(rec) || isNewbornRecord(rec)) return busy
  if (rec.activity && (rec.activity.state !== 'idle' || rec.activity.subagents > 0)) return busy
  const asks = readSessionAsks(rec.sessionId)
  const facts = readSessionFacts(rec.sessionId)
  if (asks === null ? existsSync(sessionAsksPath(rec.sessionId)) : asks.sessionId !== rec.sessionId) return unavailable
  if (facts === null ? existsSync(sessionFactsPath(rec.sessionId)) : facts.sessionId !== rec.sessionId) return unavailable
  if (asks?.asks.length || asks?.cloudSeatAsks?.length || facts?.busy || facts?.queue.length || facts?.work?.some(workRowRuns)) return busy
  return null
}

export async function archiveIdleSession(rec: ConcourseWorkerRecordV1, by: string, roster: Parameters<typeof retireConcourseSession>[2] | null) {
  const check = refusal(rec)
  if (check) return check
  if (rec.parkedAt !== undefined || rec.stoppedAt !== undefined) {
    const stored = updateConcourseWorkers(workers => {
      const current = workers[rec.runnerId]
      if (!current || current.sessionId !== rec.sessionId || current.spawnedAt !== rec.spawnedAt || refusal(current)) return
      if (current.parkedAt !== undefined) current.parkReason = ARCHIVE_REASON
      else if (current.stoppedAt !== undefined && !workerPidAlive(current)) stampParked(current, by, ARCHIVE_REASON)
    })
    const saved = stored[rec.runnerId]
    return saved?.sessionId === rec.sessionId && saved.parkedAt !== undefined && saved.parkReason === ARCHIVE_REASON ? applied : unavailable
  }
  if (!roster || !workerPidAlive(rec)) return unavailable
  const result = await retireConcourseSession(rec.sessionId, by, roster, undefined, { reason: ARCHIVE_REASON })
  if (result.outcome !== 'parked') return busy
  const saved = readSessionWorkers()[rec.runnerId]
  return saved?.sessionId === rec.sessionId && saved.parkedAt !== undefined && saved.parkReason === ARCHIVE_REASON ? applied : unavailable
}

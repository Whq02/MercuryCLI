import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { passedOver } from '../errors/passedOver.js'
import { turnInFlightOf, type ConcourseWorkerRecordV1 } from '../../daemon/concourse-workers/record.js'
import { isProcessAlive } from '../../daemon/control/ownerWatch.js'
import { isSaturnSelfWake, saturnScheduleRowUsable, type SaturnScheduleV1 } from '../../daemon/saturn/saturn.js'

type Session = Partial<ConcourseWorkerRecordV1>

function read(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    passedOver(error)
    return null
  }
}

function rows(found: unknown): SaturnScheduleV1[] {
  return Array.isArray(found) ? found.filter(saturnScheduleRowUsable) : []
}

function sessionsOf(home: string): Session[] {
  const found = read(join(home, 'daemon', 'concourse-workers.json')) as { workers?: Record<string, Session | null> } | null
  return Object.values(found?.workers ?? {}).filter((session): session is Session => typeof session === 'object' && session !== null && session.endedAt === undefined)
}

function heldBy(home: string): SaturnScheduleV1[] {
  const box = read(join(home, 'daemon', 'saturn-box-schedules.json')) as { schedules?: unknown } | null
  return [...sessionsOf(home).flatMap(session => rows(session.schedules)), ...rows(box?.schedules)]
}

export function waitingSchedules(homes: readonly string[]): number {
  return homes.flatMap(heldBy).filter(schedule => schedule.paused !== true && !isSaturnSelfWake(schedule) && (schedule.when.kind === 'every' || schedule.lastFiredAt === undefined)).length
}

function atWork(session: Session): boolean {
  if (session.parkedAt !== undefined || session.stoppedAt !== undefined || session.pid === undefined || !isProcessAlive(session.pid)) return false
  return turnInFlightOf(session) || (session.activity !== undefined && session.activity.state !== 'idle')
}

export function turnAtWork(homes: readonly string[]): boolean {
  return homes.flatMap(sessionsOf).some(atWork)
}

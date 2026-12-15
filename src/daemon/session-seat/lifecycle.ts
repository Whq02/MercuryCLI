import { retireWorkerAsks, RUNNER_RESTARTED_ASK_CAUSE } from './permissionAsks.js'
import { seatOf, seatGenerations, liveRecordByShort, type SeatRosterPort } from './state.js'
import { setSeatTail, clearSeatProgress } from './stream.js'
import { drainPendingKitDials } from './kit.js'
import { forwardRecordSpawnSwitches, drainPendingSpawnSwitches } from './spawnSwitch.js'
import { pushScheduleRoster, publishSeatFacts, requestSessionFacts } from './facts.js'
import { stopTimeout } from '../../platform/async/timers.js'

export function onSeatSpawned(short: string, roster: SeatRosterPort): void {
  retireWorkerAsks(short, RUNNER_RESTARTED_ASK_CAUSE)
  const seat = seatOf(short)
  seat.lastAnswer = null
  seat.generation += 1
  seatGenerations.set(short, seat.generation)
  seat.heldModel = null
  seat.heldEffort = null
  seat.heldSpawnSwitches = {}
  seat.sessionId = liveRecordByShort(short)?.sessionId ?? null
  seat.turnChars = 0
  seat.turnOutputTokens = null
  seat.messageOutputTokens = 0
  seat.turnThinkingChars = 0
  seat.turnThinkingBlocks = 0
  seat.firstByteAtMs = null
  seat.tailMessageId = null
  seat.tailPhase = null
  seat.tailWithdrawn = null
  const hadWord = seat.stateWord !== null || seat.wait !== null
  seat.stateWord = null
  seat.waitingOnAgents = 0
  seat.fold = null
  seat.wait = null
  const hadLiveness = seat.lastEventAtMs !== null || seat.streamBlock !== null
  seat.lastEventAtMs = null
  seat.streamBlock = null
  seat.blockSinceMs = null
  if (seat.livenessTimer !== null) {
    stopTimeout(seat.livenessTimer)
    seat.livenessTimer = null
  }
  seat.livenessDirty = false
  if (seat.tail !== null || hadWord || hadLiveness) setSeatTail(seat, null)
  clearSeatProgress(seat)
  drainPendingKitDials(short, roster)
  forwardRecordSpawnSwitches(short, roster)
  drainPendingSpawnSwitches(short, roster)
  pushScheduleRoster(short, roster)
  publishSeatFacts(short, roster)
  requestSessionFacts(short, roster, { immediate: true })
}

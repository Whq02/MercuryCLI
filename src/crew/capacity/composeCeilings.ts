import { seatCeilingFacts, stampedSeats } from '../../daemon/switchboard-capacity/capacityCheck.js'
import { governorCeilings, setGovernorCeilings, type GovernorCeilings } from './governor.js'

export function liveSeats(): number {
  const facts = seatCeilingFacts()
  if (facts.source === 'operator') return Math.max(1, Math.floor(facts.seats))
  return Math.max(1, Math.floor(stampedSeats() ?? facts.seats))
}

let lastApplied: number | null = null

export function refreshGovernorCeilings(): GovernorCeilings {
  const seats = liveSeats()
  if (seats !== lastApplied) {
    lastApplied = seats
    setGovernorCeilings({ modelLanes: seats })
  }
  return governorCeilings()
}

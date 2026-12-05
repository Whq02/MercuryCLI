import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import { declareRosterChange } from '../../models/roads/toolEconomy.js'
import { isMnemeEnabled } from './paths.js'

let lastTurnOn: boolean | null = null

export function declareMemorySwitchMove(): void {
  const on = isMnemeEnabled()
  if (lastTurnOn !== null && lastTurnOn !== on) declareRosterChange(String(processMainOwner()), `memory was turned ${on ? 'on' : 'off'}`)
  lastTurnOn = on
}

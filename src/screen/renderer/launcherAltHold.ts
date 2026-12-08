import { deleteFlagEnv, flagEnv } from '../../platform/substrate/flagRegistry.js'
import { noteModesImported, noteModeReleased } from './root/terminalModeLedger.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const TRANSFERRED_MODES = ['alt-screen', 'alternate-scroll', 'cursor-hidden'] as const

let heldPending = false
let heldAtBoot = false

export function adoptLauncherAltHold(): void {
  if (heldAtBoot || flagEnv('MERCURY_ALT_HELD') !== '1') return
  deleteFlagEnv('MERCURY_ALT_HELD')
  heldPending = true
  heldAtBoot = true
  noteModesImported('launcher-splash', TRANSFERRED_MODES)
  process.on('exit', () => {
    releaseLauncherAltHoldNow()
  })
}

adoptLauncherAltHold()

export function launcherHeldAtBoot(): boolean {
  return heldAtBoot
}

export function launcherAltHoldPending(): boolean {
  return heldPending
}

export function consumeLauncherAltHold(): boolean {
  const v = heldPending
  heldPending = false
  if (v) {
    for (const mode of TRANSFERRED_MODES) noteModeReleased('launcher-splash', mode)
  }
  return v
}

export function releaseLauncherAltHoldNow(): void {
  if (!heldPending) return
  heldPending = false
  const RESTORE = '\x1b[0m\x1b[?1007l\x1b[?1049l\x1b[?25h'
  try {
    if (process.stdout.isTTY) process.stdout.write(RESTORE)
    else if (process.stderr.isTTY) process.stderr.write(RESTORE)
  } catch (error) {
    passedOver(error)
  }
  for (const mode of TRANSFERRED_MODES) noteModeReleased('launcher-splash', mode)
}

import { closeSync, fstatSync, writeSync } from 'node:fs'
import { passedOver } from '../errors/passedOver.js'
import { deleteFlagEnv, flagEnv } from './flagRegistry.js'

export const SCREEN_RESTORE = '\x1b[?2026l\x1b[0m\x1b[?1007l\x1b[?1049l\x1b[?25h\x1b]111\x07'

export type LauncherFrame = 'ask' | 'painted'

const failedWith = (error: unknown, code: string): boolean => error instanceof Error && 'code' in error && error.code === code

function guardStoodDown(fd: number): boolean {
  let guarded: boolean
  try {
    guarded = fstatSync(fd).isFIFO()
  } catch (error) {
    if (!failedWith(error, 'EBADF')) throw error
    return false
  }
  if (!guarded) return false
  try {
    writeSync(fd, 'k')
    return true
  } catch (error) {
    if (!failedWith(error, 'EPIPE')) throw error
    return false
  } finally {
    closeSync(fd)
  }
}

export function adoptLauncherFrame(): LauncherFrame | null {
  const said = flagEnv('MERCURY_LAUNCH_FRAME')
  if (said === undefined) return null
  deleteFlagEnv('MERCURY_LAUNCH_FRAME')
  if (said === 'ask') return 'ask'
  if (!/^\d{1,9}$/.test(said) || Number(said) <= 2) return null
  return guardStoodDown(Number(said)) ? 'painted' : 'ask'
}

export function releaseLauncherFrame(): void {
  try {
    if (adoptLauncherFrame() === 'painted') writeSync(1, SCREEN_RESTORE)
  } catch (error) {
    passedOver(error)
  }
}

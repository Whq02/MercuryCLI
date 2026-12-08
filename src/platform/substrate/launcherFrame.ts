import { closeSync, fstatSync, writeSync } from 'node:fs'
import { deleteFlagEnv, flagEnv } from './flagRegistry.js'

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

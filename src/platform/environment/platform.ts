import { readFileSync } from 'node:fs'

import { memoize } from 'lodash-es'

import { logError } from '../logs/errorLog.js'

export type Platform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown'

export const getPlatform = memoize((): Platform => {
  try {
    if (process.platform === 'darwin') return 'macos'
    if (process.platform === 'win32') return 'windows'
    if (process.platform !== 'linux') return 'unknown'
    try {
      const version = readFileSync('/proc/version', 'utf8').toLowerCase()
      if (version.includes('microsoft') || version.includes('wsl')) return 'wsl'
    } catch (error) {
      logError(error)
    }
    return 'linux'
  } catch (error) {
    logError(error)
    return 'unknown'
  }
})

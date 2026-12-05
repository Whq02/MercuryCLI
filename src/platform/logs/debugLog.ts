import { dirname, join } from 'node:path'

import { memoize } from 'lodash-es'

import { getSessionId } from '../../boot/process-state/processState.js'
import { readSessionOption } from '../../boot/sessionArgs.js'
import { renameWithWin32Retry } from '../substrate/durablePublish.js'
import { createBufferedWriter, type BufferedWriter } from '../files/bufferedWriter.js'
import { registerCleanup } from '../processes/cleanupRegistry.js'
import { parseDebugFilter, shouldShowDebugMessage, type DebugFilter } from './debugFilter.js'
import { isENOENT } from '../errors/errors.js'
import { getMercuryHome, isEnvTruthy } from '../environment/envUtils.js'
import { getFsImplementation } from '../files/fsOperations.js'
import { writeToStderr } from '../processes/process.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'


type DebugLogLevel = 'verbose' | 'debug' | 'info' | 'warn' | 'error'

const LEVEL_ORDER: readonly DebugLogLevel[] = ['verbose', 'debug', 'info', 'warn', 'error']

const MAX_DEBUG_LOG_BYTES = 10 * 1024 * 1024

const getMinDebugLogLevel = memoize((): DebugLogLevel => {
  return 'debug'
})

let runtimeToggleEnabled = false

export const isDebugMode = memoize((): boolean => {
  return (
    runtimeToggleEnabled ||
    isEnvTruthy(hostEnv().DEBUG) ||
    process.argv.includes('--debug') ||
    process.argv.includes('-d') ||
    isDebugToStdErr() ||
    process.argv.some(arg => arg.startsWith('--debug=')) ||
    getDebugFilePath() !== null
  )
})

export function enableDebugLogging(): boolean {
  const wasActive = isDebugMode()
  runtimeToggleEnabled = true
  isDebugMode.cache.clear?.()
  return wasActive
}

const getDebugFilter = memoize((): DebugFilter | null => {
  const arg = process.argv.find(candidate => candidate.startsWith('--debug='))
  if (!arg) return null
  return parseDebugFilter(arg.slice('--debug='.length))
})

export const isDebugToStdErr = memoize((): boolean => {
  return readSessionOption(process.argv.slice(2), '--log-stderr').present
})

const getDebugFilePath = memoize((): string | null => {
  return readSessionOption(process.argv.slice(2), '--log-file').value ?? null
})

export function getDebugLogPath(): string {
  const explicit = getDebugFilePath()
  if (explicit) return explicit
  const fileName = `${getSessionId()}.txt`
  return join(getMercuryHome(), 'debug', fileName)
}


let trackedLogSize: number | null = null
let trackedLogPath: string | null = null
let rotationInProgress = false
let latestSymlinkRefreshed = false
let pendingMaintenance: Promise<void> = Promise.resolve()

async function maybeRotateDebugLog(
  path: string,
  addedBytes: number,
  maxBytes: number = MAX_DEBUG_LOG_BYTES,
): Promise<void> {
  const fs = getFsImplementation()
  if (trackedLogSize === null || trackedLogPath !== path) {
    trackedLogPath = path
    try {
      trackedLogSize = fs.statSync(path).size
    } catch {
      trackedLogSize = 0
    }
  } else {
    trackedLogSize += addedBytes
  }
  if (trackedLogSize <= maxBytes || rotationInProgress) return
  rotationInProgress = true
  try {
    const rotatedPath = path.endsWith('.txt')
      ? `${path.slice(0, -'.txt'.length)}.1.txt`
      : `${path}.1`
    const relink = latestNamesThisLog(path)
    try {
      await renameWithWin32Retry(path, rotatedPath)
    } catch (err) {
      if (!isENOENT(err)) {
        try {
          await fs.unlink(rotatedPath)
        } catch (error) {
          passedOver(error)
        }
        try {
          await renameWithWin32Retry(path, rotatedPath)
        } catch {
          try {
            await fs.unlink(path)
          } catch (error) {
            passedOver(error)
          }
        }
      }
    }
    trackedLogSize = 0
    if (relink) relinkLatest(path)
  } finally {
    rotationInProgress = false
  }
}

function latestNamesThisLog(logPath: string): boolean {
  const fs = getFsImplementation()
  try {
    const latest = fs.lstatSync(join(dirname(logPath), 'latest'))
    const log = fs.statSync(logPath)
    return !latest.isSymbolicLink() && latest.ino === log.ino && latest.dev === log.dev
  } catch (error) {
    passedOver(error)
    return false
  }
}

function relinkLatest(logPath: string): void {
  const fs = getFsImplementation()
  const latest = join(dirname(logPath), 'latest')
  try {
    fs.appendFileSync(logPath, '')
    fs.unlinkSync(latest)
    fs.linkSync(logPath, latest)
  } catch (error) {
    passedOver(error)
  }
}

function refreshLatestSymlink(logPath: string, logDir: string): void {
  if (latestSymlinkRefreshed) return
  latestSymlinkRefreshed = true
  const fs = getFsImplementation()
  try {
    fs.unlinkSync(join(logDir, 'latest'))
  } catch (error) {
    passedOver(error)
  }
  try {
    fs.symlinkSync(logPath, join(logDir, 'latest'))
  } catch (error) {
    passedOver(error)
    try {
      fs.linkSync(logPath, join(logDir, 'latest'))
    } catch (linkError) {
      passedOver(linkError)
    }
  }
}

let debugWriter: BufferedWriter | null = null
let currentLogDirectory: string | null = null

function appendToDebugLog(content: string): void {
  if (!isDebugMode()) return
  const path = getDebugLogPath()
  const directory = dirname(path)
  const fs = getFsImplementation()
  if (currentLogDirectory !== directory) {
    try {
      fs.mkdirSync(directory)
    } catch (error) {
      passedOver(error)
    }
    currentLogDirectory = directory
  }
  try {
    fs.appendFileSync(path, content)
  } catch (error) {
    passedOver(error)
    return
  }
  if (getDebugFilePath() !== null) return
  pendingMaintenance = maybeRotateDebugLog(path, content.length).then(() => refreshLatestSymlink(path, directory))
}

function getWriter(): BufferedWriter {
  if (debugWriter !== null) return debugWriter
  const writer = createBufferedWriter({
    writeFn: appendToDebugLog,
    flushIntervalMs: 1000,
    maxBufferSize: 100,
    immediateMode: isDebugMode(),
  })
  debugWriter = writer
  registerCleanup(async () => {
    writer.dispose()
    await pendingMaintenance
  })
  return writer
}

export async function flushDebugLogs(): Promise<void> {
  debugWriter?.flush()
  await pendingMaintenance
}

export function logForDebugging(message: string, opts?: { level: DebugLogLevel }): void {
  const level = opts?.level ?? 'debug'
  if (LEVEL_ORDER.indexOf(level) < LEVEL_ORDER.indexOf(getMinDebugLogLevel())) return
  if (process.env.NODE_ENV === 'test' && !isDebugToStdErr()) return
  if (!isDebugMode()) return
  if (typeof process === 'undefined' || !process.versions) return
  if (!shouldShowDebugMessage(message, getDebugFilter())) return

  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message.trim()}\n`
  if (isDebugToStdErr()) {
    writeToStderr(line)
    return
  }
  getWriter().write(line)
}

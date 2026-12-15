import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { getSessionId } from './process-state/processState.js'
import { flagEnv } from '../platform/substrate/flagRegistry.js'
import { logForDebugging } from '../platform/logs/debugLog.js'
import { getMercuryHome } from '../platform/environment/envUtils.js'
import { passedOver } from '../platform/errors/passedOver.js'
import { formatFileSize } from '../platform/text/format.js'

type MemorySnapshot = { heapUsed: number; rss: number }

const DETAILED_PROFILING = flagEnv('MERCURY_PROFILE_STARTUP') === '1'
const BANNER = '='.repeat(64)
const memorySnapshots: MemorySnapshot[] = []
let reported = false

profileCheckpoint('profiler_initialized')

export function profileCheckpoint(name: string): void {
  if (!DETAILED_PROFILING) return
  performance.mark(name)
  const { rss, heapUsed } = process.memoryUsage()
  memorySnapshots.push({ rss, heapUsed })
}

function formatMs(ms: number): string {
  return ms.toFixed(3)
}

function formatTimelineLine(totalMs: number, deltaMs: number, name: string, memory: MemorySnapshot | undefined): string {
  const total = `+${formatMs(totalMs)}ms`.padStart(8)
  const delta = `+${formatMs(deltaMs)}ms`.padStart(7)
  const sizes = memory ? `  [rss ${formatFileSize(memory.rss)}, heap ${formatFileSize(memory.heapUsed)}]` : ''
  return `[${total}] (${delta}) ${name}${sizes}`
}

function getStartupPerfLogPath(): string {
  return join(getMercuryHome(), 'startup-perf', `${getSessionId()}.txt`)
}

function reportText(): string {
  const marks = performance.getEntriesByType('mark')
  const lines = [BANNER, 'STARTUP PROFILING REPORT', BANNER, '']
  if (marks.length === 0) {
    lines.push('No checkpoints were recorded.')
  } else {
    let before = 0
    for (const [index, mark] of marks.entries()) {
      lines.push(formatTimelineLine(mark.startTime, mark.startTime - before, mark.name, memorySnapshots[index]))
      before = mark.startTime
    }
    lines.push('', `Total startup time: ${formatMs(before)}ms`)
  }
  lines.push(BANNER)
  return lines.join('\n')
}

export function profileReport(): void {
  if (reported) return
  reported = true
  if (!DETAILED_PROFILING) return
  const report = reportText()
  const path = getStartupPerfLogPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, report, { encoding: 'utf8', flush: true })
  } catch (error) {
    passedOver(error)
  }
  logForDebugging('Startup profiling report:')
  logForDebugging(report)
}

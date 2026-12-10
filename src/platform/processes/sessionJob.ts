import { spawn } from 'node:child_process'
import { startTimeout, stopTimeout } from '../async/timers.js'
import { logForDebugging } from '../logs/debugLog.js'
import { loadNativePack } from '../native/loader.js'
import { HOLD_SESSION_JOB, sessionJobPrefix, sessionOfJob } from './sessionJobName.js'

export { sessionOfJob } from './sessionJobName.js'

const KEEPER_WAIT_MS = 5000

function jobsHolding(pid: number): string[] | null {
  const tty = loadNativePack('tty')
  if (tty.state !== 'ok') return null
  const found = tty.addon.jobsHolding(pid, sessionJobPrefix())
  if (found.reason === undefined) return found.names
  logForDebugging(`the session process jobs holding process ${pid} could not be read: ${found.reason}`, { level: 'warn' })
  return null
}

export function sessionJobsHolding(pid: number): string[] | null {
  if (process.platform !== 'win32') return null
  const names = jobsHolding(pid)
  return pid === process.pid ? (names?.filter(name => sessionOfJob(name) !== process.pid) ?? null) : names
}

export function ownSessionJob(): string | undefined {
  return jobsHolding(process.pid)?.find(name => sessionOfJob(name) === process.pid)
}

export async function handOverSessionJob(name: string): Promise<void> {
  const tty = loadNativePack('tty')
  const opened = tty.state === 'ok' ? tty.addon.jobOpen(name).job : undefined
  if (tty.state !== 'ok' || opened === undefined || (tty.addon.jobProcesses(opened).processes ?? 0) <= 1) return
  const keeper = spawn(process.execPath, [process.argv[1]!, HOLD_SESSION_JOB, name], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  await new Promise<void>(resolve => {
    const timer = startTimeout(resolve, KEEPER_WAIT_MS)
    const done = (): void => {
      stopTimeout(timer)
      resolve()
    }
    keeper.stdout!.once('data', done)
    keeper.once('exit', done)
    keeper.once('error', error => {
      logForDebugging(`the keeper of this session's process job did not start: ${error.message}`, { level: 'warn' })
      done()
    })
  })
  keeper.stdout!.destroy()
  keeper.unref()
}

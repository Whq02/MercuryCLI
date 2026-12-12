import { registerSyncExit } from './syncExit.js'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import type * as bindings from '../native/bindings.js'
import { openNativePack, resolveNativePack } from '../native/resolve.js'
import { HOLD_SESSION_JOB, newSessionJobName, noteOwnSessionJob, sessionOfJob } from './sessionJobName.js'

const SELF = 0

function jobCalls(): typeof bindings.tty | string {
  const resolved = resolveNativePack('tty')
  if (resolved.state !== 'ok') return resolved.note
  const opened = openNativePack(resolved.file)
  if (opened.state !== 'ok') return `the native pack at ${resolved.file} failed to load: ${opened.message}`
  const tty = opened.exports.tty as typeof bindings.tty | undefined
  return typeof tty?.jobCreate === 'function' && typeof tty.jobQueryOnly === 'function' ? tty : `the native pack at ${resolved.file} makes no process jobs`
}

export function holdSessionJob(): string | null {
  const tty = jobCalls()
  if (typeof tty === 'string') return tty
  mkdirSync(getMercuryHome(), { recursive: true })
  const name = newSessionJobName()
  const made = tty.jobCreate(name, false)
  if (made.job === undefined) return made.reason ?? 'the job was not made'
  const refused = tty.jobAssign(made.job, SELF) ?? tty.jobQueryOnly(made.job)
  if (refused !== null) return refused
  noteOwnSessionJob(name)
  const keeper = spawn(process.execPath, [process.argv[1]!, HOLD_SESSION_JOB, name], { cwd: dirname(process.execPath), detached: true, stdio: 'ignore', windowsHide: true })
  if (keeper.pid === undefined) return `the process that keeps the job's name did not start (${process.execPath})`
  keeper.unref()
  return null
}

export async function endWithWaiters(waitedBy: string): Promise<boolean> {
  const tty = jobCalls()
  const waiters = new Set(waitedBy.split(';').map(entry => (entry === 'parent' ? process.ppid : Number(entry))).filter(pid => Number.isSafeInteger(pid) && pid > 0))
  const unbound: string[] = []
  let givesBack = false
  for (const waiter of waiters) {
    if (typeof tty === 'string' || typeof tty.jobEndWith !== 'function' || typeof tty.jobGiveBack !== 'function') {
      unbound.push(`process ${waiter}: ${typeof tty === 'string' ? tty : 'the native pack makes no job that ends with another process'}`)
      continue
    }
    const answer = tty.jobEndWith(waiter)
    if (answer.bound && !givesBack) {
      registerSyncExit(() => tty.jobGiveBack())
      givesBack = true
    }
    if (answer.gone) return false
    if (!answer.bound) unbound.push(`process ${waiter}: ${answer.reason ?? 'not bound'}`)
  }
  if (unbound.length > 0) (await import('../logs/debugLog.js')).logForDebugging(`this run does not end with the process that waits on it — ${unbound.join('; ')}`)
  return true
}

export function keepSessionJob(name: string | undefined): void {
  const tty = jobCalls()
  const opened = name !== undefined && sessionOfJob(name) !== null && typeof tty !== 'string' ? tty.jobOpen(name).job : undefined
  if (typeof tty !== 'string' && opened !== undefined) tty.jobAwaitAlone(opened)
}

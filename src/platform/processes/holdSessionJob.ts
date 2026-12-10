import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import type * as bindings from '../native/bindings.js'
import { openNativePack, resolveNativePack } from '../native/resolve.js'
import { HOLD_SESSION_JOB, noteOwnSessionJob, sessionJobPrefix, sessionOfJob } from './sessionJobName.js'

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
  const name = `${sessionJobPrefix()}${process.pid}-${randomBytes(8).toString('hex')}`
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

export function keepSessionJob(name: string | undefined): void {
  const tty = jobCalls()
  const opened = name !== undefined && sessionOfJob(name) !== null && typeof tty !== 'string' ? tty.jobOpen(name).job : undefined
  if (typeof tty !== 'string' && opened !== undefined) tty.jobAwaitAlone(opened)
}

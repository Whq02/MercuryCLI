import { randomBytes } from 'node:crypto'
import { sleep } from '../async/sleep.js'
import type * as bindings from '../native/bindings.js'
import { openNativePack, resolveNativePack } from '../native/resolve.js'
import { sessionJobPrefix, sessionOfJob } from './sessionJobName.js'

const KEEPER_POLL_MS = 1000
const SELF = 0

function jobCalls(): typeof bindings.tty | undefined {
  const resolved = resolveNativePack('tty')
  const opened = resolved.state === 'ok' ? openNativePack(resolved.file) : undefined
  const tty = opened?.state === 'ok' ? (opened.exports.tty as typeof bindings.tty | undefined) : undefined
  return typeof tty?.jobCreate === 'function' ? tty : undefined
}

export function holdSessionJob(): void {
  const tty = jobCalls()
  const made = tty?.jobCreate(`${sessionJobPrefix()}${process.pid}-${randomBytes(8).toString('hex')}`, false)
  if (tty !== undefined && made?.job !== undefined) tty.jobAssign(made.job, SELF)
}

export async function keepSessionJob(name: string | undefined): Promise<void> {
  const tty = jobCalls()
  const opened = name !== undefined && sessionOfJob(name) !== null ? tty?.jobOpen(name).job : undefined
  if (tty === undefined || opened === undefined) return
  process.stdout.write('held\n')
  while ((tty.jobProcesses(opened).processes ?? 0) > 1) await sleep(KEEPER_POLL_MS)
}

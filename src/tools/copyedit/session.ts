import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getSessionId } from '../../boot/process-state/processState.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { isAbortError, isENOENT } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { logError } from '../../platform/logs/errorLog.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { getTranscriptPath } from '../../sessions/transcripts/paths.js'
import type { CopyeditEngine, CopyeditEngineRow, CopyeditReply } from './engine.js'
import { readCopyeditMachine, type CopyeditMachine } from './engines/local/fit.js'
import { localCopyeditEngine, type CopyeditHostIo } from './engines/local/host.js'
import { COPYEDIT_ROWS, copyeditRow } from './engines/table.js'
import { copyeditVoiceOfUser } from './voice.js'

const IDLE_MS = 10 * 60_000
const GONE_SESSION_GRACE_MS = 24 * 60 * 60_000

type CopyeditSeam = { rows?: readonly CopyeditEngineRow[]; host?: CopyeditHostIo; idleMs?: number }
type CopyeditSession = {
  seam: CopyeditSeam
  epoch: number
  held: { sessionId: string; engine: string | undefined } | undefined
  open: { id: string; epoch: number; engine: CopyeditEngine } | undefined
  idle: ReturnType<typeof startTimeout> | undefined
  queue: Promise<unknown>
  cleanup: boolean
}

const session: CopyeditSession = { seam: {}, epoch: 0, held: undefined, open: undefined, idle: undefined, queue: Promise.resolve(), cleanup: false }

const switchFile = (sessionId: string): string => join(getMercuryHome(), 'copyedit', 'sessions', sessionId + '.json')

export function copyeditSwitchOf(sessionId: string): string | undefined {
  try {
    const row = JSON.parse(readFileSync(switchFile(sessionId), 'utf8')) as { engine?: unknown }
    return typeof row.engine === 'string' && row.engine !== '' ? row.engine : undefined
  } catch (error) {
    if (!isENOENT(error)) logError(error)
    return undefined
  }
}

function sweepGoneSessions(folder: string, keep: string): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name)
    if (path === keep) continue
    try {
      if (Date.now() - statSync(path).mtimeMs < GONE_SESSION_GRACE_MS) continue
      const row = JSON.parse(readFileSync(path, 'utf8')) as { transcript?: unknown }
      if (typeof row.transcript !== 'string' || !existsSync(row.transcript)) rmSync(path, { force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

function writeSwitch(engine: string | undefined): void {
  const file = switchFile(String(getSessionId()))
  if (engine === undefined) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  publishAtomicSync(file, JSON.stringify({ engine, transcript: getTranscriptPath() }) + '\n', { mode: 0o600 })
  sweepGoneSessions(dirname(file), file)
}

export function copyeditRows(): readonly CopyeditEngineRow[] {
  return session.seam.rows ?? COPYEDIT_ROWS
}

export async function copyeditMachine(): Promise<CopyeditMachine> {
  return session.seam.host?.machine ?? readCopyeditMachine()
}

export function copyeditEngineOfSession(): string | undefined {
  const sessionId = String(getSessionId())
  if (session.held?.sessionId !== sessionId) session.held = { sessionId, engine: copyeditSwitchOf(sessionId) }
  return session.held.engine
}

export function copyeditOn(): boolean {
  return copyeditEngineOfSession() !== undefined
}

export async function closeCopyeditEngine(): Promise<void> {
  if (session.idle !== undefined) stopTimeout(session.idle)
  session.idle = undefined
  const open = session.open
  session.open = undefined
  if (open !== undefined) await open.engine.close()
}

export function turnCopyeditOn(engine: string): void {
  session.held = { sessionId: String(getSessionId()), engine }
  writeSwitch(engine)
}

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = session.queue.then(work)
  session.queue = run.catch(passedOver)
  return run
}

export async function turnCopyeditOff(): Promise<void> {
  session.held = { sessionId: String(getSessionId()), engine: undefined }
  writeSwitch(undefined)
  await inTurn(closeCopyeditEngine)
}

async function rewriteNow(text: string, signal: AbortSignal): Promise<CopyeditReply> {
  const id = copyeditEngineOfSession()
  if (id === undefined) return { ok: false, sentence: 'Copyedit is off: open /copyedit and pick an engine.' }
  const row = copyeditRow(id, copyeditRows())
  if (row === undefined) return { ok: false, sentence: `The engine ${id} is no longer one of the Copyedit engines: open /copyedit and pick another.` }
  const voice = copyeditVoiceOfUser()
  if (voice !== undefined && 'error' in voice) return { ok: false, sentence: `Copyedit's voice cannot be used: ${voice.error}. Fix the file, or clear the voice with /copyedit voice off.` }
  if (session.open !== undefined && (session.open.id !== id || session.open.epoch !== session.epoch)) await closeCopyeditEngine()
  if (session.idle !== undefined) stopTimeout(session.idle)
  session.idle = undefined
  if (!session.cleanup) {
    session.cleanup = true
    registerCleanup(closeCopyeditEngine)
  }
  session.open ??= { id, epoch: session.epoch, engine: localCopyeditEngine(row, session.seam.host) }
  try {
    return await session.open.engine.rewrite({ text, signal, ...(voice !== undefined ? { voice: voice.pairs } : {}) })
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw error
    logError(error)
    await closeCopyeditEngine().catch(passedOver)
    return { ok: false, sentence: `${row.label} failed: run Copyedit again, or pick another engine in /copyedit.` }
  } finally {
    if (session.open !== undefined) {
      session.idle = startTimeout(() => {
        void inTurn(closeCopyeditEngine).catch(logError)
      }, session.seam.idleMs ?? IDLE_MS)
      session.idle.unref()
    }
  }
}

export function copyeditRewrite(text: string, signal: AbortSignal): Promise<CopyeditReply> {
  return inTurn(() => rewriteNow(text, signal))
}

export function __pinCopyeditForTest(seam: CopyeditSeam): void {
  session.seam = seam
  session.epoch++
}

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getProcessStartTokenAsync } from '../../../daemon/control/ownerWatch.js'
import { nextReconnect, openReconnectLadder, outageCauseWords, type ReconnectLadder } from '../../../engine/requests/reconnectLadder.js'
import { sleep } from '../../../platform/async/sleep.js'
import { acquirePidLock, holderAlive, releasePidLock, type PidLockHolder } from '../../../platform/substrate/pidLock.js'
import { shQuote as q } from '../boxExecution.js'
import { SSH_SAID_NOTHING, sshSaidNothing, type SshTarget } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { execute, runnerSshArgs, stripTerminalControls } from './transport.js'
import { publishRunnerPid } from './workspace.js'

const STEADY_MS = 15_000
export const FOLDER_GONE = 'runner-folder-gone'
const SUPERSEDED = 'runner-follow-superseded'
const STEP_LOST = 'runner-step-lost'
const STREAM_READY = 'mercury-follow-1'
const STREAM_LINE_MAX = 64 * 1024
export class RunnerLost extends Error {}
class FollowStreamError extends Error {}

type FollowerKind = 'agent' | 'ci' | 'attach'

const followerLockPath = (id: string): string => join(hostDirectory(), 'runners', id + '.follower.lock')

function readFollowerKind(path: string): FollowerKind | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { kind?: unknown }
    return parsed.kind === 'agent' || parsed.kind === 'ci' || parsed.kind === 'attach' ? parsed.kind : undefined
  } catch { return undefined }
}

export async function acquireRunnerFollower(id: string, kind: FollowerKind): Promise<() => Promise<void>> {
  const path = followerLockPath(id)
  const owner = randomUUID()
  const claim = await acquirePidLock(path, owner, { liveness: 'assume-alive', extra: { kind } })
  if (!claim.held) {
    const holderKind = readFollowerKind(path)
    const pid = claim.by?.pid ? ` (PID ${claim.by.pid})` : ''
    if (holderKind === 'agent' || holderKind === 'ci') {
      throw new Error(`The terminal that started runner ${id} is still following it${pid}, and a runner has one follower, so this one did not attach. Its lines so far: mercury cloud logs ${id}. Stop it: mercury cloud down ${id}. Ctrl+C in that terminal ends the ${holderKind === 'ci' ? 'run' : 'agent'}.`)
    }
    throw new Error(`Another mercury cloud attach is following runner ${id}${pid}, and a runner has one follower, so this one did not attach. Its lines so far: mercury cloud logs ${id}. To follow here, press Ctrl+C there first; the runner goes on.`)
  }
  return async () => { await releasePidLock(path, owner) }
}

export async function stopRunnerFollower(id: string): Promise<void> {
  const path = followerLockPath(id)
  if (!existsSync(path)) return
  let holder: PidLockHolder | null = null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PidLockHolder>
    if (typeof parsed.pid === 'number' && typeof parsed.owner === 'string') {
      holder = { owner: parsed.owner, pid: parsed.pid, acquiredAt: typeof parsed.acquiredAt === 'number' ? parsed.acquiredAt : 0, ...(typeof parsed.procStart === 'string' ? { procStart: parsed.procStart } : {}) }
    }
  } catch { return }
  if (!holder || holder.pid === process.pid) return
  const token = holder.procStart ? await getProcessStartTokenAsync(holder.pid, holder.procStart) : undefined
  if (!holderAlive(holder, 'assume-dead', token)) return
  if (process.platform !== 'win32') try { process.kill(holder.pid, 'SIGTERM') } catch { return }
  for (let i = 0; i < 50; i++) {
    const live = holder.procStart ? await getProcessStartTokenAsync(holder.pid, holder.procStart) : undefined
    if (!holderAlive(holder, 'assume-dead', live)) return
    await sleep(100)
  }
}

export function detachedWords(vendor: 'box' | 'modal' | 'vast', id: string, lost: RunnerLost, extra?: string): string {
  const tail = extra ? ` ${extra}` : ''
  if (vendor === 'modal') return `${lost.message}. If the sandbox still runs, mercury cloud attach ${id} follows it again; Modal stops a sandbox nobody is connected to after --idle-seconds, so it may already be gone.${tail}`
  if (vendor === 'vast') return `${lost.message}. If the Vast.ai instance still runs, it keeps billing until --max-seconds or mercury cloud down ${id} (mercury cloud ls shows it); mercury cloud attach ${id} follows it again.${tail}`
  return `${lost.message}. The runner goes on until its time limit; mercury cloud attach ${id} follows it again.${tail}`
}

type FollowMode =
  | {
      readonly kind: 'lines'
      readonly file: string
      readonly offset: () => number
      readonly onLines: (lines: string[], bytes: number) => void
    }
  | {
      readonly kind: 'streams'
      readonly outFile: string
      readonly errFile: string
      readonly leaderPidFile: string
      readonly offsets: () => { out: number; err: number }
      readonly onData: (stream: 'stdout' | 'stderr', text: string, bytes: number) => void
    }

type FollowAttempt = { readonly sshArgs: string[]; readonly close?: () => void; readonly ended?: Promise<string> }

type FollowSpec = {
  readonly id: string
  readonly target: SshTarget
  readonly workdir: string
  readonly pidFile: string
  readonly exitFile: string
  readonly mode: FollowMode
  readonly ensureStarted?: string
  readonly prepare?: (strictTarget: SshTarget, signal: AbortSignal) => Promise<FollowAttempt>
  readonly onAttemptError?: (said: string, notes: string) => void
}

type FollowHooks = {
  readonly waiting: (words: string, waitMs: number) => void
  readonly connected?: () => void
  readonly active?: () => boolean
}

function completeUtf8PrefixLength(buf: Buffer): number {
  const len = buf.length
  if (len === 0) return 0
  const last = buf[len - 1]!
  if ((last & 0x80) === 0) return len
  const earliest = Math.max(0, len - 3)
  let leadAt = len - 1
  while (leadAt > earliest && (buf[leadAt]! & 0xc0) === 0x80) leadAt--
  const lead = buf[leadAt]!
  const need = lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0
  if (need === 0) return len
  return len - leadAt < need ? leadAt : len
}

function createStreamFrameParser(onData: (stream: 'stdout' | 'stderr', text: string, bytes: number) => void, onReady: () => void): { push(chunk: Buffer): void; flush(): void; exit(): number | undefined } {
  let header: Buffer = Buffer.alloc(0)
  let ready = false
  let exit: number | undefined
  let stream: 'stdout' | 'stderr' | null = null
  let remaining = 0
  const tail: Record<'stdout' | 'stderr', Buffer> = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }

  const emitPayload = (kind: 'stdout' | 'stderr', slice: Buffer): void => {
    const combined = tail[kind].length > 0 ? Buffer.concat([tail[kind], slice]) : slice
    const valid = completeUtf8PrefixLength(combined)
    if (valid > 0) onData(kind, combined.subarray(0, valid).toString('utf8'), valid)
    tail[kind] = valid < combined.length ? Buffer.from(combined.subarray(valid)) : Buffer.alloc(0)
  }

  return {
    push(chunk: Buffer): void {
      let pos = 0
      while (pos < chunk.length && exit === undefined) {
        if (stream === null) {
          const nl = chunk.indexOf(0x0a, pos)
          const piece = chunk.subarray(pos, nl < 0 ? chunk.length : nl)
          header = header.length > 0 ? Buffer.concat([header, piece]) : piece
          if (header.length > STREAM_LINE_MAX) throw new FollowStreamError('The machine sent a line Mercury’s follower does not know, longer than any it writes; the run was not followed further.')
          if (nl < 0) return
          pos = nl + 1
          const line = header.toString('latin1')
          header = Buffer.alloc(0)
          if (!ready) {
            ready = line.endsWith(STREAM_READY)
            if (ready) onReady()
            continue
          }
          const frame = /^([OEX]) (\d{1,15})$/.exec(line)
          if (!frame) throw new FollowStreamError(`The machine sent a line Mercury’s follower does not know (${stripTerminalControls(line.slice(0, 80))}); the run was not followed further.`)
          const size = Number(frame[2])
          if (frame[1] === 'X') {
            if (size > 255) throw new FollowStreamError(`The machine reported an exit status no command can have (${size}); the run was not followed further.`)
            exit = size
            return
          }
          if (size === 0) continue
          stream = frame[1] === 'O' ? 'stdout' : 'stderr'
          remaining = size
          continue
        }
        const take = Math.min(remaining, chunk.length - pos)
        emitPayload(stream, chunk.subarray(pos, pos + take))
        pos += take
        remaining -= take
        if (remaining === 0) stream = null
      }
    },
    flush(): void {
      for (const kind of ['stdout', 'stderr'] as const) {
        if (tail[kind].length > 0) {
          onData(kind, tail[kind].toString('utf8'), tail[kind].length)
          tail[kind] = Buffer.alloc(0)
        }
      }
    },
    exit: () => exit,
  }
}

function buildFollowScript(spec: FollowSpec): string {
  const start = spec.ensureStarted ? `trap '' HUP\n${spec.ensureStarted}\ntrap - HUP\n` : ''
  const pid = publishRunnerPid(spec.workdir, spec.pidFile)
  let inner: string
  if (spec.mode.kind === 'lines') {
    const f = q(spec.mode.file)
    const ef = q(spec.exitFile)
    const pf = q(spec.pidFile)
    inner = `set -eu; cd ${q(spec.workdir)} 2>/dev/null || { echo ${FOLDER_GONE} >&2; exit 3; }
${start}${pid}
off=${spec.mode.offset()}
emit() { size=$(wc -c < ${f}); if [ "$size" -gt "$off" ]; then tail -c +$((off + 1)) ${f} | head -c $((size - off)); off=$size; fi; }
while [ -f ${f} ] && [ ! -f ${ef} ] && [ "$(cat ${pf} 2>/dev/null)" = "$$" ]; do emit; sleep 1; done
[ -f ${f} ] || { echo ${FOLDER_GONE} >&2; exit 3; }
if [ ! -f ${ef} ] && [ "$(cat ${pf} 2>/dev/null)" != "$$" ]; then echo ${SUPERSEDED} >&2; exit 4; fi
emit
[ -f ${ef} ] && echo "runner-exit $(cat ${ef})" >&2`
  } else {
    const f1 = q(spec.mode.outFile)
    const f2 = q(spec.mode.errFile)
    const ef = q(spec.exitFile)
    const pf = q(spec.pidFile)
    const leader = q(spec.mode.leaderPidFile)
    const { out, err } = spec.mode.offsets()
    inner = `set -eu; cd ${q(spec.workdir)} 2>/dev/null || { echo ${FOLDER_GONE} >&2; exit 3; }
${start}${pid}
f1=${f1}; f2=${f2}; ef=${ef}
o1=${out}; o2=${err}; turns=0
emit() {
  size=$(wc -c < "$f1")
  if [ "$size" -gt "$o1" ]; then n=$((size - o1)); printf 'O %d\\n' "$n"; tail -c +$((o1 + 1)) "$f1" | head -c "$n"; o1=$size; fi
  size=$(wc -c < "$f2")
  if [ "$size" -gt "$o2" ]; then n=$((size - o2)); printf 'E %d\\n' "$n"; tail -c +$((o2 + 1)) "$f2" | head -c "$n"; o2=$size; fi
}
alive() { p=$(cat ${leader} 2>/dev/null) || p=; case $p in ''|*[!0-9]*) [ "$turns" -lt 50 ];; *) kill -0 "$p" 2>/dev/null;; esac; }
echo ${STREAM_READY}
while [ -f "$f1" ] && [ -f "$f2" ] && [ ! -f "$ef" ] && [ "$(cat ${pf} 2>/dev/null)" = "$$" ]; do
  emit; turns=$((turns + 1))
  if [ $((turns % 25)) -eq 0 ] && ! alive && [ ! -f "$ef" ]; then echo ${STEP_LOST} >&2; exit 5; fi
  sleep 0.2
done
[ -f "$f1" ] && [ -f "$f2" ] || { echo ${FOLDER_GONE} >&2; exit 3; }
if [ ! -f "$ef" ] && [ "$(cat ${pf} 2>/dev/null)" != "$$" ]; then echo ${SUPERSEDED} >&2; exit 4; fi
emit
printf 'X %s\\n' "$(cat "$ef")"`
  }
  return `MERCURY_RUNNER_ID=${spec.id} sh -ec ${q(`(setsid sh -ec ${q(inner)})`)}`
}

export async function followRemoteLog(spec: FollowSpec, hooks: FollowHooks, signal: AbortSignal): Promise<number> {
  const strictTarget: SshTarget = { ...spec.target, strictHostKey: true }
  const down = { code: 'SSH_DOWN', words: 'the runner cannot be reached over SSH' }
  let ladder: ReconnectLadder | undefined
  let waited = false
  const ready = (): void => {
    if (!waited) return
    waited = false
    hooks.connected?.()
  }
  for (;;) {
    signal.throwIfAborted()
    if (hooks.active && !hooks.active()) throw new Error(`Runner ${spec.id} was taken down.`)
    const started = Date.now()
    let partial = ''
    let notes = ''
    let exit: number | undefined
    let said = ''
    const parser = spec.mode.kind === 'streams' ? createStreamFrameParser(spec.mode.onData, ready) : undefined
    const cut = new AbortController()
    try {
      const attempt: FollowAttempt = spec.prepare ? await spec.prepare(strictTarget, signal) : { sshArgs: runnerSshArgs(strictTarget) }
      void attempt.ended?.then(why => { cut.abort(new Error(why)) })
      const session = await execute('ssh', [...attempt.sshArgs, buildFollowScript(spec)], {
        signal: AbortSignal.any([signal, cut.signal]),
        ...(parser !== undefined ? { onStdout: chunk => parser.push(chunk) } : {}),
        log: (stream, text) => {
          if (stream === 'stderr') {
            notes += text
            const ended = /^runner-exit (\d+)$/m.exec(notes)
            if (ended) exit = Number(ended[1])
            return
          }
          if (spec.mode.kind === 'lines') {
            const lines = (partial + text).split('\n')
            partial = lines.pop() ?? ''
            if (lines.length > 0) spec.mode.onLines(lines, lines.reduce((bytes, line) => bytes + Buffer.byteLength(line) + 1, 0))
          }
        },
      }).finally(() => attempt.close?.())
      const ended = parser === undefined ? exit : parser.exit()
      if (ended !== undefined) {
        parser?.flush()
        return ended
      }
      said = session.stderr.trim() || (sshSaidNothing('ssh', session.code, session.stderr) ? SSH_SAID_NOTHING : '')
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof FollowStreamError) throw error
      const why: unknown = cut.signal.aborted ? cut.signal.reason : error
      said = why instanceof Error ? why.message : String(why)
    }
    if (hooks.active && !hooks.active()) throw new Error(`Runner ${spec.id} was taken down.`)
    if (/host key verification failed|remote host identification has changed/i.test(said + notes)) throw new Error(`SSH refused the runner’s host key (not saved or changed): ${stripTerminalControls((said || notes).split('\n').at(-1) ?? 'Host key verification failed')}`)
    spec.onAttemptError?.(said, notes)
    if ((said + notes).includes(SUPERSEDED)) throw new Error(`Another terminal is following runner ${spec.id} now, so this one stopped following. The runner goes on there: mercury cloud ls shows it, mercury cloud down ${spec.id} stops it.`)
    if ((said + notes).includes(FOLDER_GONE)) throw new Error(`The runner’s folder ${spec.workdir} is gone: its time limit passed or it was taken down.`)
    if ((said + notes).includes(STEP_LOST)) throw new Error('The command on the machine ended without leaving its exit status: the machine restarted, or something there killed Mercury’s own process around it. It has no verdict.')
    if (Date.now() - started > STEADY_MS) ladder = undefined
    ladder ??= openReconnectLadder(Date.now(), down)
    const wait = nextReconnect(ladder, down, Date.now())
    if (wait.waitMs <= 0) throw new RunnerLost(`${outageCauseWords(down)} after ${ladder.reconnects} reconnects (${said.split('\n').at(-1) ?? 'no words from ssh'})`)
    waited = true
    hooks.waiting(said.split('\n').at(-1) ?? '', wait.waitMs)
    await sleep(wait.waitMs, signal)
  }
}

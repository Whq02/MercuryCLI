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
export class RunnerLost extends Error {}

export type FollowerKind = 'agent' | 'ci' | 'attach'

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
  try { process.kill(holder.pid, 'SIGTERM') } catch { return }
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

export type FollowMode =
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
      readonly offsets: () => { out: number; err: number }
      readonly onData: (stream: 'stdout' | 'stderr', text: string, bytes: number) => void
    }

export type FollowSpec = {
  readonly id: string
  readonly target: SshTarget
  readonly workdir: string
  readonly pidFile: string
  readonly exitFile: string
  readonly mode: FollowMode
  readonly ensureStarted?: string
  readonly prepare?: (strictTarget: SshTarget, signal: AbortSignal) => Promise<string[]>
  readonly onAttemptError?: (said: string, notes: string) => void
}

export type FollowHooks = {
  readonly waiting: (words: string, waitMs: number) => void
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

function createStreamFrameParser(onData: (stream: 'stdout' | 'stderr', text: string, bytes: number) => void): { push(chunk: Buffer): void; flush(): void } {
  let header = Buffer.alloc(0)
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
      while (pos < chunk.length) {
        if (stream === null) {
          const nl = chunk.indexOf(0x0a, pos)
          if (nl < 0) {
            header = Buffer.concat([header, chunk.subarray(pos)])
            return
          }
          const line = (header.length > 0 ? Buffer.concat([header, chunk.subarray(pos, nl)]) : chunk.subarray(pos, nl)).toString('ascii')
          header = Buffer.alloc(0)
          pos = nl + 1
          const match = /^([OE]) (\d+)$/.exec(line)
          if (!match) throw new Error(`Unexpected runner stream header: ${stripTerminalControls(line.slice(0, 80))}`)
          const size = Number(match[2])
          if (size === 0) continue
          stream = match[1] === 'O' ? 'stdout' : 'stderr'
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
    const { out, err } = spec.mode.offsets()
    inner = `set -eu; cd ${q(spec.workdir)} 2>/dev/null || { echo ${FOLDER_GONE} >&2; exit 3; }
${start}${pid}
f1=${f1}; f2=${f2}; ef=${ef}
i=0; while [ $i -lt 40 ] && { [ ! -f "$f1" ] || [ ! -f "$f2" ]; }; do [ -d ${q(spec.workdir)} ] || { echo ${FOLDER_GONE} >&2; exit 3; }; sleep 0.05 2>/dev/null || sleep 1; i=$((i + 1)); done
o1=${out}; o2=${err}
emit() {
  size=$(wc -c < "$f1")
  if [ "$size" -gt "$o1" ]; then n=$((size - o1)); printf 'O %d\\n' "$n"; tail -c +$((o1 + 1)) "$f1" | head -c "$n"; o1=$size; fi
  size=$(wc -c < "$f2")
  if [ "$size" -gt "$o2" ]; then n=$((size - o2)); printf 'E %d\\n' "$n"; tail -c +$((o2 + 1)) "$f2" | head -c "$n"; o2=$size; fi
}
while [ -f "$f1" ] && [ -f "$f2" ] && [ ! -f "$ef" ] && [ "$(cat ${pf} 2>/dev/null)" = "$$" ]; do emit; sleep 0.2 2>/dev/null || sleep 1; done
[ -f "$f1" ] && [ -f "$f2" ] || { echo ${FOLDER_GONE} >&2; exit 3; }
if [ ! -f "$ef" ] && [ "$(cat ${pf} 2>/dev/null)" != "$$" ]; then echo ${SUPERSEDED} >&2; exit 4; fi
emit
[ -f "$ef" ] && echo "runner-exit $(cat "$ef")" >&2`
  }
  return `MERCURY_RUNNER_ID=${spec.id} sh -ec ${q(`(setsid sh -ec ${q(inner)})`)}`
}

export async function followRemoteLog(spec: FollowSpec, hooks: FollowHooks, signal: AbortSignal): Promise<number> {
  const strictTarget: SshTarget = { ...spec.target, strictHostKey: true }
  const down = { code: 'SSH_DOWN', words: 'the runner cannot be reached over SSH' }
  let ladder: ReconnectLadder | undefined
  for (;;) {
    signal.throwIfAborted()
    if (hooks.active && !hooks.active()) throw new Error(`Runner ${spec.id} was taken down.`)
    const started = Date.now()
    let partial = ''
    let notes = ''
    let exit: number | undefined
    let said = ''
    const parser = spec.mode.kind === 'streams' ? createStreamFrameParser(spec.mode.onData) : undefined
    try {
      const sshArgs = spec.prepare ? await spec.prepare(strictTarget, signal) : runnerSshArgs(strictTarget)
      const session = await execute('ssh', [...sshArgs, buildFollowScript(spec)], {
        signal,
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
      })
      if (exit !== undefined) {
        parser?.flush()
        return exit
      }
      said = session.stderr.trim() || (sshSaidNothing('ssh', session.code, session.stderr) ? SSH_SAID_NOTHING : '')
    } catch (error) {
      signal.throwIfAborted()
      said = error instanceof Error ? error.message : String(error)
    }
    if (hooks.active && !hooks.active()) throw new Error(`Runner ${spec.id} was taken down.`)
    if (/host key verification failed|remote host identification has changed/i.test(said + notes)) throw new Error(`SSH refused the runner’s host key (not saved or changed): ${stripTerminalControls((said || notes).split('\n').at(-1) ?? 'Host key verification failed')}`)
    spec.onAttemptError?.(said, notes)
    if ((said + notes).includes(SUPERSEDED)) throw new Error(`Another terminal is following runner ${spec.id} now, so this one stopped following. The runner goes on there: mercury cloud ls shows it, mercury cloud down ${spec.id} stops it.`)
    if ((said + notes).includes(FOLDER_GONE)) throw new Error(`The runner’s folder ${spec.workdir} is gone: its time limit passed or it was taken down.`)
    if (Date.now() - started > STEADY_MS) ladder = undefined
    ladder ??= openReconnectLadder(Date.now(), down)
    const wait = nextReconnect(ladder, down, Date.now())
    if (wait.waitMs <= 0) throw new RunnerLost(`${outageCauseWords(down)} after ${ladder.reconnects} reconnects (${said.split('\n').at(-1) ?? 'no words from ssh'})`)
    hooks.waiting(said.split('\n').at(-1) ?? '', wait.waitMs)
    await sleep(wait.waitMs, signal)
  }
}


import { spawn, type ChildProcess } from 'node:child_process'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { startMicrotask, startTimeout, stopTimeout } from '../../../platform/async/timers.js'

const MAX_LINE_BUFFER_BYTES = 8 * 1024 * 1024
const EXIT_CLOSE_BACKSTOP_MS = 1_500
const STDERR_TAIL_BYTES = 4_096
const KILL_ESCALATION_GRACE_MS = 1_500

export interface NdjsonChildLike {
  write(line: string): boolean | void
  onLine(listener: (line: string) => void): () => void
  onExit(listener: (code: number | null, reason?: string) => void): () => void
  kill(): void
  readonly owned: boolean
  stderrTail?(): string
  killAndWait?(graceMs?: number): Promise<void>
}

export type SpawnImpl = (cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv }) => NdjsonChildLike

export function realNdjsonChild(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv },
): NdjsonChildLike {
  const child: ChildProcess = spawn(cmd, args, {
    windowsHide: true,
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const lineListeners = new Set<(line: string) => void>()
  const exitListeners = new Set<(code: number | null, reason?: string) => void>()
  let settled: { code: number | null; reason?: string } | null = null
  let exitCloseBackstop: NodeJS.Timeout | null = null
  const settle = (code: number | null, reason?: string): void => {
    if (settled) return
    settled = { code, ...(reason !== undefined ? { reason } : {}) }
    if (exitCloseBackstop) {
      stopTimeout(exitCloseBackstop)
      exitCloseBackstop = null
    }
    for (const l of [...exitListeners]) {
      try {
        l(code, reason)
      } catch (error) {
        passedOver(error)
      }
    }
  }
  let buffer = ''
  let discardingOversizedLine = false
  let oversizedLinesDropped = 0
  const deliverLine = (line: string): void => {
    for (const l of [...lineListeners]) {
      try {
        l(line)
      } catch (e) {
        logForDebugging(`[crew/ndjsonChild] line listener threw (ignored): ${e}`)
      }
    }
  }
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk
    let nl = buffer.indexOf('\n')
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (discardingOversizedLine) {
        discardingOversizedLine = false
        oversizedLinesDropped++
        logForDebugging(
          `[crew/ndjsonChild:${cmd}] dropped an oversized line (> ${MAX_LINE_BUFFER_BYTES} bytes buffered) — resynced at the next newline (total dropped: ${oversizedLinesDropped})`,
        )
      } else if (line) {
        deliverLine(line)
      }
      nl = buffer.indexOf('\n')
    }
    if (!discardingOversizedLine && buffer.length > MAX_LINE_BUFFER_BYTES) {
      discardingOversizedLine = true
      buffer = ''
    } else if (discardingOversizedLine) {
      buffer = ''
    }
  })
  let stderrRing = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderrRing = (stderrRing + chunk).slice(-STDERR_TAIL_BYTES)
    logForDebugging(`[crew/ndjsonChild:${cmd}] stderr: ${chunk.slice(0, 200)}`)
  })
  const flushTrailingPartialLine = (): void => {
    const tail = buffer.trim()
    buffer = ''
    if (tail && !discardingOversizedLine) {
      deliverLine(tail)
    }
  }
  let fault: string | undefined
  let started = false
  let reaping: Promise<void> | undefined
  child.once('spawn', () => { started = true })
  const killAndWait = (graceMs = KILL_ESCALATION_GRACE_MS): Promise<void> => {
    if (settled) return Promise.resolve()
    if (reaping) return reaping
    const signal = (sig: NodeJS.Signals): void => {
      if (child.exitCode !== null || child.signalCode !== null) return
      try {
        child.kill(sig)
      } catch (error) {
        passedOver(error)
      }
    }
    reaping = new Promise<void>((resolve, reject) => {
      const escalation = startTimeout(() => signal('SIGKILL'), graceMs)
      escalation.unref?.()
      const hardBound = startTimeout(() => {
        exitListeners.delete(finish)
        if (child.exitCode !== null || child.signalCode !== null) resolve()
        else reject(new Error(`ACP child ${String(child.pid)} did not exit after SIGKILL`))
      }, graceMs + KILL_ESCALATION_GRACE_MS)
      hardBound.unref?.()
      const finish = (): void => {
        exitListeners.delete(finish)
        stopTimeout(escalation)
        stopTimeout(hardBound)
        resolve()
      }
      exitListeners.add(finish)
      signal('SIGTERM')
    })
    return reaping
  }
  const kill = (): void => { void killAndWait().catch(passedOver) }
  const brokenInput = (err: unknown): void => {
    if (settled) return
    fault ??= `stdin error: ${err instanceof Error ? err.message : String(err)}`
    kill()
  }
  child.on('close', code => {
    flushTrailingPartialLine()
    settle(code, fault)
  })
  child.on('exit', code => {
    if (settled || exitCloseBackstop) return
    exitCloseBackstop = startTimeout(() => {
      exitCloseBackstop = null
      flushTrailingPartialLine()
      settle(code, fault)
    }, EXIT_CLOSE_BACKSTOP_MS)
    exitCloseBackstop.unref?.()
  })
  child.on('error', err => {
    const msg = err instanceof Error ? err.message : String(err)
    logForDebugging(`[crew/ndjsonChild:${cmd}] child error: ${msg}`)
    if (!started) settle(null, msg)
    else {
      fault ??= msg
      kill()
    }
  })
  child.stdin?.on('error', brokenInput)
  return {
    write: line => {
      if (settled) return false
      if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) {
        brokenInput('closed')
        return false
      }
      try {
        child.stdin.write(line.endsWith('\n') ? line : `${line}\n`, err => { if (err) brokenInput(err) })
        return true
      } catch (error) {
        brokenInput(error)
        return false
      }
    },
    onLine: listener => {
      lineListeners.add(listener)
      return () => lineListeners.delete(listener)
    },
    onExit: listener => {
      if (settled) {
        const s = settled
        startMicrotask(() => listener(s.code, s.reason))
        return () => {}
      }
      exitListeners.add(listener)
      return () => exitListeners.delete(listener)
    },
    kill,
    killAndWait,
    stderrTail: () => stderrRing,
    owned: true,
  }
}

export function awaitLine(
  child: NdjsonChildLike,
  pred: (parsed: unknown, raw: string) => boolean,
  timeoutMs: number,
): Promise<{ ok: true; parsed: unknown } | { ok: false; reason: string }> {
  return new Promise(resolve => {
    let done = false
    let malformedLines = 0
    const malformedNote = (): string =>
      malformedLines > 0 ? `; ${malformedLines} unparseable line(s) seen` : ''
    const settle = (result: { ok: true; parsed: unknown } | { ok: false; reason: string }): void => {
      if (done) return
      done = true
      stopTimeout(timer)
      unsubLine()
      unsubExit()
      resolve(result)
    }
    const timer = startTimeout(() => {
      settle({ ok: false, reason: `no matching frame within ${timeoutMs}ms${malformedNote()}` })
    }, timeoutMs)
    timer.unref?.()
    const unsubLine = child.onLine(line => {
      if (done) return
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        malformedLines++
        if (malformedLines === 1) {
          logForDebugging(`[crew/ndjsonChild] unparseable frame (first sample): ${line.slice(0, 200)}`)
        }
        return
      }
      if (pred(parsed, line)) {
        settle({ ok: true, parsed })
      }
    })
    const unsubExit = child.onExit((code, reason) => {
      settle({
        ok: false,
        reason: `child exited (${reason ?? `code ${String(code)}`}) before a matching frame${malformedNote()}`,
      })
    })
  })
}

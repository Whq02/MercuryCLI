import { type ChildProcess } from 'node:child_process'
import { endProcessGroup, spawnInOwnGroup } from './processGroup.ts'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createPeer, PeerDeadline, type Peer } from '../../src/daemon/runner-wire/peer.ts'
import type { Capabilities, ElicitationRequestParams, InitializeResult, ParamsOf, PermissionRequestParams, ResultOf } from '../../src/daemon/runner-wire/methods.ts'
import type { Frame } from './rows.ts'
import { silentSeatReport } from './seatForensics.ts'

const PROMPT_DEADLINE_MS = process.platform === 'win32' ? 27_000 : 10_000

export type HostVerb = 'session/claim' | 'session/facts' | 'session/set_model' | 'session/set_effort' | 'session/set_mode' | 'session/set_spawn_switch' | 'session/set_kit' | 'session/rewind' | 'session/pause_gate' | 'session/screen_companion' | 'session/quiesce' | 'session/leave' | 'queue/add' | 'queue/withdraw' | 'turn/interrupt' | 'agent/stop' | 'agent/resume' | 'shell/background' | 'session/send_now' | 'session/board_post' | 'schedule/roster'

export type HostedRunner = {
  child: ChildProcess
  peer: Peer
  rows: Frame[]
  notifications: Array<{ method: string; params: unknown }>
  asks: Array<{ id: number; params: PermissionRequestParams }>
  withdrawn: Set<number>
  stderr: () => string
  exited: Promise<number | null>
  silent(label: string): string | null
  initialize(capabilities?: Partial<Capabilities>, deadlineMs?: number): Promise<InitializeResult>
  request<M extends HostVerb>(method: M, params: ParamsOf<M>, deadlineMs?: number | null): Promise<ResultOf<M>>
  send<M extends HostVerb>(method: M, params: ParamsOf<M>, deadlineMs?: number | null): { id: number; answer: Promise<ResultOf<M>> }
  prompt(content: string, extra?: Record<string, unknown>): Promise<ResultOf<'queue/add'>>
  waitFor(label: string, pred: (row: Frame) => boolean, timeoutMs?: number): Promise<Frame>
  waitForAsk(label: string, timeoutMs?: number): Promise<{ id: number; params: PermissionRequestParams }>
  answerAsk(id: number, answer: ResultOf<'permission/request'>): void
  onAsk(handler: (params: PermissionRequestParams, id: number) => ResultOf<'permission/request'> | Promise<ResultOf<'permission/request'>>): void
  onElicitation(handler: (params: ElicitationRequestParams, id: number) => ResultOf<'elicitation/request'> | Promise<ResultOf<'elicitation/request'>>): void
  elicitations: Array<{ id: number; params: ElicitationRequestParams }>
  end(): void
  stop(graceMs?: number): Promise<number | null>
}

type HostOptions = {
  dist: string
  node: string
  cwd?: string
  home?: string
  env?: Record<string, string | undefined>
  argv?: string[]
  raw?: (line: string) => void
  onRow?: (row: Frame) => void
  onNotification?: (method: string, params: unknown) => void
  report?: (text: string) => void
}

export function scratchHome(prefix = 'runner-host-'): { home: string; cwd: string; env: Record<string, string> } {
  const home = mkdtempSync(join(tmpdir(), prefix))
  const cwd = mkdtempSync(join(tmpdir(), `${prefix}cwd-`))
  mkdirSync(join(home, '.mercury'), { recursive: true })
  return {
    home,
    cwd,
    env: {
      HOME: home,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: join(home, '.mercury'),
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
    },
  }
}

export function featureTraceEnv(): Record<string, string | undefined> {
  const trace = process.env.MERCURY_FEATURE_TRACE
  return trace ? { MERCURY_FEATURE_TRACE: trace, MERCURY_FEATURE_TRACE_PROOF: process.env.MERCURY_FEATURE_TRACE_PROOF || process.argv[1] } : {}
}

export function hostRunner(opts: HostOptions): HostedRunner {
  const scratch = opts.home === undefined ? scratchHome() : null
  const cwd = opts.cwd ?? scratch?.cwd ?? process.cwd()
  const posixPath = dirname(opts.node) === '.' ? (process.env.PATH ?? '/usr/bin:/bin') : `/usr/bin:/bin:${dirname(opts.node)}`
  const env: Record<string, string | undefined> = {
    PATH: process.platform === 'win32' ? process.env.PATH : posixPath,
    ...(scratch?.env ?? {}),
    ...featureTraceEnv(),
    ...(opts.env ?? {}),
  }
  const child = spawnInOwnGroup(opts.node, [opts.dist, 'runner', ...(opts.argv ?? [])], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr!.on('data', chunk => {
    stderr += String(chunk)
  })
  const rows: Frame[] = []
  const notifications: Array<{ method: string; params: unknown }> = []
  const asks: Array<{ id: number; params: PermissionRequestParams }> = []
  const withdrawn = new Set<number>()
  const elicitations: Array<{ id: number; params: ElicitationRequestParams }> = []
  const rowWaiters: Array<{ pred: (row: Frame) => boolean; resolve: (row: Frame) => void }> = []
  const askWaiters: Array<(ask: { id: number; params: PermissionRequestParams }) => void> = []
  let askHandler: ((params: PermissionRequestParams, id: number) => ResultOf<'permission/request'> | Promise<ResultOf<'permission/request'>>) | null = null
  const pendingAsks = new Map<number, { resolve: (answer: ResultOf<'permission/request'>) => void }>()
  if (opts.raw) child.stdout!.on('data', chunk => opts.raw!(String(chunk)))
  const peer = createPeer({ input: child.stdout!, output: child.stdin!, side: 'host', log: () => {} })
  peer.onNotification('row', params => {
    const row = params as Frame
    rows.push(row)
    opts.onRow?.(row)
    for (let i = rowWaiters.length - 1; i >= 0; i--) {
      if (rowWaiters[i]!.pred(row)) rowWaiters.splice(i, 1)[0]!.resolve(row)
    }
  })
  const noted = (method: string, params: unknown): void => {
    notifications.push({ method, params })
    opts.onNotification?.(method, params)
  }
  peer.onNotification('session/applied', params => noted('session/applied', params))
  peer.onNotification('elicitation/complete', params => noted('elicitation/complete', params))
  peer.onNotification('$/cancel_request', params => noted('$/cancel_request', params))
  peer.onRequest('permission/request', (params, ctx) => {
    const ask = { id: ctx.id, params }
    asks.push(ask)
    for (const waiter of askWaiters.splice(0, askWaiters.length)) waiter(ask)
    if (askHandler !== null) return askHandler(params, ctx.id)
    return new Promise<ResultOf<'permission/request'>>(resolve => {
      pendingAsks.set(ctx.id, { resolve })
      ctx.signal.addEventListener(
        'abort',
        () => {
          pendingAsks.delete(ctx.id)
          withdrawn.add(ctx.id)
        },
        { once: true },
      )
    })
  })
  const exited = new Promise<number | null>(resolve => {
    child.on('close', code => resolve(code))
    child.once('error', () => resolve(null))
  })
  const logFile = (() => {
    const argv = opts.argv ?? []
    const at = argv.indexOf('--log-file')
    return at >= 0 ? argv[at + 1] : undefined
  })()
  const report = opts.report ?? ((text: string) => console.log(text))
  const silent = (label: string): string | null => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return null
    const block = `[seat forensics] ${label} — the seat ${child.pid} (${opts.node} ${opts.dist}) is alive and has not answered\n  ${silentSeatReport(child.pid, { logFile }).split('\n').join('\n  ')}`
    report(block)
    return block
  }
  const onDeadline = <T,>(answer: Promise<T>): Promise<T> =>
    answer.catch((error: unknown) => {
      if (error instanceof PeerDeadline) silent(error.message)
      throw error
    })
  const host: HostedRunner = {
    child,
    peer,
    rows,
    notifications,
    asks,
    withdrawn,
    stderr: () => stderr,
    exited,
    silent,
    initialize: (capabilities = {}, deadlineMs = 60_000) =>
      onDeadline(
        peer.request(
          'initialize',
          { protocol: 1, host: { name: 'proof-host', version: '0' }, capabilities: { holds_asks: true, elicitation: false, partial_rows: false, ...capabilities } },
          { deadlineMs },
        ),
      ),
    request: (method, params, deadlineMs) => onDeadline(peer.request(method, params as never, deadlineMs === undefined ? {} : { deadlineMs })) as never,
    send: (method, params, deadlineMs) => {
      const sent = peer.send(method, params as never, deadlineMs === undefined ? {} : { deadlineMs })
      return { id: Number(sent.id), answer: sent.answer as never }
    },
    prompt: (content, extra = {}) => onDeadline(peer.request('queue/add', { type: 'prompt', content, ...extra } as never, { deadlineMs: PROMPT_DEADLINE_MS })),
    waitFor: (label, pred, timeoutMs = 60_000) =>
      new Promise<Frame>((resolve, reject) => {
        const hit = rows.find(pred)
        if (hit !== undefined) return resolve(hit)
        const timer = setTimeout(() => {
          const at = rowWaiters.findIndex(w => w.resolve === done)
          if (at !== -1) rowWaiters.splice(at, 1)
          reject(new Error(`${label}: no such row within ${timeoutMs} ms; rows=${JSON.stringify(rows.map(r => `${String(r.type)}:${String(r.state ?? r.status ?? '')}`))} stderr=${stderr.slice(0, 400)}`))
        }, timeoutMs)
        const done = (row: Frame): void => {
          clearTimeout(timer)
          resolve(row)
        }
        rowWaiters.push({ pred, resolve: done })
      }),
    waitForAsk: (label, timeoutMs = 60_000) =>
      new Promise((resolve, reject) => {
        const open = asks.find(ask => pendingAsks.has(ask.id))
        if (open !== undefined) return resolve(open)
        const timer = setTimeout(() => reject(new Error(`${label}: no permission/request within ${timeoutMs} ms; stderr=${stderr.slice(0, 400)}`)), timeoutMs)
        askWaiters.push(ask => {
          clearTimeout(timer)
          resolve(ask)
        })
      }),
    answerAsk: (id, answer) => {
      const pending = pendingAsks.get(id)
      if (pending === undefined) return
      pendingAsks.delete(id)
      pending.resolve(answer)
    },
    onAsk: handler => {
      askHandler = handler
    },
    onElicitation: handler => {
      peer.onRequest('elicitation/request', (params, ctx) => {
        elicitations.push({ id: ctx.id, params })
        return handler(params, ctx.id)
      })
    },
    elicitations,
    end: () => {
      try {
        child.stdin!.end()
      } catch {
        return
      }
    },
    stop: async (graceMs = 2_000) => {
      host.end()
      const timer = setTimeout(() => endProcessGroup(child), graceMs)
      const code = await exited
      clearTimeout(timer)
      peer.close('the proof stopped the runner')
      return code
    },
  }
  return host
}

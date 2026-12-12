import type { Readable, Writable } from 'node:stream'
import type { LooseRow } from '../../engine/rows/read.js'
import type { InputRow } from '../../engine/rows/vocabulary.js'
import type { Capabilities, HostNotificationName, HostRequestName, InitializeResult, ParamsOf, PermissionAnswer, PermissionRequestParams, ResultOf, SessionAppliedParams } from '../runner-wire/methods.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { createPeer, PeerClosed, type Peer, type RequestOptions } from '../runner-wire/peer.js'
import type { RpcError } from '../runner-wire/errors.js'
import { MERCURY_VERSION } from '../../platform/product/product.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

const SLOW_BOOT_FIRST_MARK_MS = 10_000

function slowBootMarkMs(marks: number): number {
  return SLOW_BOOT_FIRST_MARK_MS * 2 ** marks
}

type SlowMarkWait = 'answered initialize' | 'loaded its claimed session'

function slowBootLine(elapsedMs: number, wait: SlowMarkWait = 'answered initialize'): string {
  return `the runner has not ${wait} after ${Math.round(elapsedMs / 1000)} s — waiting while it lives`
}

export type QueueAck = { accepted: true } | { accepted: false; reason: string }

export class PendingQueueAck extends Error {
  constructor(readonly confirmed: Promise<QueueAck | null>) {
    super('the runner has not confirmed this message')
  }
}

export type QueueAckPolicy = 'bounded' | 'confirm-written'

export type Verb = Exclude<HostRequestName, typeof SESSION_VERBS.initialize.runner.name>

export type HeldAsk = { answer: Promise<PermissionAnswer>; withdraw: (cause?: string) => void }

export type RunnerConnectionHooks = {
  onRow: (row: LooseRow) => void
  onAsk: (params: PermissionRequestParams) => HeldAsk
  onApplied: (params: SessionAppliedParams) => void
  onScheduleEdit?: (params: ParamsOf<typeof SESSION_VERBS.scheduleEdit.runner.name>) => ResultOf<typeof SESSION_VERBS.scheduleEdit.runner.name> | Promise<ResultOf<typeof SESSION_VERBS.scheduleEdit.runner.name>>
  onCloudSeatAsk?: (params: ParamsOf<typeof SESSION_VERBS.answerCloudSeatAsk.runner.name>, signal: AbortSignal) => ResultOf<typeof SESSION_VERBS.answerCloudSeatAsk.runner.name> | Promise<ResultOf<typeof SESSION_VERBS.answerCloudSeatAsk.runner.name>>
  onProtocolError: (error: RpcError) => void
  log: (line: string) => void
}

type RunnerEnds = { input: Readable; output: Writable }

export interface RunnerDoor {
  readonly closed: boolean
  send<M extends Verb>(method: M, params: ParamsOf<M>, opts?: RequestOptions): { id: number; answer: Promise<ResultOf<M>> }
  request<M extends Verb>(method: M, params: ParamsOf<M>, opts?: RequestOptions): Promise<ResultOf<M>>
  notify<M extends HostNotificationName>(method: M, params: ParamsOf<M>): void
  deliver(row: InputRow, policy?: QueueAckPolicy): Promise<QueueAck>
}

export class RunnerConnection implements RunnerDoor {
  readonly peer: Peer
  readonly initialized: Promise<InitializeResult | null>
  readonly startedAt: number
  private readonly hooks: RunnerConnectionHooks
  private bootMark: ReturnType<typeof setTimeout> | null = null
  private loaded: Promise<boolean> = Promise.resolve(true)
  private loadStartedAt: number | null = null

  constructor(ends: RunnerEnds, capabilities: Capabilities, hooks: RunnerConnectionHooks) {
    this.hooks = hooks
    this.startedAt = Math.floor(performance.now())
    this.peer = createPeer({ input: ends.input, output: ends.output, side: 'host', log: hooks.log, onProtocolError: error => hooks.onProtocolError(error) })
    this.peer.onNotification(SESSION_VERBS.row.runner.name, row => hooks.onRow(row as LooseRow))
    this.peer.onNotification(SESSION_VERBS.sessionApplied.runner.name, params => hooks.onApplied(params))
    this.peer.onRequest(SESSION_VERBS.answerAsk.runner.name, (params, ctx) => {
      const held = hooks.onAsk(params)
      ctx.signal.addEventListener(
        'abort',
        () => {
          if (this.peer.closed) return
          const reason = ctx.signal.reason
          held.withdraw(typeof reason === 'string' && reason !== '' ? reason : undefined)
        },
        { once: true },
      )
      return held.answer
    })
    if (hooks.onScheduleEdit) this.peer.onRequest(SESSION_VERBS.scheduleEdit.runner.name, params => hooks.onScheduleEdit!(params))
    if (hooks.onCloudSeatAsk) this.peer.onRequest(SESSION_VERBS.answerCloudSeatAsk.runner.name, (params, ctx) => hooks.onCloudSeatAsk!(params, ctx.signal))
    this.armBootMark(0)
    this.initialized = this.peer
      .request(SESSION_VERBS.initialize.runner.name, { protocol: 1, host: { name: 'mercury-daemon', version: MERCURY_VERSION }, capabilities })
      .catch((error: unknown) => {
        hooks.log(`the runner did not answer initialize: ${error instanceof Error ? error.message : String(error)}`)
        return null
      })
      .finally(() => this.clearBootMark())
  }

  private armBootMark(marks: number, since: number = this.startedAt, wait: SlowMarkWait = 'answered initialize'): void {
    const due = since + slowBootMarkMs(marks) - Math.floor(performance.now())
    this.bootMark = startTimeout(() => {
      this.bootMark = null
      if (this.peer.closed) return
      this.hooks.log(slowBootLine(Math.floor(performance.now()) - since, wait))
      this.armBootMark(marks + 1, since, wait)
    }, Math.max(0, due))
    this.bootMark.unref?.()
  }

  private clearBootMark(): void {
    if (this.bootMark !== null) stopTimeout(this.bootMark)
    this.bootMark = null
  }

  get bootMs(): number {
    return Math.floor(performance.now()) - this.startedAt
  }

  get loadMs(): number {
    return this.loadStartedAt === null ? 0 : Math.floor(performance.now()) - this.loadStartedAt
  }

  sessionLoaded(): Promise<boolean> {
    const since = Math.floor(performance.now())
    this.loadStartedAt = since
    this.clearBootMark()
    this.armBootMark(0, since, 'loaded its claimed session')
    const loaded = this.peer
      .request(SESSION_VERBS.sessionFacts.runner.name, {}, { deadlineMs: 120_000 })
      .then(
        () => true,
        (error: unknown) => {
          this.hooks.log(`the runner did not load its claimed session: ${error instanceof Error ? error.message : String(error)}`)
          return false
        },
      )
      .finally(() => this.clearBootMark())
    this.loaded = loaded
    return loaded
  }

  get closed(): boolean {
    return this.peer.closed
  }

  send<M extends Verb>(method: M, params: ParamsOf<M>, opts: RequestOptions = {}): { id: number; answer: Promise<ResultOf<M>> } {
    return this.peer.send(method, params, opts)
  }

  request<M extends Verb>(method: M, params: ParamsOf<M>, opts: RequestOptions = {}): Promise<ResultOf<M>> {
    return this.peer.request(method, params, opts)
  }

  notify<M extends HostNotificationName>(method: M, params: ParamsOf<M>): void {
    this.peer.notify(method, params)
  }

  async deliver(row: InputRow, policy: QueueAckPolicy = 'bounded'): Promise<QueueAck> {
    if (this.peer.closed) return { accepted: false, reason: 'the runner connection is closed' }
    if ((await this.initialized) === null) return { accepted: false, reason: 'the runner did not initialize' }
    if (!(await this.loaded)) return { accepted: false, reason: 'the runner did not load the session' }
    return new Promise<QueueAck>((resolve, reject) => {
      const onWrittenDeadline = (): void => reject(new PendingQueueAck(confirmed))
      const confirmed: Promise<QueueAck | null> = this.peer.request(SESSION_VERBS.sendWords.runner.name, row, policy === 'confirm-written' && row.id !== undefined ? { onWrittenDeadline } : {}).catch((error: unknown) => {
        if (error instanceof PeerClosed && error.frameWritten) return null
        return { accepted: false as const, reason: error instanceof Error ? error.message : String(error) }
      })
      void confirmed.then(answer => {
        if (answer === null) return onWrittenDeadline()
        if (!answer.accepted) this.hooks.log(`queue/add was not accepted: ${answer.reason}`)
        resolve(answer)
      })
    })
  }

  close(reason: string): void {
    this.clearBootMark()
    this.peer.close(reason)
  }
}

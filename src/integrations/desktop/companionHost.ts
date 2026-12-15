import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { EngineConnectorV1 } from '../../engine/connector/types.js'
import { createSeatReceiptMessage } from '../../engine/message-shapes/systemMessages.js'
import { frameOf, readFromBar, type CompanionLine, type CompanionRest, type FromBar, type ToBar } from './companionWire.js'
import type { DesktopCompanionLaunch, DesktopDriver, DesktopPoint } from './driver.js'

export const COMPANION_GRACE_MS = 3000
export const COMPANION_END_MS = 1000
export const COMPANION_RECEIPTS = 2
const KEYS_PER_CALL = 64
const NOT_STARTED = 'Computer Pilot could not start this time. It starts again the next time Mercury uses your screen.'

export interface CompanionScreen {
  launch: DesktopCompanionLaunch
  driver: DesktopDriver
}

export interface CompanionHostNeeds extends CompanionScreen {
  session: EngineConnectorV1
  interrupt(session: EngineConnectorV1): boolean
  rest(): CompanionRest
  shortcut(): string | null
  turnOff(): Promise<void>
  keepRest(rest: CompanionRest): void
}

type Phase = 'starting' | 'marking' | 'protecting' | 'shown'
type Answer = 'accepted' | 'pending' | 'refused'

interface Line {
  clientMessageId: string
  text: string
  calling: boolean
  answered: Answer | null
  asked: boolean
  told: Answer | null
}

interface Live {
  child: ChildProcessByStdio<Writable, Readable, null>
  phase: Phase
  lines: Map<number, Line>
  lastId: number
  linesSent: string | null
  display: string | null
  hint: DesktopPoint | null
  ending: boolean
}

function endChild(child: Live['child']): Promise<void> {
  const alive = (): boolean => child.exitCode === null && child.signalCode === null
  if (!alive()) return Promise.resolve()
  return new Promise(resolve => {
    const term = startTimeout(() => {
      if (alive()) child.kill('SIGTERM')
    }, COMPANION_END_MS / 2)
    const kill = startTimeout(() => {
      if (alive()) child.kill('SIGKILL')
    }, COMPANION_END_MS)
    term.unref?.()
    kill.unref?.()
    const finish = (): void => {
      stopTimeout(term)
      stopTimeout(kill)
      child.off('exit', finish)
      child.off('close', finish)
      child.off('error', failedStart)
      resolve()
    }
    function failedStart(): void {
      if (child.pid === undefined) finish()
    }
    child.once('exit', finish)
    child.once('close', finish)
    child.once('error', failedStart)
    child.stdin.end()
  })
}

export class CompanionHost {
  private live: Live | null = null
  private drained: Promise<void> = Promise.resolve()
  private disposed = false
  private grace: ReturnType<typeof setTimeout> | null = null
  private saidNotStarted = false
  private held = false
  private lines: CompanionLine[] = []
  private work: DesktopPoint | null = null
  private keys: number[] = []
  private keysInFlight = false
  private readonly unregister: () => void
  private readonly unwatch: () => void

  constructor(private readonly needs: CompanionHostNeeds) {
    this.unregister = registerCleanup(() => this.dispose())
    this.unwatch = needs.session.subscribeRecords(() => this.landed())
  }

  hold(active: boolean): void {
    if (this.disposed || active === this.held) return
    this.held = active
    if (active) {
      this.clearGrace()
      if (this.live === null) this.start()
      else this.told({ type: 'held', active: true })
      return
    }
    if (this.live === null) return
    if (this.live.phase !== 'shown') {
      this.work = null
      this.end('close')
      return
    }
    this.told({ type: 'held', active: false })
    this.grace = startTimeout(() => {
      this.grace = null
      this.work = null
      this.end('close')
    }, COMPANION_GRACE_MS)
  }

  setLines(lines: CompanionLine[]): void {
    this.lines = lines
    this.sendLines()
  }

  workAt(point: DesktopPoint): void {
    if (!this.held) return
    this.work = point
    const live = this.live
    if (live?.phase !== 'shown') return
    this.told({ type: 'avoid', x: point.x, y: point.y })
    void this.follow(live, point)
  }

  private async follow(live: Live, to: DesktopPoint): Promise<void> {
    if (live.display === null) return
    const displays = await this.needs.driver.displays()
    if (!displays.ok || this.live !== live) return
    if (!displays.value.displays.some(d => d.id === live.display)) {
      this.end('close')
      return
    }
    const now = displays.value.displays.find(d => to.x >= d.originX && to.x < d.originX + d.width && to.y >= d.originY && to.y < d.originY + d.height)?.id
    if (now === undefined || now === live.display) return
    this.restart()
  }

  restart(): void {
    if (this.live === null) return
    this.end('close')
    if (this.held) this.start()
  }

  dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      this.end('ended')
      this.unregister()
      this.unwatch()
    }
    return this.drained
  }

  private clearGrace(): void {
    if (this.grace === null) return
    stopTimeout(this.grace)
    this.grace = null
  }

  private start(): void {
    let child: ChildProcessByStdio<Writable, Readable, null>
    try {
      child = spawn(this.needs.launch.command, this.needs.launch.args, { stdio: ['pipe', 'pipe', 'ignore'], env: subprocessEnv({ stripProviderCredentials: true }), windowsHide: true })
    } catch (error) {
      logForDebugging(`computer companion: it could not start (${error instanceof Error ? error.message : String(error)})`, { level: 'warn' })
      this.notStarted()
      return
    }
    const live: Live = { child, phase: 'starting', lines: new Map(), lastId: 0, linesSent: null, display: null, hint: this.work, ending: false }
    this.live = live
    child.stdin.on('error', passedOver)
    child.on('error', error => {
      logForDebugging(`computer companion: ${error.message}`, { level: 'warn' })
      this.gone(live)
    })
    child.on('exit', () => this.gone(live))
    createInterface({ input: child.stdout }).on('line', row => {
      if (this.live !== live) return
      const frame = readFromBar(row)
      if ('refused' in frame) {
        logForDebugging(`computer companion: ${frame.refused} — it is closed`, { level: 'warn' })
        if (live.phase === 'shown') this.end('close')
        else this.notStarted()
        return
      }
      void this.take(live, frame).catch(error => {
        passedOver(error)
        if (this.live === live && live.phase !== 'shown') this.notStarted()
      })
    })
    const rest = this.needs.rest()
    const shortcut = this.needs.shortcut()
    this.tell({ type: 'hello', edge: rest.edge, fraction: rest.fraction, ...(this.work === null ? {} : { work: { x: this.work.x, y: this.work.y } }), ...(shortcut === null ? {} : { shortcut }) })
  }

  private async take(live: Live, frame: FromBar): Promise<void> {
    if (live.phase !== 'shown' && frame.type !== 'ready' && frame.type !== 'probe') {
      logForDebugging(`computer companion: ${frame.type} came before it was shown — it is closed`, { level: 'warn' })
      return this.notStarted()
    }
    switch (frame.type) {
      case 'ready': {
        if (live.phase !== 'starting') return this.notStarted()
        live.phase = 'marking'
        this.tell({ type: 'mark' })
        const displays = await this.needs.driver.displays()
        if (this.live !== live || !displays.ok) return
        live.display = displays.value.displays.find(d => frame.x >= d.originX && frame.x < d.originX + d.width && frame.y >= d.originY && frame.y < d.originY + d.height)?.id ?? null
        return
      }
      case 'visible':
        return
      case 'probe':
        return this.probe(live, frame.protected)
      case 'took':
        return this.took(frame.at)
      case 'invalidated':
        this.end(null)
        return
      case 'send':
        return this.send(live, frame.id, frame.text)
      case 'off':
        return this.needs.turnOff()
      case 'stop':
        this.told({ type: 'stopped', applied: this.needs.interrupt(this.needs.session) })
        return
      case 'rest':
        this.needs.keepRest({ edge: frame.edge as CompanionRest['edge'], fraction: frame.fraction })
        return
    }
  }

  private probe(live: Live, protectedPane: boolean): void {
    if (live.phase !== (protectedPane ? 'protecting' : 'marking')) return this.notStarted()
    if (!protectedPane) {
      live.phase = 'protecting'
      this.tell({ type: 'protect' })
      return
    }
    live.phase = 'shown'
    this.tell({ type: 'show' })
    this.sendLines()
    if (this.work !== null && this.work !== live.hint) {
      this.told({ type: 'avoid', x: this.work.x, y: this.work.y })
      void this.follow(live, this.work)
    }
  }

  private took(at: number): void {
    this.keys.push(at)
    if (!this.keysInFlight) void this.sendKeys()
  }

  private async sendKeys(): Promise<void> {
    this.keysInFlight = true
    while (this.keys.length > 0) {
      const took = this.keys.splice(0, KEYS_PER_CALL)
      await this.needs.session.screenCompanion(took).catch(passedOver)
    }
    this.keysInFlight = false
  }

  private send(live: Live, id: number, text: string): void {
    const known = live.lines.get(id)
    if (known !== undefined) {
      known.asked = true
      if (known.calling) return
      if (this.receiptOf(known) === 'accepted') return this.settle(id, known)
      return this.deliver(live, id, known)
    }
    if (id <= live.lastId) {
      this.told({ type: 'refused', id })
      return
    }
    live.lastId = id
    const line: Line = { clientMessageId: randomUUID(), text, calling: false, answered: null, asked: true, told: null }
    live.lines.set(id, line)
    for (const old of [...live.lines.keys()].sort((a, b) => b - a).slice(COMPANION_RECEIPTS)) live.lines.delete(old)
    this.deliver(live, id, line)
  }

  private deliver(live: Live, id: number, line: Line): void {
    line.calling = true
    void this.needs.session
      .sendWords(line.text, { clientMessageId: line.clientMessageId })
      .then(receipt => receipt.state, (): Answer => 'refused')
      .then(answer => {
        line.calling = false
        line.answered = answer
        if (this.live === live && live.lines.get(id) === line) this.settle(id, line)
      })
  }

  private receiptOf(line: Line): Answer | null {
    return this.needs.session.tookSentLine(line.clientMessageId) ? 'accepted' : line.answered
  }

  private settle(id: number, line: Line): void {
    const receipt = this.receiptOf(line)
    if (receipt === null || line.told === 'accepted') return
    const answering = line.asked && !line.calling
    if (receipt === line.told && !answering) return
    if (answering) line.asked = false
    line.told = receipt
    this.told({ type: receipt, id })
  }

  private landed(): void {
    const live = this.live
    if (live === null) return
    for (const [id, line] of live.lines) this.settle(id, line)
  }

  private sendLines(): void {
    const live = this.live
    if (live?.phase !== 'shown') return
    const stamp = JSON.stringify(this.lines)
    if (stamp === live.linesSent) return
    live.linesSent = stamp
    this.told({ type: 'lines', items: this.lines })
  }

  private notStarted(): void {
    this.end('close')
    if (this.saidNotStarted) return
    this.saidNotStarted = true
    this.needs.session.addDisplayRow?.(createSeatReceiptMessage(NOT_STARTED, 'warning'))
  }

  private told(message: ToBar): void {
    if (this.live?.phase === 'shown') this.tell(message)
  }

  private tell(message: ToBar): void {
    const live = this.live
    if (live === null || live.ending || live.child.stdin.destroyed) return
    live.child.stdin.write(frameOf(message))
  }

  private end(last: 'close' | 'ended' | null): void {
    this.clearGrace()
    const live = this.live
    if (live === null) return
    if (last !== null) this.tell({ type: last })
    live.ending = true
    this.gone(live)
    this.drained = Promise.all([this.drained, endChild(live.child)]).then(() => undefined)
  }

  private gone(live: Live): void {
    if (this.live !== live) return
    this.live = null
    if (!live.ending && live.phase !== 'shown') this.notStarted()
  }
}

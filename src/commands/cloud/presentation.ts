import { shQuote } from '../../models/hosting/boxExecution.js'
import { listBoxes, readBox } from '../../models/hosting/boxes.js'
import { modalComputeRate, runnerComputeSeconds } from '../../models/hosting/costs.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { formatDuration } from '../../platform/text/format.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { stringWidth } from '../../screen/renderer/stringWidth.js'

interface Stream { isTTY?: boolean; columns: number; write(words: string): unknown; cursorTo(col: number): unknown; clearLine(dir: 0): unknown }
type CiPlan = { target: string; vendor: 'box' | 'modal'; capUsd?: number; shards: number; command: string[] }
type CiRow =
  | { type: 'lease'; runner: string; expiresAt: string; pricePerHour?: number }
  | { type: 'runtime'; mode: string; commit: string; shards: number; parallel: number }
  | { type: 'build' | 'log'; text: string; shard?: number }
  | { type: 'start'; shard: number }
  | { type: 'verdict'; shard: number; wallMs: number; code: number }
  | { type: 'finished'; reason: string; elapsedMs: number; estimatedComputeUsd: number }

export function cloudOutputArgs(args: string[], tty = process.stdout.isTTY === true): { args: string[]; readable: boolean } {
  const boundary = args.indexOf('--')
  const options = boundary < 0 ? args : args.slice(0, boundary)
  if (!options.includes('--json')) return { args, readable: tty }
  return { args: [...options.filter(arg => arg !== '--json'), ...args.slice(options.length)], readable: false }
}

const terminalText = (text: string): string => stripTerminalControls(text).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')
const inline = (text: string): string => terminalText(text).replace(/[\s\u2028\u2029]+/gu, ' ')
const arg = (value: string): string => /^[a-zA-Z0-9_./:=+-]+$/.test(value) ? value : shQuote(inline(value))
const money = (value: number): string => '$' + value.toFixed(2)
const clock = (iso: string): string => { const d = new Date(iso); return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':') }
const durationLimit = (s: number): string => s % 60 === 0 ? `${s / 60} min` : `${s}s`
const join = (facts: string[]): string => facts.filter(Boolean).join(' · ')

class CloudTerminal {
  private painted = false
  private timer?: NodeJS.Timeout
  private readonly redraw: boolean

  constructor(private readonly out: Stream) {
    this.redraw = out.isTTY === true && process.env.TERM !== 'dumb' && out.columns > 1 && typeof out.cursorTo === 'function' && typeof out.clearLine === 'function'
  }

  private clear(): void {
    if (!this.painted) return
    this.out.cursorTo(0)
    this.out.clearLine(0)
    this.painted = false
  }

  line(words: string): void {
    this.clear()
    this.out.write(terminalText(words) + '\n')
  }

  paint(render: (width: number) => string): void {
    this.clear()
    const words = render(Math.max(1, (this.out.columns || 80) - 1))
    if (!this.redraw) { this.line(words); return }
    this.out.write(words)
    this.painted = true
  }

  wait(render: (width: number) => string): void {
    this.stop()
    this.paint(render)
    this.timer = startInterval(() => this.paint(render), this.redraw ? 1000 : 30_000)
    this.timer.unref()
  }

  refresh(render: (width: number) => string): void {
    if (this.redraw) this.paint(render)
  }

  stop(): void {
    stopInterval(this.timer)
    this.timer = undefined
    this.clear()
  }
}

export class CloudCiPresentation {
  private readonly terminal: CloudTerminal
  private readonly flags: string[]
  private target = ''
  private command = ''
  private modal = false
  private started = 0
  private lastOutput = 0
  private step = ''
  private ctrl = ''
  private id = ''
  private expires = ''
  private rate?: number
  private life = 3600
  private parts = 1
  private active = 0
  private passed = 0
  private ended = 0
  private fragments = new Map<number, string>()
  private finish?: Extract<CiRow, { type: 'finished' }>

  constructor(rest: string[], out: Stream = process.stdout, private readonly tell: (words: string) => void = words => process.stderr.write(words + '\n'), private readonly now: () => number = Date.now) {
    this.terminal = new CloudTerminal(out)
    this.flags = rest.slice(0, rest.indexOf('--'))
  }

  private flag(name: string): string | undefined {
    for (let i = 0; i < this.flags.length; i += 2) if (this.flags[i] === name) return this.flags[i + 1]
    return undefined
  }

  private readonly status = (width: number): string => {
    const now = this.now(), ms = Math.max(0, now - this.started), age = formatDuration(ms)
    const elapsed = this.step.endsWith('…') ? ' ' + age : ' · ' + age
    const room = Math.max(1, width - stringWidth(this.target + ' · ' + elapsed))
    const facts = [this.target, truncateToWidth(this.step, room) + elapsed]
    const billed = this.rate === undefined ? '' : `~${money(this.rate * Math.min(ms / 1000, this.life) / 3600)} so far`
    const quiet = this.active && now - this.lastOutput >= 10_000 ? `quiet ${formatDuration(now - this.lastOutput)}` : ''
    for (const fact of [billed, quiet, this.ctrl]) if (fact) {
      if (stringWidth(join([...facts, fact])) > width) break
      facts.push(fact)
    }
    return truncateToWidth(join(facts), width)
  }

  private phase(step: string, ctrl = this.modal ? 'Ctrl+C ends the sandbox' : 'Ctrl+C stops it'): void {
    this.step = step; this.ctrl = ctrl
    this.terminal.wait(this.status)
  }

  async confirm(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    this.target = plan.target
    this.modal = plan.vendor === 'modal'
    this.command = truncateToWidth(plan.command.map(arg).join(' '), 60)
    this.parts = plan.shards
    if (!this.modal) {
      const name = this.target.slice(4), box = readBox(name)
      if (!box) {
        const names = listBoxes().filter(b => b.kind === 'ssh' && b.os === 'linux').map(b => b.name)
        throw new Error(`No computer is saved as ${name}. Save one: mercury host add ${name} --ssh HOST --os linux [--user USER] [--port PORT] [--key PATH]` + (names.length ? '\nSaved: ' + names.join(', ') : ''))
      }
      if (!box.target || box.os !== 'linux') throw new Error('Choose a registered Linux SSH computer with box:NAME.')
    }
    const parallel = Number(this.flag('--parallel') ?? Math.min(4, this.parts))
    this.life = runnerComputeSeconds(plan.capUsd ?? 0, this.modal ? modalComputeRate : 0, Number(this.flag('--max-seconds') ?? 3600) * 1000)
    const amount = Math.min(plan.capUsd ?? 0, Math.ceil(modalComputeRate * this.life / 36) / 100)
    const most = Number(amount.toFixed(2)) === amount ? money(amount) : '$' + String(amount)
    const card = [join([`Run on ${this.target}`, this.command, this.parts > 1 ? `${this.parts} parts, ${parallel} at a time` : '']),
      'SENDS · every file of this commit and your changes to tracked files, secrets in them included · not its history, no untracked file, nothing from outside this repository',
      this.modal ? `BILLS · Modal bills your account for a sandbox · ${money(modalComputeRate)}/hr · at most ${most} of compute: Modal stops it after ${durationLimit(this.life)} · a volume and network are extra` : `BILLS · nothing new · ${this.target} is a machine you already run`,
      this.modal ? 'ENDS · when the command ends, on Ctrl+C, or when Modal stops it, with this computer on or off' : `ENDS · when the command ends, on Ctrl+C, or after ${durationLimit(this.life)} · Mercury removes its folder and the machine stays on`,
    ]
    this.tell(card.join('\n'))
    if (ask && !await ask(this.modal ? `Rent a Modal sandbox (at most ${most} of compute) and run ${this.command}?` : `Run ${this.command} on ${this.target}?`)) return false
    this.started = this.lastOutput = this.now()
    this.phase(this.modal ? 'renting a sandbox…' : 'connecting…', this.modal ? 'Ctrl+C ends it' : 'Ctrl+C stops · nothing has started')
    return true
  }

  private log(shard: number, text: string, flush = false): void {
    const prefix = this.parts > 1 && shard >= 0 ? `${shard + 1}│ ` : ''
    const lines = ((this.fragments.get(shard) ?? '') + text).split('\n')
    const tail = lines.pop()!
    for (const line of lines) this.terminal.line(prefix + line.replace(/\r$/, ''))
    if ((flush || tail.length >= 65536) && tail) { this.terminal.line(prefix + tail); this.fragments.delete(shard) }
    else if (tail) this.fragments.set(shard, tail)
    else this.fragments.delete(shard)
  }

  readonly write = (line: string): void => {
    const r = JSON.parse(line) as CiRow
    const say = (words: string): void => this.terminal.line(this.target + ' · ' + words)
    switch (r.type) {
      case 'lease':
        this.id = r.runner; this.rate = r.pricePerHour; this.expires = r.expiresAt
        say(this.modal && this.rate !== undefined ? `sandbox rented · ${money(this.rate)}/hr · Modal stops it by ${clock(this.expires)} · runner ${this.id}` : `connected · runner ${this.id} · ends by ${clock(this.expires)}`)
        this.phase('sending your commit…'); break
      case 'runtime': {
        const image = this.flag('--image')
        const runtime = r.mode === 'bare-ssh' ? 'runs on the machine itself' : r.mode === 'dockerfile' ? 'runs in an image built from its Dockerfile' : r.mode === 'devcontainer' ? 'runs in the repository’s devcontainer' : image ? `runs in the image ${image}` : 'runs in a container'
        say(join([`commit ${r.commit.slice(0, 7)} sent with your tracked changes`, runtime, r.shards > 1 ? `${r.shards} parts, ${r.parallel} at a time` : '']))
        if (r.mode === 'dockerfile') this.phase('building the image…')
        break
      }
      case 'log': case 'build':
        this.lastOutput = this.now(); this.log(r.shard ?? -1, r.text); this.terminal.refresh(this.status); break
      case 'start':
        this.log(-1, '', true); this.active++; this.lastOutput = this.now()
        if (this.parts > 1) say(`part ${r.shard + 1} of ${this.parts} started`)
        this.phase(this.parts === 1 ? `running ${this.command}` : `running ${this.active} of ${this.parts} parts`, this.modal ? 'Ctrl+C ends the sandbox' : this.parts === 1 ? 'Ctrl+C stops it' : 'Ctrl+C stops them'); break
      case 'verdict':
        this.log(r.shard, '', true); this.active--; this.ended++; if (r.code === 0) this.passed++
        say(`${this.parts === 1 ? this.command : `part ${r.shard + 1} of ${this.parts}`} ${r.code === 0 ? 'passed' : 'failed · exit ' + r.code} · ${formatDuration(r.wallMs)}`)
        if (this.ended === this.parts) this.phase(this.modal ? 'ending the sandbox…' : 'removing Mercury’s folder…', '')
        else { this.step = `running ${this.active} of ${this.parts} parts`; this.terminal.refresh(this.status) }
        break
      case 'finished': this.finish = r; this.terminal.stop(); break
    }
  }

  readonly print = (text: string): void => {
    this.terminal.stop()
    if (this.finish && text === this.finish.reason) return
    const need = text.match(/^ssh exited \d+: (Install Docker on the runner for --image|Install Docker on the runner for this Dockerfile|Install devcontainer CLI on the runner for this repo)/)
    if (need) {
      const dev = need[1]!.startsWith('Install devcontainer')
      this.terminal.line(join([this.target, dev ? 'this repository has a devcontainer, and the machine has no devcontainer tool' : need[1]!.endsWith('--image') ? '--image needs Docker, and the machine has none' : 'this repository has a Dockerfile, and the machine has no Docker', 'nothing ran']))
      this.terminal.line(dev ? 'Install it there (npm install -g @devcontainers/cli), or run on the machine itself: --runtime bare-ssh' : 'Install Docker there, or run on the machine itself: --runtime bare-ssh'); return
    }
    if (text.startsWith(`Runner ${this.id} teardown is unconfirmed.`) && this.id) {
      const cause = text.trim().split('\n').at(-1)!.replace(/^.*before renting again: /u, '').replace(/^(?:Error: )?(?:ssh exited \d+: )?/u, '')
      this.terminal.line(join([this.target, this.modal ? 'could not confirm the sandbox ended' : 'could not confirm the cleanup', cause]))
      this.terminal.line(join([this.target, this.modal ? `if it still runs it bills ${money(this.rate!)}/hr until Modal stops it, by ${clock(this.expires)} at the latest` : `Mercury’s folder /tmp/mercury-${this.id} may still be there with its processes · a watchdog on the machine removes them by ${clock(this.expires)}`]))
      this.terminal.line(`Try again: mercury cloud down ${this.id}`); return
    }
    if (text === 'Give --cap-usd for the Modal compute rental.') text = 'Give --cap-usd USD: the most Modal may bill for this sandbox’s compute. Nothing was rented.'
    else if (text.startsWith('Choose box:NAME or modal:im-ID.')) text = 'Give --target box:NAME (a Linux machine saved with mercury host add) or --target modal:im-ID (a Modal image). Nothing was started.'
    else if (text.startsWith('cloudRunners.mode is ask,')) text = 'Cloud runners are set to ask, and there is no terminal here to ask at, so mercury cloud ci started nothing. Run it in a terminal of your own.'
    else if (text.startsWith('This needs your own yes.')) text = 'Starting a cloud runner needs your own yes, so mercury cloud ci started nothing. Run it in a terminal of your own, outside a Mercury session.'
    this.terminal.line(text)
  }

  close(): void {
    this.terminal.stop()
    for (const shard of this.fragments.keys()) this.log(shard, '', true)
    const r = this.finish
    if (!r) return
    const reason = r.reason, state = reason === 'cancelled' ? 'stopped by Ctrl+C' : reason === 'deadline' ? 'stopped at its time limit' : reason === 'operator' ? 'stopped by mercury cloud down' : this.parts > 1 && (reason === 'completed' || reason === 'failed') ? `${this.passed} of ${this.parts} parts passed` : reason === 'completed' ? 'done' : reason
    const after = this.modal ? `the sandbox is ended · ~${money(r.estimatedComputeUsd)} of compute` + (reason === 'completed' || reason === 'failed' ? ' · a volume and network are extra' : '') : (reason === 'cancelled' && this.active ? 'the command was killed there · ' : '') + 'Mercury’s folder is removed · the machine stays on'
    this.terminal.line(join([this.target, state, formatDuration(r.elapsedMs), after]))
    if (reason === 'failed') this.terminal.line(`Its log again: mercury cloud logs ${this.id}`)
    else if (reason === 'deadline') this.terminal.line('A longer run: add --max-seconds <N>')
    this.finish = undefined
  }
}

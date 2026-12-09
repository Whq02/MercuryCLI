import type { AgentPlan } from '../../models/agent-host/local/cloudAgent.js'
import { shQuote } from '../../models/hosting/boxExecution.js'
import { listBoxes, readBox } from '../../models/hosting/boxes.js'
import { modalComputeRate, runnerComputeSeconds } from '../../models/hosting/costs.js'
import { modelPricingBasis } from '../../models/usage/modelCost.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { formatDuration } from '../../platform/text/format.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { stringWidth } from '../../screen/renderer/stringWidth.js'

export interface CloudStream {
  isTTY?: boolean
  columns: number
  write(words: string): unknown
  cursorTo(col: number): unknown
  clearLine(dir: 0): unknown
}

type CiPlan = { target: string; vendor: 'box' | 'modal'; capUsd?: number; shards: number; command: string[] }
type CiRow =
  | { type: 'lease'; runner: string; expiresAt: string; pricePerHour?: number }
  | { type: 'runtime'; mode: string; commit: string; shards: number; parallel: number }
  | { type: 'build' | 'log'; text: string; shard?: number }
  | { type: 'start'; shard: number }
  | { type: 'verdict'; shard: number; wallMs: number; code: number }
  | { type: 'finished'; reason: string; elapsedMs: number; estimatedComputeUsd: number }

type AgentRow =
  | { type: 'lease'; runner: string; expiresAt: string; pricePerHour?: number }
  | { type: 'staged'; commit: string; uploaded: readonly string[]; uploadedBytes: number }
  | { type: 'started'; models: readonly string[]; modelBudgetUsd: number; maxCalls: number; ref: string }
  | { type: 'agent'; row?: Record<string, unknown>; text?: string }
  | { type: 'board'; kind?: string; about?: string; text: string }
  | { type: 'commits'; ref?: string; head?: string; commits?: number; failed?: string; log?: readonly { id: string; subject: string }[]; steers?: readonly string[]; links?: readonly { path: string; target: string }[]; collides?: readonly [string, string][]; controlChars?: readonly string[] }
  | { type: 'reconnecting'; words: string; waitMs: number }
  | { type: 'model'; calls: number; spentUsd: number; budgetUsd: number }
  | { type: 'returned'; code: number; ref?: string; head?: string; commits: number }
  | { type: 'detached'; words: string; expiresAt: string }
  | { type: 'finished'; reason: string; elapsedMs?: number; estimatedComputeUsd?: number }

export interface CloudSessionPresentation {
  readonly write: (line: string) => void
  readonly print: (text: string) => void
  confirmCi?(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean>
  confirmAgent?(plan: AgentPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean>
  close(): void
}

export function cloudOutputArgs(args: string[], tty = process.stdout.isTTY === true): { args: string[]; readable: boolean } {
  const boundary = args.indexOf('--')
  const options = boundary < 0 ? args : args.slice(0, boundary)
  if (!options.includes('--json')) return { args, readable: tty }
  return { args: [...options.filter(arg => arg !== '--json'), ...args.slice(options.length)], readable: false }
}

const terminalText = (text: string): string => stripTerminalControls(text).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')
const inline = (text: string): string => terminalText(text).replace(/[\s\u2028\u2029]+/gu, ' ').trim()
const arg = (value: string): string => /^[a-zA-Z0-9_./:=+-]+$/.test(value) ? value : shQuote(inline(value))
const money = (value: number): string => '$' + value.toFixed(2)
const exactMoney = (value: number): string => Number(value.toFixed(2)) === value ? money(value) : '$' + String(value)
const clock = (iso: string): string => { const d = new Date(iso); return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':') }
const durationLimit = (s: number): string => s % 60 === 0 ? `${s / 60} min` : formatDuration(s * 1000)
const join = (facts: string[]): string => facts.filter(Boolean).join(' · ')
const countWord = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`
const uploadSize = (bytes: number): string => bytes >= 1_000_000 ? `${Math.round(bytes / 1_000_000)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`

function flagOf(flags: string[], name: string): string | undefined {
  for (let i = 0; i < flags.length; i += 2) if (flags[i] === name) return flags[i + 1]
  return undefined
}

function checkLocalBox(target: string): void {
  const name = target.slice(4), box = readBox(name)
  if (!box) {
    const names = listBoxes().filter(b => b.kind === 'ssh' && b.os === 'linux').map(b => b.name)
    throw new Error(`No computer is saved as ${name}. Save one: mercury host add ${name} --ssh HOST --os linux [--user USER] [--port PORT] [--key PATH]` + (names.length ? '\nSaved: ' + names.join(', ') : ''))
  }
  if (!box.target || box.os !== 'linux') throw new Error('Choose a registered Linux SSH computer with box:NAME.')
}

function modalCapInfo(capUsd: number, maxSeconds: number): { life: number; most: string } {
  const life = runnerComputeSeconds(capUsd, modalComputeRate, maxSeconds * 1000)
  const amount = Math.min(capUsd, Math.ceil(modalComputeRate * life / 36) / 100)
  return { life, most: exactMoney(amount) }
}

function fitStatus(prefix: string, flex: string, suffix: string, optional: string[], width: number): string {
  const fixedWidth = stringWidth(prefix) + stringWidth(suffix)
  const minFlex = Math.min(stringWidth(flex), 20)
  const kept: string[] = []
  let extraWidth = 0
  for (const fact of optional) {
    if (!fact) continue
    const add = 3 + stringWidth(fact)
    if (fixedWidth + minFlex + extraWidth + add > width) break
    kept.push(fact)
    extraWidth += add
  }
  const room = Math.max(1, width - fixedWidth - extraWidth)
  const body = prefix + truncateToWidth(flex, room) + suffix
  return truncateToWidth(kept.length ? body + ' · ' + kept.join(' · ') : body, width)
}

function presentSharedError(action: 'ci' | 'agent', target: string, id: string, modal: boolean, rate: number | undefined, expires: string, text: string): string[] | undefined {
  const need = text.match(/^ssh exited \d+: (Install Docker on the runner for --image|Install Docker on the runner for this Dockerfile|Install devcontainer CLI on the runner for this repo)/)
  if (need) {
    const dev = need[1]!.startsWith('Install devcontainer')
    return [
      join([target, dev ? 'this repository has a devcontainer, and the machine has no devcontainer tool' : need[1]!.endsWith('--image') ? '--image needs Docker, and the machine has none' : 'this repository has a Dockerfile, and the machine has no Docker', 'nothing ran']),
      dev ? 'Install it there (npm install -g @devcontainers/cli), or run on the machine itself: --runtime bare-ssh' : 'Install Docker there, or run on the machine itself: --runtime bare-ssh',
    ]
  }
  const tool = text.match(/Install (git|setsid|timeout|nohup) on the runner/)
  if (tool && target) {
    return [join([target, `${tool[1]} is not installed on the machine`, 'nothing was started']), 'Install it there and run this again']
  }
  if (text.includes('Runner requires Linux') && target) {
    return [join([target, 'is not a Linux machine', 'nothing was started'])]
  }
  if (text.startsWith(`Runner ${id} teardown is unconfirmed.`) && id) {
    const cause = text.trim().split('\n').at(-1)!.replace(/^.*before renting again: /u, '').replace(/^(?:Error: )?(?:ssh exited \d+: )?/u, '')
    return [
      join([target, modal ? 'could not confirm the sandbox ended' : 'could not confirm the cleanup', cause]),
      join([target, modal ? `if it still runs it bills ${money(rate ?? modalComputeRate)}/hr until Modal stops it, by ${clock(expires)} at the latest` : `Mercury’s folder /tmp/mercury-${id} may still be there with its processes · a watchdog on the machine removes them by ${clock(expires)}`]),
      `Try again: mercury cloud down ${id}`,
    ]
  }
  if (text === 'Connect a Modal token in /llmhost before renting a sandbox.') return ['No Modal token is connected, so nothing was rented. In a Mercury session: /llmhost, MORE, Vendor keys, Connect Modal.']
  if (text === 'Give --cap-usd for the Modal compute rental.') return ['Give --cap-usd USD: the most Modal may bill for this sandbox’s compute. Nothing was rented.']
  if (text.startsWith('Choose box:NAME or modal:im-ID.')) return ['Give --target box:NAME (a Linux machine saved with mercury host add) or --target modal:im-ID (a Modal image). Nothing was started.']
  if (text.startsWith('cloudRunners.mode is ask,')) return [`Cloud runners are set to ask, and there is no terminal here to ask at, so mercury cloud ${action} started nothing. Run it in a terminal of your own.`]
  if (text.startsWith('This needs your own yes.')) return [`Starting a cloud runner needs your own yes, so mercury cloud ${action} started nothing. Run it in a terminal of your own, outside a Mercury session.`]
  return undefined
}

class CloudTerminal {
  private painted = false
  private timer?: NodeJS.Timeout
  private readonly redraw: boolean

  constructor(private readonly out: CloudStream) {
    this.redraw = out.isTTY === true && process.env.TERM !== 'dumb' && out.columns > 1 && typeof out.cursorTo === 'function' && typeof out.clearLine === 'function'
  }

  width(): number {
    return Math.max(1, (this.out.columns || 80) - 1)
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
    const words = render(this.width())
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

export class CloudCiPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal
  private readonly flags: string[]
  private target = ''
  private command = ''
  private modal = false
  private started = 0
  private phaseStarted = 0
  private lastOutput = 0
  private step = ''
  private ctrl = ''
  private id = ''
  private expires = ''
  private rate?: number
  private life = 3600
  private parts = 1
  private startedAny = false
  private active = 0
  private passed = 0
  private ended = 0
  private fragments = new Map<number, string>()
  private finish?: Extract<CiRow, { type: 'finished' }>

  constructor(rest: string[], out: CloudStream = process.stdout, private readonly tell: (words: string) => void = words => process.stderr.write(words + '\n'), private readonly now: () => number = Date.now) {
    this.terminal = new CloudTerminal(out)
    const split = rest.indexOf('--')
    this.flags = split < 0 ? rest : rest.slice(0, split)
  }

  private readonly status = (width: number): string => {
    const now = this.now(), runMs = Math.max(0, now - this.started)
    const wait = this.step.endsWith('…')
    const age = formatDuration(wait ? Math.max(0, now - this.phaseStarted) : runMs)
    const suffix = wait ? ' ' + age : ' · ' + age
    const billed = this.rate === undefined ? '' : `~${money(this.rate * Math.min(runMs / 1000, this.life) / 3600)} so far`
    const quiet = this.active && now - this.lastOutput >= 10_000 ? `quiet ${formatDuration(now - this.lastOutput)}` : ''
    return fitStatus(`${this.target} · `, this.step, suffix, [billed, quiet, this.ctrl], width)
  }

  private phase(step: string, ctrl = this.modal ? 'Ctrl+C ends the sandbox' : 'Ctrl+C stops it'): void {
    this.step = step; this.ctrl = ctrl; this.phaseStarted = this.now()
    this.terminal.wait(this.status)
  }

  async confirm(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    this.target = plan.target
    this.modal = plan.vendor === 'modal'
    this.command = truncateToWidth(plan.command.map(arg).join(' '), 60)
    this.parts = plan.shards
    if (!this.modal) checkLocalBox(this.target)
    const parallel = Number(flagOf(this.flags, '--parallel') ?? Math.min(4, this.parts))
    const maxSeconds = Number(flagOf(this.flags, '--max-seconds') ?? 3600)
    const cap = this.modal ? modalCapInfo(plan.capUsd ?? 0, maxSeconds) : { life: runnerComputeSeconds(0, 0, maxSeconds * 1000), most: '$0.00' }
    this.life = cap.life
    const card = [
      join([`Run on ${this.target}`, this.command, this.parts > 1 ? `${this.parts} parts, ${parallel} at a time` : '']),
      'SENDS · every file of this commit and your changes to tracked files, secrets in them included · not its history, no untracked file, nothing from outside this repository',
      this.modal ? 'SEEN BY · Modal runs the sandbox and can read what is sent and everything that runs there' : `SEEN BY · whoever runs ${this.target} can read what is sent and everything that runs there`,
      this.modal ? `BILLS · Modal bills your account for a sandbox · ${money(modalComputeRate)}/hr · at most ${cap.most} of compute: Modal stops it after ${durationLimit(this.life)} · a volume and network are extra` : `BILLS · nothing new · ${this.target} is a machine you already run`,
      this.modal ? 'ENDS · when the command ends, on Ctrl+C, or when Modal stops it, with this computer on or off' : `ENDS · when the command ends, on Ctrl+C, or after ${durationLimit(this.life)} · Mercury removes its folder and the machine stays on`,
    ]
    this.tell(card.join('\n'))
    if (ask && !await ask(this.modal ? `Rent a Modal sandbox (at most ${cap.most} of compute) and run ${this.command}?` : `Run ${this.command} on ${this.target}?`)) return false
    this.started = this.lastOutput = this.now()
    this.phase(this.modal ? 'renting a sandbox…' : 'connecting…', this.modal ? 'Ctrl+C ends it' : 'Ctrl+C stops · nothing has started')
    return true
  }

  confirmCi(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    return this.confirm(plan, ask)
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
        const image = flagOf(this.flags, '--image')
        const runtime = r.mode === 'bare-ssh' ? 'runs on the machine itself' : r.mode === 'dockerfile' ? 'runs in an image built from its Dockerfile' : r.mode === 'devcontainer' ? 'runs in the repository’s devcontainer' : image ? `runs in the image ${image}` : 'runs in a container'
        say(join([`commit ${r.commit.slice(0, 7)} sent with your tracked changes`, runtime, r.shards > 1 ? `${r.shards} parts, ${r.parallel} at a time` : '']))
        if (r.mode === 'dockerfile') this.phase('building the image…')
        break
      }
      case 'log': case 'build':
        this.lastOutput = this.now(); this.log(r.shard ?? -1, r.text); this.terminal.refresh(this.status); break
      case 'start':
        this.log(-1, '', true); this.startedAny = true; this.active++; this.lastOutput = this.now()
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
    const lines = presentSharedError('ci', this.target, this.id, this.modal, this.rate, this.expires, text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {
    this.terminal.stop()
    for (const shard of this.fragments.keys()) this.log(shard, '', true)
    const r = this.finish
    if (!r) return
    const reason = r.reason, state = reason === 'cancelled' ? 'stopped by Ctrl+C' : reason === 'deadline' ? 'stopped at its time limit' : reason === 'idle' ? 'stopped after no use' : reason === 'operator' ? 'stopped by mercury cloud down' : this.parts > 1 && (reason === 'completed' || reason === 'failed') ? `${this.passed} of ${this.parts} parts passed` : reason === 'completed' ? 'done' : reason
    const after = this.modal ? `the sandbox is ended · ~${money(r.estimatedComputeUsd)} of compute` + (reason === 'completed' || reason === 'failed' ? ' · a volume and network are extra' : '') : (reason === 'cancelled' && this.active ? 'the command was killed there · ' : '') + 'Mercury’s folder is removed · the machine stays on'
    this.terminal.line(join([this.target, state, formatDuration(r.elapsedMs), after]))
    if (reason === 'failed' && this.startedAny) this.terminal.line(`Its log again: mercury cloud logs ${this.id}`)
    else if (reason === 'deadline') this.terminal.line('A longer run: add --max-seconds <N>')
    this.finish = undefined
  }
}

function toolGist(tool: string, input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const record = input as Record<string, unknown>
  if (tool === 'Bash' && typeof record.command === 'string') return inline(record.command)
  if ((tool === 'Read' || tool === 'Edit' || tool === 'Write') && typeof record.file_path === 'string') return inline(record.file_path)
  return ''
}

function firstErrorLine(output: unknown): string {
  if (typeof output !== 'string') return ''
  const stripped = terminalText(output).replace(/<[^>]+>/gu, ' ')
  for (const line of stripped.split('\n')) {
    const clean = inline(line)
    if (clean) return clean
  }
  return ''
}

function uploadedWhat(uploaded: readonly string[]): string {
  const hasBuild = uploaded.includes('build'), hasNode = uploaded.includes('node')
  if (hasBuild && hasNode) return 'Mercury’s build and Node'
  if (hasBuild) return 'Mercury’s build'
  if (hasNode) return 'Node'
  return uploaded.join(' and ')
}

function formatOutcomeError(message: string, id: string): string {
  const clean = inline(message.replace(/^API Error:\s*/u, ''))
  const maxCalls = clean.match(/^This cloud runner has made its (\d+) model calls; start it again with a larger --max-calls to go on\.$/u)
  if (maxCalls) return `It has made its ${maxCalls[1]} model calls, the limit you set. Start it again with a larger --max-calls; its commits so far are at the ref below.`
  const buildDiff = clean.match(/^The cloud runner runs Mercury build ([^ ]+) and this computer runs ([^;]+);/u)
  if (buildDiff && id) return `Mercury on this computer changed during the run (build ${buildDiff[1]} there, ${buildDiff[2]} here) · start the agent again; its commits so far are at refs/mercury/cloud/${id}/head`
  return clean
}

export class CloudAgentPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal
  private readonly flags: string[]
  private readonly task: string
  private target = ''
  private modal = false
  private started = 0
  private phaseStarted = 0
  private lastRow = 0
  private startedAny = false
  private step?: string
  private ctrl = ''
  private doing = 'waiting for the model'
  private toolStarted?: number
  private reconnectStarted?: number
  private nextTryAt?: number
  private lastReconnectWords = ''
  private id = ''
  private expires = ''
  private rate?: number
  private life = 3600
  private calls?: number
  private spentUsd?: number
  private budgetUsd?: number
  private commits = 0
  private ref?: string
  private readonly callTools = new Map<string, string>()
  private finish?: Extract<AgentRow, { type: 'finished' }>

  constructor(rest: string[], out: CloudStream = process.stdout, private readonly tell: (words: string) => void = words => process.stderr.write(words + '\n'), private readonly now: () => number = Date.now) {
    this.terminal = new CloudTerminal(out)
    const split = rest.indexOf('--')
    this.flags = split < 0 ? rest : rest.slice(0, split)
    this.task = split < 0 ? '' : truncateToWidth(inline(rest.slice(split + 1).join(' ')), 60)
  }

  private readonly status = (width: number): string => {
    const now = this.now()
    if (this.reconnectStarted !== undefined) {
      const lost = formatDuration(Math.max(0, now - this.reconnectStarted))
      const waitS = Math.max(0, Math.ceil(((this.nextTryAt ?? now) - now) / 1000))
      const stay = this.expires ? `the agent goes on there until ${clock(this.expires)}` : ''
      return fitStatus(`${this.target} · `, `no answer from the machine for ${lost}`, '', [`next try in ${waitS}s`, stay], width)
    }
    const elapsedMs = Math.max(0, now - this.started)
    const compute = this.rate === undefined ? '' : `~${money(this.rate * Math.min(elapsedMs / 1000, this.life) / 3600)} so far`
    if (this.step !== undefined) {
      const wait = this.step.endsWith('…')
      const age = formatDuration(wait ? Math.max(0, now - this.phaseStarted) : elapsedMs)
      const suffix = wait ? ' ' + age : ' · ' + age
      return fitStatus(`${this.target} · `, this.step, suffix, [compute, this.ctrl], width)
    }
    const age = formatDuration(Math.max(0, now - (this.toolStarted ?? this.started)))
    const spend = this.calls !== undefined && this.spentUsd !== undefined
      ? this.budgetUsd !== undefined
        ? `${this.calls} calls, ~${money(this.spentUsd)} of ${exactMoney(this.budgetUsd)}`
        : `${this.calls} calls, ~${money(this.spentUsd)} so far`
      : ''
    const quiet = now - this.lastRow >= 10_000 ? `quiet ${formatDuration(now - this.lastRow)}` : ''
    return fitStatus(`${this.target} · agent · `, this.doing, ` · ${age}`, [spend, compute, quiet, this.ctrl], width)
  }

  private phase(step: string, ctrl = this.modal ? 'Ctrl+C ends the sandbox' : 'Ctrl+C stops it'): void {
    this.step = step; this.ctrl = ctrl; this.phaseStarted = this.now()
    this.terminal.wait(this.status)
  }

  async confirm(plan: AgentPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    this.target = plan.target
    this.modal = plan.vendor === 'modal'
    this.budgetUsd = plan.modelBudgetUsd
    if (!this.modal) checkLocalBox(this.target)
    const maxSeconds = Number(flagOf(this.flags, '--max-seconds') ?? 3600)
    const cap = this.modal ? modalCapInfo(plan.capUsd ?? 0, maxSeconds) : { life: runnerComputeSeconds(0, 0, maxSeconds * 1000), most: '$0.00' }
    this.life = cap.life
    const budget = exactMoney(plan.modelBudgetUsd)
    const unpriced = plan.models.filter(name => modelPricingBasis(name) === 'unpriced')
    const unpricedClause = unpriced.length ? ` · Mercury has no price for ${unpriced.join(', ')}: only the ${plan.maxCalls}-call limit stops those` : ''
    const card = [
      join([`Start an agent on ${this.target}`, this.task]),
      'SENDS · every file of this commit, secrets in them included, the task, and this build of Mercury · not its history, nothing uncommitted, nothing from outside this repository',
      this.modal ? 'SEEN BY · Modal runs the sandbox and can read what is sent and everything that runs there' : `SEEN BY · whoever runs ${this.target} can read what is sent and everything that runs there`,
      'RUNS · without permission prompts, as the SSH user on that machine · this computer makes its model calls, so no key or sign-in goes there',
      ...(this.modal ? [`BILLS · Modal bills your account for a sandbox · ${money(modalComputeRate)}/hr · at most ${cap.most} of compute: Modal stops it after ${durationLimit(this.life)} · a volume and network are extra`] : []),
      `BILLS · model calls on your accounts · ${plan.models.join(', ')} · no new call once they have cost ${budget} or after ${plan.maxCalls} calls · calls already running can pass it${unpricedClause}`,
      this.modal
        ? `ENDS · when the agent finishes, on Ctrl+C, or when Modal stops it after ${durationLimit(this.life)}, with this computer on or off`
        : `ENDS · when the agent finishes, or after ${durationLimit(this.life)} · Mercury removes its folder and the machine stays on`,
      'RETURNS · its commits as refs/mercury/cloud/<runner>/head · nothing is merged or checked out · they were written on that machine: read them before you merge',
    ]
    this.tell(card.join('\n'))
    if (ask && !await ask(this.modal ? `Rent a Modal sandbox (at most ${cap.most} of compute) and start the agent, with up to ${budget} of model calls?` : `Start the agent on ${this.target}, with up to ${budget} of model calls?`)) return false
    this.started = this.lastRow = this.now()
    this.phase(this.modal ? 'renting a sandbox…' : 'connecting…', this.modal ? 'Ctrl+C ends it' : 'Ctrl+C stops · nothing has started')
    return true
  }

  confirmAgent(plan: AgentPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    return this.confirm(plan, ask)
  }

  private reconnectedIfNeeded(): void {
    if (this.reconnectStarted === undefined) return
    const down = formatDuration(Math.max(0, this.now() - this.reconnectStarted))
    this.reconnectStarted = undefined
    this.nextTryAt = undefined
    this.terminal.line(`${this.target} · connected again after ${down}`)
    this.terminal.wait(this.status)
  }

  private nested(row: Record<string, unknown>): void {
    const kind = row.type
    if (kind === 'wait' && row.state === 'first_byte') {
      this.doing = 'waiting for the model'; this.toolStarted = undefined
      this.terminal.refresh(this.status); return
    }
    if (kind === 'tool_call') {
      const tool = typeof row.tool === 'string' ? inline(row.tool) : 'tool'
      const gist = toolGist(tool, row.input)
      if (typeof row.call_id === 'string') this.callTools.set(row.call_id, tool)
      this.doing = gist ? `${tool} · ${gist}` : tool
      this.toolStarted = this.now()
      this.terminal.line(truncateToWidth(join([this.target, tool, gist]), this.terminal.width()))
      this.terminal.refresh(this.status); return
    }
    if (kind === 'tool_update') {
      if (typeof row.elapsed_s === 'number' && Number.isFinite(row.elapsed_s)) this.toolStarted = this.now() - row.elapsed_s * 1000
      this.terminal.refresh(this.status); return
    }
    if (kind === 'tool_result') {
      const callId = typeof row.call_id === 'string' ? row.call_id : ''
      const tool = (callId ? this.callTools.get(callId) : undefined) ?? 'tool'
      if (callId) this.callTools.delete(callId)
      this.doing = 'waiting for the model'; this.toolStarted = undefined
      if (row.status !== 'ok') {
        const detail = firstErrorLine(row.output)
        this.terminal.line(truncateToWidth(join([this.target, `${tool} did not work`, detail]), this.terminal.width()))
      }
      this.terminal.refresh(this.status); return
    }
    if (kind === 'text' && typeof row.text === 'string') {
      const lines = terminalText(row.text).replace(/\r/g, '').split('\n')
      while (lines.length && !lines[0]!.trim()) lines.shift()
      while (lines.length && !lines.at(-1)!.trim()) lines.pop()
      if (!lines.length) return
      this.terminal.line(`${this.target} · agent: ${lines[0]}`)
      for (const line of lines.slice(1)) this.terminal.line(`  ${line}`)
      this.terminal.refresh(this.status); return
    }
    if (kind === 'outcome' && row.status !== 'completed') {
      const err = row.error as { message?: unknown } | string | undefined
      const raw = typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : ''
      const msg = raw ? formatOutcomeError(raw, this.id) : ''
      this.terminal.line(join([this.target, 'the agent stopped', msg]))
      this.terminal.refresh(this.status); return
    }
    this.terminal.refresh(this.status)
  }

  readonly write = (line: string): void => {
    const r = JSON.parse(line) as AgentRow
    const say = (words: string): void => this.terminal.line(this.target + ' · ' + words)
    switch (r.type) {
      case 'lease':
        this.id = r.runner; this.rate = r.pricePerHour; this.expires = r.expiresAt
        say(this.modal && this.rate !== undefined ? `sandbox rented · ${money(this.rate)}/hr · Modal stops it by ${clock(this.expires)} · runner ${this.id}` : `connected · runner ${this.id} · ends by ${clock(this.expires)}`)
        this.phase('sending your commit and Mercury’s build…'); break
      case 'staged':
        if (r.uploaded.length > 0) say(`commit ${r.commit.slice(0, 7)} sent · ${uploadedWhat(r.uploaded)} sent (${uploadSize(r.uploadedBytes)}), kept on the machine for next time`)
        else say(`commit ${r.commit.slice(0, 7)} sent · Mercury’s build was already there`)
        this.phase('starting the agent…'); break
      case 'started':
        this.startedAny = true
        this.budgetUsd = r.modelBudgetUsd
        this.ref = r.ref
        say(`agent started · ${r.models.join(', ')} · ${exactMoney(r.modelBudgetUsd)} or ${r.maxCalls} calls`)
        this.step = undefined
        this.doing = 'waiting for the model'
        this.lastRow = this.now()
        this.ctrl = this.modal ? 'Ctrl+C ends the sandbox' : 'Ctrl+C stops it'
        this.terminal.wait(this.status); break
      case 'agent':
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        if (r.row && typeof r.row === 'object') this.nested(r.row)
        else if (typeof r.text === 'string' && inline(r.text)) this.terminal.line(truncateToWidth(`${this.target} · ${inline(r.text)}`, this.terminal.width()))
        break
      case 'board': {
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        const head = join([this.target, 'on the agent’s own board, not yours', r.kind ? inline(r.kind) : '', r.about ? inline(r.about) : ''])
        this.terminal.line(`${head}: ${inline(r.text)}`)
        this.terminal.refresh(this.status); break
      }
      case 'commits':
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        if (r.failed) say(`could not fetch its commits · ${inline(r.failed)} · tried again when it ends`)
        else if (r.ref && r.head && r.commits !== undefined) {
          this.commits = r.commits; this.ref = r.ref
          say(`${countWord(r.commits, 'commit')} fetched · ${r.head.slice(0, 7)} · ${r.ref}`)
          for (const item of r.log ?? []) this.terminal.line(`  ${item.id.slice(0, 7)} ${inline(item.subject)}`)
          if (r.steers?.length) say(`these change what Mercury runs or reads here once merged: ${r.steers.map(inline).join(', ')} · read them first`)
          if (r.links?.length) say(`links in it: ${r.links.map(l => `${inline(l.path)} → ${inline(l.target)}`).join(', ')}`)
          if (r.collides?.length) say(`names that collide on this disk: ${r.collides.map(([a, b]) => `${inline(a)} / ${inline(b)}`).join(', ')}`)
          for (const path of r.controlChars ?? []) say(`${inline(path)} holds characters a terminal hides · read it with cat -v`)
        }
        this.terminal.refresh(this.status); break
      case 'reconnecting':
        this.lastRow = this.now()
        this.lastReconnectWords = r.words ? inline(r.words) : ''
        if (this.reconnectStarted === undefined) {
          this.reconnectStarted = this.now()
          this.terminal.line(join([this.target, 'connection lost', this.lastReconnectWords]))
        }
        this.nextTryAt = this.now() + r.waitMs
        this.terminal.wait(this.status); break
      case 'model':
        this.calls = r.calls; this.spentUsd = r.spentUsd; this.budgetUsd = r.budgetUsd; break
      case 'returned': {
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        if (r.commits > 0 && r.ref) { this.commits = r.commits; this.ref = r.ref }
        const result = r.commits > 0 && r.ref ? `${countWord(r.commits, 'commit')} at ${r.ref}` : 'it made no commit'
        say(`${r.code === 0 ? 'the agent finished' : `the agent stopped early (exit ${r.code})`} · ${result}`)
        this.phase(this.modal ? 'ending the sandbox…' : 'removing Mercury’s folder…', ''); break
      }
      case 'detached': {
        this.terminal.stop()
        const elapsed = formatDuration(Math.max(0, this.now() - (this.reconnectStarted ?? this.started)))
        const fromWords = r.words.match(/\(([^)]+)\)\./)?.[1]
        const cause = inline(this.lastReconnectWords || fromWords || '')
        this.terminal.line(join([this.target, `gave up reaching the machine after ${elapsed}`, cause]))
        const ref = this.ref ?? `refs/mercury/cloud/${this.id}/head`
        this.terminal.line(this.modal
          ? `${this.target} · if the sandbox still runs it bills ${money(this.rate ?? modalComputeRate)}/hr until Modal stops it, by ${clock(r.expiresAt)} at the latest · commits fetched so far are at ${ref}`
          : `${this.target} · the agent goes on there until ${clock(r.expiresAt)}, and your code stays on that machine until then · commits fetched so far are at ${ref}`)
        this.terminal.line(`Follow it again: mercury cloud attach ${this.id} · remove it now: mercury cloud down ${this.id}`)
        break
      }
      case 'finished':
        this.finish = r; this.terminal.stop(); break
    }
  }

  readonly print = (text: string): void => {
    this.terminal.stop()
    if (this.finish && text === this.finish.reason) return
    const lines = presentSharedError('agent', this.target, this.id, this.modal, this.rate, this.expires, text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {
    this.terminal.stop()
    const r = this.finish
    if (!r) return
    const reason = r.reason
    const time = r.elapsedMs !== undefined ? formatDuration(r.elapsedMs) : ''
    const spend = this.calls !== undefined && this.spentUsd !== undefined && this.budgetUsd !== undefined
      ? `${this.calls} model calls, ~${money(this.spentUsd)} of ${exactMoney(this.budgetUsd)}`
      : ''
    if (reason === 'cancelled' && !this.modal) {
      const until = this.expires ? ` until ${clock(this.expires)}` : ''
      this.terminal.line(join([this.target, 'stopped following on Ctrl+C', time, spend, `the agent may still be running there${until}: check the machine`]))
    } else {
      const state = reason === 'cancelled' ? 'stopped by Ctrl+C' : reason === 'deadline' ? 'stopped at its time limit' : reason === 'idle' ? 'stopped after no use' : reason === 'operator' ? 'stopped by mercury cloud down' : reason === 'completed' ? 'done' : reason
      const after = this.modal
        ? `the sandbox is ended · ~${money(r.estimatedComputeUsd ?? 0)} of compute` + (reason === 'completed' || reason === 'failed' ? ' · a volume and network are extra' : '')
        : 'Mercury’s folder is removed · the machine stays on'
      this.terminal.line(join([this.target, state, time, spend, after]))
      if (reason === 'failed' && this.startedAny) this.terminal.line(`Its log again: mercury cloud logs ${this.id}`)
      else if (reason === 'deadline' && !this.modal) this.terminal.line('A longer run: add --max-seconds <N>')
    }
    if (this.commits > 0 && this.ref) {
      this.terminal.line(`They were written on that machine. Read them before you merge: git diff HEAD...${this.ref} | cat -v`)
    }
    this.finish = undefined
  }
}

export function createCloudSession(action: string | undefined, rest: string[], out: CloudStream = process.stdout, tell?: (words: string) => void, now?: () => number): CloudSessionPresentation | undefined {
  if (action === 'ci') return new CloudCiPresentation(rest, out, tell, now)
  if (action === 'agent') return new CloudAgentPresentation(rest, out, tell, now)
  return undefined
}

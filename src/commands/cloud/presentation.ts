import { existsSync, readFileSync } from 'node:fs'
import { join as pathJoin } from 'node:path'
import type { AgentPlan } from '../../models/agent-host/local/cloudAgent.js'
import { shQuote } from '../../models/hosting/boxExecution.js'
import { listBoxes, type HostBox } from '../../models/hosting/boxes.js'
import { readRunnerEvents } from '../../models/hosting/compute/events.js'
import { readRunnerRecord, type RunnerRecord } from '../../models/hosting/compute/lease.js'
import type { CloudRentalProgress } from '../../models/hosting/compute/rental.js'
import { forcedRuntimeForVendor } from '../../models/hosting/compute/runtime.js'
import { chargeMoney, VAST_DEFAULT_MAX_NETWORK_USD } from '../../models/hosting/compute/vastNetworkWatch.js'
import { modalComputeRate, runnerComputeSeconds } from '../../models/hosting/costs.js'
import { hostDirectory } from '../../models/hosting/store.js'
import { vendorKeyNotice } from '../../models/hosting/vendors/client.js'
import { modelPricingBasis } from '../../models/usage/modelCost.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { CLOUD_RUNNER_MODE_DEFAULT, type CloudRunnerMode } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { formatDuration, formatFileSize } from '../../platform/text/format.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { stringWidth } from '../../screen/renderer/stringWidth.js'

export const CLOUD_HELP_TEXT = `Usage: mercury cloud <command>

Run a command or an agent on a Linux machine you rent or own, and bring the
result back. Off until you turn it on: mercury cloud mode ask

  mode [off|ask|auto]       Show or change whether runners may start.
  ci --target T -- COMMAND  Run COMMAND there on this commit and your tracked
                            changes. Prints its output; exits as it exits.
  ci                        In a Mercury session you set up in /cloud: run the
                            project's saved CI on the machine you granted and
                            print each part's verdict.
  agent --target T --model-budget USD -- TASK
                            Run a Mercury agent there on this commit. This
                            computer makes its model calls, so no key goes
                            there. Its commits come back as a ref; nothing is
                            merged. Read them before you merge.
  profile [--save] [--regenerate]
                            Show this project's CI as Mercury reads it from
                            the repository. --save writes it to
                            .mercury/cloud-ci.json, where you can edit it.
  ls                        List the runners this computer started.
  logs <runner> [--from N]  Print a runner's saved log.
  attach <runner>           Follow a running CI or agent runner again. Ctrl-C
                            leaves it running.
  down <runner>             Stop a runner and remove its folder. A rented
                            sandbox is ended.

Targets
  box:NAME     A Linux machine saved with mercury host add. Mercury rents
               nothing, and the machine stays on when a runner ends.
  modal        Rents a Modal sandbox from Mercury's own image, built once
               (about a minute). Needs --cap-usd USD and a Modal token:
               /cloud, MODAL.
  modal:im-ID  The same, from an image of yours.
  vast         Rents a Vast.ai machine and destroys it when the run ends.
               Vast.ai has no stop of its own, so --cap-usd is refused and
               the card shows the price. Needs a Vast.ai key, the same way.
  vast:ID      The same, on an offer you name.
  Whoever runs the machine can read what is sent and what runs there.

Options
  ci           --shards N  --parallel N  --setup SCRIPT
               --image IMAGE | --runtime bare-ssh
  agent        --model MODEL  --also-model A,B  --max-calls N
  both         --cap-usd USD  --max-network-usd USD  --max-seconds N
               --idle-seconds N  --cache-volume NAME  --json

A terminal gets lines to read. A pipe, or --json, gets rows for a program.`

export interface CloudStream {
  isTTY?: boolean
  columns: number
  write(words: string): unknown
  cursorTo(col: number): unknown
  clearLine(dir: 0): unknown
}

type CloudVendor = 'box' | 'modal' | 'vast'
type VastFactsLike = {
  readonly ratePerHourUsd: number
  readonly limitSeconds: number
  readonly estimatedComputeUsd: number
  readonly inetUpCostPerGb?: number
  readonly inetDownCostPerGb?: number
  readonly maxNetworkUsd?: number
  readonly freeNetworkOffer?: { readonly listed: false } | { readonly listed: true; readonly id: number; readonly ratePerHourUsd: number }
  readonly unconfirmedNotices?: readonly string[]
}
type RentalPlanExtras = {
  buildsDefaultImage?: boolean
  defaultImageBuildEstimateSeconds?: number
  vast?: VastFactsLike
  facts?: VastFactsLike
  ratePerHourUsd?: number
  limitSeconds?: number
  estimatedComputeUsd?: number
  inetUpCostPerGb?: number
  inetDownCostPerGb?: number
  maxNetworkUsd?: number
  unconfirmedNotices?: readonly string[]
}
type CiPlan = { target: string; vendor: CloudVendor; capUsd?: number; shards: number; command: string[] } & RentalPlanExtras
type ExtendedAgentPlan = (Omit<AgentPlan, 'vendor'> & { vendor: CloudVendor }) & RentalPlanExtras

const NODE_DOWNLOAD = 'DOWNLOADS · a machine that does not hold Mercury’s Node yet gets it from nodejs.org itself, if it has curl or wget · used only if it is the archive this build pins · this computer sends it otherwise'
const VAST_START_WAIT = ' · a rented machine can take several minutes to start, and the wait is billed'

function vastNetworkLine(up: number, down: number, free: VastFactsLike['freeNetworkOffer'], maxNetworkUsd = VAST_DEFAULT_MAX_NETWORK_USD): string {
  const bound = chargeMoney(maxNetworkUsd)
  const bills = `bills ${perGb(up)}/GB out and ${perGb(down)}/GB in · Mercury checks Vast.ai’s charges every 15 s and destroys the machine at ${bound} or after 5 min unable to read them · traffic billed between checks, or while this computer is gone, can pass it`
  if (free === undefined) return `NETWORK · this machine ${bills}`
  if (!free.listed) return `NETWORK · no machine with free network was on offer · this one ${bills}`
  return `NETWORK · this machine ${bills} · one with free network is on offer at ${money(free.ratePerHourUsd)}/hr: --target vast:${free.id}`
}

function vastStep(event: CloudRentalProgress): string | undefined {
  switch (event.type) {
    case 'vast-waiting-ssh': return 'waiting for the machine to answer…'
    case 'vast-checking-identity': return 'checking it is the rented machine…'
    case 'vast-installing-tools': return 'installing the tools a runner needs…'
    default: return undefined
  }
}

type CiRow =
  | { type: 'lease'; runner: string; vendor?: CloudVendor; expiresAt: string; pricePerHour?: number; hostKeySaved?: { host: string; port: number; key: string } }
  | { type: 'attached'; kind?: 'ci'; shards?: number; completed?: number }
  | { type: 'runtime'; mode: string; commit: string; shards: number; parallel: number }
  | { type: 'build' | 'log' | 'setup'; text: string; shard?: number }
  | { type: 'setup-start' }
  | { type: 'setup-verdict'; wallMs: number; code: number }
  | { type: 'start'; shard: number }
  | { type: 'verdict'; shard: number; wallMs: number; code: number }
  | { type: 'reconnecting'; words: string; waitMs: number; shard?: number; step?: 'build' | 'setup' }
  | { type: 'detached'; words: string; expiresAt: string }
  | { type: 'warning'; words: string }
  | { type: 'failed'; words: string }
  | { type: 'finished'; reason: string; elapsedMs?: number; estimatedComputeUsd?: number }
  | CloudRentalProgress

type AgentRow =
  | { type: 'lease'; runner: string; vendor?: CloudVendor; expiresAt: string; pricePerHour?: number; hostKeySaved?: { host: string; port: number; key: string } }
  | { type: 'attached'; offset: number; calls: number; spentUsd: number }
  | { type: 'node'; road: 'fetched'; from: string }
  | { type: 'node'; road: 'sent'; bytes: number; why: 'no-tool' | 'digest' | 'timeout' | 'failed'; tool?: string; from?: string; seconds?: number; exit?: number }
  | { type: 'staged'; commit: string; uploaded: readonly string[]; uploadedBytes: number }
  | { type: 'started'; models: readonly string[]; modelBudgetUsd: number; maxCalls: number; ref: string }
  | { type: 'agent'; row?: Record<string, unknown>; text?: string }
  | { type: 'board'; kind?: string; about?: string; text: string }
  | { type: 'commits'; ref?: string; head?: string; commits?: number; failed?: string; uninspected?: string; log?: readonly { id: string; subject: string }[]; steers?: readonly string[]; links?: readonly { path: string; target: string }[]; collides?: readonly [string, string][]; controlChars?: readonly string[] }
  | { type: 'reconnecting'; words: string; waitMs: number }
  | { type: 'model'; calls: number; spentUsd: number; budgetUsd: number }
  | { type: 'model-wait'; waiting: number; spentUsd: number; heldUsd: number; budgetUsd: number }
  | { type: 'returned'; code: number; ref?: string; head?: string; commits: number }
  | { type: 'detached'; words: string; expiresAt: string }
  | { type: 'warning'; words: string }
  | { type: 'failed'; words: string }
  | { type: 'finished'; reason: string; elapsedMs?: number; estimatedComputeUsd?: number }
  | CloudRentalProgress

type ReplaySeed = { target: string; vendor: CloudVendor; id: string; expires: string; rate?: number }
type AnyRunnerRecord = RunnerRecord | { id: string; vendor: 'vast'; workdir: string; startedAt: string; expiresAt: string; pricePerHour: number; resourceId?: string; providerSeconds: number; status: 'opening' | 'running' | 'released' | 'unconfirmed'; reason?: string; targetLabel?: string; endedAt?: string }

export interface CloudSessionPresentation {
  readonly write: (line: string) => void
  readonly print: (text: string) => void
  confirmCi?(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean>
  confirmAgent?(plan: ExtendedAgentPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean>
  onProgress?(event: CloudRentalProgress): void
  renderLs?(records: readonly AnyRunnerRecord[]): void
  beginLogs?(id: string): void
  runDown?(id: string, release: () => Promise<void>, forget: () => void): Promise<number>
  close(): void
}

export function cloudOutputArgs(args: string[], tty = process.stdout.isTTY === true): { args: string[]; readable: boolean; json: boolean } {
  const boundary = args.indexOf('--')
  const options = boundary < 0 ? args : args.slice(0, boundary)
  if (!options.includes('--json')) return { args, readable: tty, json: false }
  return { args: [...options.filter(arg => arg !== '--json'), ...args.slice(options.length)], readable: false, json: true }
}

const ALLOWED_CI_SGR = new Set([0, 1, 22, 31, 32, 33, 34, 35, 36, 39, 91, 92, 93, 94, 95, 96])
const SAFE_CI_SGR_RE = /\u001b\[([0-9;]{0,32})m/gu
const collapseCr = (line: string): string => { const trimmed = line.replace(/\r+$/u, ''); const at = trimmed.lastIndexOf('\r'); return at < 0 ? trimmed : trimmed.slice(at + 1) }
const terminalText = (text: string): string => stripTerminalControls(text).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')
const inline = (text: string): string => terminalText(text).replace(/[\s\u2028\u2029]+/gu, ' ').trim()
const arg = (value: string): string => /^[a-zA-Z0-9_./:=+-]+$/.test(value) ? value : shQuote(inline(value))
const money = (value: number): string => '$' + value.toFixed(2)
export const approxMoney = (value: number): string => value > 0 && value < 0.01 ? 'under $0.01' : '~' + money(value)
const exactMoney = (value: number): string => Number(value.toFixed(2)) === value ? money(value) : '$' + String(value)
const perGb = (value: number): string => value > 0 && value < 0.0001 ? 'under $0.0001' : '$' + String(Number(value.toPrecision(3)))
const measuredDuration = (ms: number): string => ms < 1000 ? 'under 1s' : formatDuration(ms)
const clock = (iso: string): string => { const d = new Date(iso); return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':') }

function ciOutputText(text: string, allowColor: boolean): string {
  if (!allowColor || !text.includes('\u001b[')) return terminalText(text)
  let out = ''
  let last = 0
  let keptColor = false
  for (const match of text.matchAll(SAFE_CI_SGR_RE)) {
    const start = match.index!
    out += terminalText(text.slice(last, start))
    const rawParams = match[1]!
    if (rawParams === '' || rawParams.split(';').every(p => p.length > 0 && ALLOWED_CI_SGR.has(Number(p)))) {
      out += match[0]
      keptColor = true
    }
    last = start + match[0].length
  }
  out += terminalText(text.slice(last))
  return keptColor && !out.endsWith('\u001b[0m') && !out.endsWith('\u001b[m') ? out + '\u001b[0m' : out
}
const durationLimit = (s: number): string => s % 60 === 0 ? `${s / 60} min` : formatDuration(s * 1000)
const join = (facts: string[]): string => facts.filter(Boolean).join(' · ')
const countWord = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`
const uploadSize = (bytes: number): string => bytes >= 1_000_000 ? `${Math.round(bytes / 1_000_000)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`

function flagOf(flags: string[], name: string): string | undefined {
  for (let i = 0; i < flags.length; i += 2) if (flags[i] === name) return flags[i + 1]
  return undefined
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

function ownYesReason(text: string): string | undefined {
  return /^This needs your own yes: (.+)\. Run it in a terminal of your own, outside a Mercury session\.$/.exec(text)?.[1]
}

function presentSharedError(action: 'ci' | 'agent', target: string, id: string, vendor: CloudVendor, rate: number | undefined, expires: string, text: string): string[] | undefined {
  const need = text.match(/^ssh exited \d+: (Install Docker on the runner for --image|Install Docker on the runner for this Dockerfile|Install Docker Buildx on the runner for this Dockerfile|Install devcontainer CLI on the runner for this repo)/)
  if (need) {
    const dev = need[1]!.startsWith('Install devcontainer'), buildx = need[1]!.startsWith('Install Docker Buildx')
    return [
      join([target, dev ? 'this repository has a devcontainer, and the machine has no devcontainer tool' : buildx ? 'this repository has a Dockerfile, and the machine’s Docker has no Buildx to build it with' : need[1]!.endsWith('--image') ? '--image needs Docker, and the machine has none' : 'this repository has a Dockerfile, and the machine has no Docker', 'nothing ran']),
      dev ? 'Install it there (npm install -g @devcontainers/cli), or run on the machine itself: --runtime bare-ssh' : buildx ? 'Install Docker’s Buildx plugin there, or run on the machine itself: --runtime bare-ssh' : 'Install Docker there, or run on the machine itself: --runtime bare-ssh',
    ]
  }
  const sourceSentence = text.match(/^(?:ssh exited \d+: )?((?:Install [^\n]+|That machine is not Linux[^\n]+|Runner requires Linux[^\n]*))/)
  if (sourceSentence && target) {
    return [join([target, inline(sourceSentence[1]!)])]
  }
  if (text.startsWith(`Runner ${id} teardown is unconfirmed.`) && id) {
    const cause = text.trim().split('\n').at(-1)!.replace(/^.*before renting again: /u, '').replace(/^(?:Error: )?(?:ssh exited \d+: )?/u, '')
    if (vendor === 'vast') {
      return [
        join([target, `destroy sent; Vast.ai did not confirm (${cause})`]),
        join([target, `it may still bill ${money(rate ?? 0)}/hr`]),
        `Try again: mercury cloud down ${id} · it is also under /llmhost, Machines I’m paying for`,
      ]
    }
    return [
      join([target, vendor === 'modal' ? 'could not confirm the sandbox ended' : 'could not confirm the cleanup', cause]),
      join([target, vendor === 'modal' ? `if it still runs it bills ${money(rate ?? modalComputeRate)}/hr until Modal stops it, by ${clock(expires)} at the latest` : `Mercury’s folder /tmp/mercury-${id} may still be there with its processes · a watchdog on the machine removes them by ${clock(expires)}`]),
      `Try again: mercury cloud down ${id}`,
    ]
  }
  if (vendor === 'vast' && text.includes('destroy sent; Vast.ai did not confirm')) {
    const lines = text.trim().split('\n')
    const out = lines.map((line, i) => i < 2 && !line.startsWith(target + ' · ') ? `${target} · ${line}` : line)
    return out
  }
  if (text === 'Connect a Modal token in /llmhost before renting a sandbox.') return ['No Modal token is connected, so nothing was rented. In a Mercury session: /llmhost, MORE, Vendor keys, Connect Modal.']
  if (text === 'Give --cap-usd for the Modal compute rental.') return ['Give --cap-usd USD: the most Modal may bill for this sandbox’s compute. Nothing was rented.']
  if (text.startsWith('Choose box:NAME')) return ['Give --target box:NAME (a Linux machine saved with mercury host add), modal (a Modal sandbox) or vast (a Vast.ai machine). Nothing was started.']
  if (text.startsWith('cloudRunners.mode is ask,')) return [`Cloud runners are set to ask, and there is no terminal here to ask at, so mercury cloud ${action} started nothing. Run it in a terminal of your own.`]
  const inside = ownYesReason(text)
  if (inside !== undefined) return [`Starting a cloud runner needs your own yes, and ${inside}, so mercury cloud ${action} started nothing. Run it in a terminal of your own, outside a Mercury session.`]
  return undefined
}

const USAGE_LINES: Record<string, string> = {
  ci: 'Usage: mercury cloud ci --target <box:NAME|modal|vast> [--cap-usd USD] -- COMMAND [ARG …]',
  agent: 'Usage: mercury cloud agent --target <box:NAME|modal|vast> --model-budget USD -- TASK',
  mode: 'Usage: mercury cloud mode [off|ask|auto]',
  profile: 'Usage: mercury cloud profile [--save] [--regenerate] [--json]',
  ls: 'Usage: mercury cloud ls',
  logs: 'Usage: mercury cloud logs <runner> [--from N]',
  attach: 'Usage: mercury cloud attach <runner>',
  down: 'Usage: mercury cloud down <runner>',
}

function presentCommandUsage(action: string | undefined, text: string): string[] | undefined {
  if (text === 'Give the runner id from cloud ls.') return ['No runner has that id. mercury cloud ls lists them.']
  if (action && action !== '--help' && action !== '-h' && (text === CLOUD_HELP_TEXT || text.startsWith('Usage: mercury cloud ci '))) {
    const line = USAGE_LINES[action] ?? 'Usage: mercury cloud <command>'
    return [line, 'mercury cloud --help lists every command']
  }
  return undefined
}

export function reasonWords(reason: string | undefined): string {
  switch (reason) {
    case 'completed': return 'completed'
    case 'failed': return 'failed'
    case 'cancelled': return 'stopped by Ctrl+C'
    case 'deadline': return 'stopped at its time limit'
    case 'idle': return 'stopped after no use'
    case 'operator': return 'stopped by mercury cloud down'
    case 'network-limit': return 'stopped at its network charge limit'
    default: return reason ? inline(reason) : 'ended'
  }
}

export function shortCause(raw: string | undefined): string {
  if (!raw) return ''
  return inline(raw.trim().split('\n').at(-1)!.replace(/^.*before renting again: /u, '').replace(/^(?:Error: )?(?:ssh exited \d+: )?/u, ''))
}

type RelayLedger = { calls: number; spentUsd: number; maxUsd: number }

export function readRelayLedger(id: string): RelayLedger | undefined {
  const file = pathJoin(hostDirectory(), 'runners', id + '.relay')
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<RelayLedger>
    if (typeof parsed.calls === 'number' && typeof parsed.spentUsd === 'number' && typeof parsed.maxUsd === 'number') {
      return { calls: parsed.calls, spentUsd: parsed.spentUsd, maxUsd: parsed.maxUsd }
    }
  } catch { return undefined }
  return undefined
}

export function resolveTarget(record: AnyRunnerRecord, boxes: readonly HostBox[]): string {
  const labelled = (record as { targetLabel?: unknown }).targetLabel
  if (typeof labelled === 'string' && labelled) return labelled
  if (record.vendor === 'box') {
    const matched = boxes.find(b => b.kind === 'ssh' && b.target?.host === record.target.host && (b.target.port ?? 22) === (record.target.port ?? 22) && b.target.user === record.target.user && b.target.key === record.target.key)
      ?? boxes.find(b => b.kind === 'ssh' && b.target?.host === record.target.host && (b.target.port ?? 22) === (record.target.port ?? 22))
    return matched ? `box:${matched.name}` : `box:${record.target.host}`
  }
  if (record.vendor === 'vast') return 'vast'
  return record.resourceId ? `modal:${record.resourceId}` : 'modal'
}

export function inferRunnerKind(record: AnyRunnerRecord, hasRelay: boolean): 'agent' | 'ci' | '' {
  const kind = (record as { kind?: unknown }).kind
  if (kind === 'agent' || kind === 'ci') return kind
  if (hasRelay) return 'agent'
  try {
    const tail = readRunnerEvents(record.id, 0)
    for (const line of tail.lines.slice(0, 8)) {
      if (line.includes('"type":"node"') || line.includes('"type":"staged"') || line.includes('"type":"started"') || (line.includes('"type":"attached"') && !line.includes('"kind":"ci"'))) return 'agent'
      if (line.includes('"type":"runtime"') || line.includes('"type":"verdict"') || line.includes('"kind":"ci"')) return 'ci'
    }
  } catch { return '' }
  return ''
}

class CloudTerminal {
  private painted = false
  private timer?: NodeJS.Timeout
  private readonly redraw: boolean
  readonly color: boolean
  constructor(private readonly out: CloudStream, private readonly live = true) {
    this.redraw = live && out.isTTY === true && process.env.TERM !== 'dumb' && out.columns > 1 && typeof out.cursorTo === 'function' && typeof out.clearLine === 'function'
    this.color = out.isTTY === true && process.env.TERM !== 'dumb' && process.env.NO_COLOR === undefined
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

  ciLine(prefix: string, body: string): void {
    this.clear()
    this.out.write(terminalText(prefix) + ciOutputText(body, this.color) + '\n')
  }

  paint(render: (width: number) => string): void {
    if (!this.live) return
    this.clear()
    const words = render(this.width())
    if (!this.redraw) { this.line(words); return }
    this.out.write(words)
    this.painted = true
  }

  wait(render: (width: number) => string): void {
    if (!this.live) return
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

class CloudCiPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal
  private readonly flags: string[]
  private target = ''
  private command = ''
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
  private setupFailed = false
  private buildingImage = false
  private vendor: CloudVendor = 'box'
  private buildNote = ''
  private vastNet = 'network extra'
  private fragments = new Map<number, string>()
  private finish?: Extract<CiRow, { type: 'finished' }>
  private readonly replayed: boolean
  private attached = false
  private reconnectStarted?: number
  private reconnectCount = 0
  private lastReconnectWords = ''
  constructor(rest: string[], out: CloudStream = process.stdout, private readonly tell: (words: string) => void = words => process.stderr.write(words + '\n'), private readonly now: () => number = Date.now, replay?: ReplaySeed, private readonly attachMode = false) {
    this.replayed = replay !== undefined
    this.terminal = new CloudTerminal(out, !this.replayed)
    const split = rest.indexOf('--')
    this.flags = split < 0 ? rest : rest.slice(0, split)
    if (replay) {
      this.target = replay.target; this.vendor = replay.vendor; this.id = replay.id; this.expires = replay.expires; this.rate = replay.rate
    }
  }

  seedAttach(seed: ReplaySeed, parts = 1): void {
    this.target = seed.target; this.vendor = seed.vendor; this.id = seed.id; this.expires = seed.expires; this.rate = seed.rate; this.parts = parts; this.started = this.lastOutput = this.now()
  }

  private reconnectedIfNeeded(): void {
    if (this.reconnectStarted === undefined) return
    this.reconnectStarted = undefined
    this.reconnectCount = 0
    this.lastReconnectWords = ''
    this.terminal.line(`${this.target} · reconnected · the run goes on`)
  }

  private emitDetached(words: string, expiresAt: string): void {
    const elapsed = formatDuration(Math.max(0, this.now() - (this.reconnectStarted ?? this.started)))
    const fromWords = words.match(/\(([^)]+)\)\./)?.[1]
    const cause = inline(this.lastReconnectWords || fromWords || '')
    this.terminal.line(join([this.target, `gave up reaching the machine after ${elapsed}`, cause]))
    this.terminal.line(this.vendor === 'modal'
      ? `${this.target} · if the sandbox still runs it bills ${money(this.rate ?? modalComputeRate)}/hr until Modal stops it, by ${clock(expiresAt)} at the latest`
      : this.vendor === 'vast'
        ? `${this.target} · if the machine still runs it bills ${money(this.rate ?? 0)}/hr until --max-seconds (${clock(expiresAt)}) or mercury cloud down ${this.id} · mercury cloud ls shows it`
        : `${this.target} · the run goes on there until ${clock(expiresAt)}`)
    this.terminal.line(`Follow it again: mercury cloud attach ${this.id} · stop it now: mercury cloud down ${this.id}`)
  }

  private readonly status = (width: number): string => {
    const now = this.now(), runMs = Math.max(0, now - this.started)
    const wait = this.step.endsWith('…')
    const age = formatDuration(wait ? Math.max(0, now - this.phaseStarted) : runMs)
    const suffix = wait ? ' ' + age : ' · ' + age
    const ratePart = this.vendor === 'vast' && this.rate !== undefined && this.id ? `${money(this.rate)}/hr` : ''
    const billed = this.rate === undefined || !this.id ? '' : `${approxMoney(this.rate * Math.min(runMs / 1000, this.life) / 3600)} so far`
    const quiet = this.active && now - this.lastOutput >= 10_000 ? `quiet ${formatDuration(now - this.lastOutput)}` : ''
    const extra = this.buildingImage ? [this.ctrl, this.buildNote] : [ratePart, billed, quiet, this.ctrl]
    return fitStatus(`${this.target} · `, this.step, suffix, extra, width)
  }

  private defaultCtrl(many = false): string {
    if (this.vendor === 'modal') return 'Ctrl+C ends the sandbox'
    if (this.vendor === 'vast') return 'Ctrl+C destroys it'
    return many ? 'Ctrl+C stops them' : 'Ctrl+C stops it'
  }

  private phase(step: string, ctrl = this.defaultCtrl()): void {
    this.step = step; this.ctrl = ctrl; this.phaseStarted = this.now()
    this.terminal.wait(this.status)
  }

  readonly onProgress = (event: CloudRentalProgress): void => {
    const step = vastStep(event)
    if (step !== undefined) { this.phase(step, 'Ctrl+C destroys it'); return }
    if (event.type === 'image-build-start') {
      this.buildingImage = true
      this.buildNote = `about ${durationLimit(event.estimatedSeconds)}, once`
      this.phase('building Mercury’s image…', 'Ctrl+C stops waiting, not the build')
      return
    }
    if (event.type === 'image-build-done') {
      this.buildingImage = false; this.buildNote = ''
      this.terminal.line(`${this.target} · image built · ${measuredDuration(event.elapsedMs)} · kept on Modal for next time`)
      this.phase('renting a sandbox…', 'Ctrl+C ends it')
    }
  }

  async confirm(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    this.target = plan.target
    this.vendor = plan.vendor
    this.command = truncateToWidth(plan.command.map(arg).join(' '), 60)
    this.parts = plan.shards
    const parallel = Number(flagOf(this.flags, '--parallel') ?? Math.min(4, this.parts))
    const maxSeconds = Number(flagOf(this.flags, '--max-seconds') ?? 3600)
    const vast = plan.vast ?? plan.facts
    for (const notice of vast?.unconfirmedNotices ?? plan.unconfirmedNotices ?? []) this.tell(notice)
    if (this.vendor === 'vast') {
      const rate = vast?.ratePerHourUsd ?? plan.ratePerHourUsd ?? 0
      this.rate = rate
      this.life = vast?.limitSeconds ?? plan.limitSeconds ?? maxSeconds
      const est = vast?.estimatedComputeUsd ?? plan.estimatedComputeUsd ?? (rate * this.life / 3600)
      const up = vast?.inetUpCostPerGb ?? plan.inetUpCostPerGb
      const down = vast?.inetDownCostPerGb ?? plan.inetDownCostPerGb
      const freeNet = up === 0 && down === 0
      const pricedNet = up !== undefined && down !== undefined && (up > 0 || down > 0)
      this.vastNet = freeNet ? 'network free' : pricedNet ? `network ${perGb(up)}/GB out and ${perGb(down)}/GB in` : 'network extra'
      const billsLine = freeNet
        ? `BILLS · Vast.ai bills your account for the machine · ${money(rate)}/hr with its disk · network is free on this machine · ~${money(est)} for ${durationLimit(this.life)} · an estimate, not a cap`
        : pricedNet
          ? `BILLS · Vast.ai bills your account for the machine · ${money(rate)}/hr with its disk · ~${money(est)} for ${durationLimit(this.life)} · an estimate, not a cap`
          : `BILLS · Vast.ai bills your account for the machine · ${money(rate)}/hr with its disk · network is extra, at the host’s price · ~${money(est)} for ${durationLimit(this.life)} · an estimate, not a cap`
      const maxNet = vast?.maxNetworkUsd ?? plan.maxNetworkUsd ?? VAST_DEFAULT_MAX_NETWORK_USD
      const netLine = pricedNet ? [vastNetworkLine(up, down, vast?.freeNetworkOffer, maxNet)] : []
      const card = [
        join([`Run on ${this.target}`, this.command, this.parts > 1 ? `${this.parts} parts, ${parallel} at a time` : '']),
        'SENDS · every file of this commit and your changes to tracked files, secrets in them included · not its history, no untracked file, nothing from outside this repository',
        'SEEN BY · whoever hosts that Vast.ai machine can read what is sent and everything that runs there',
        ...(forcedRuntimeForVendor(this.vendor) === 'bare-ssh'
          ? ['RUNS · on the machine itself · a Vast.ai machine is a container with no Docker, so a Dockerfile or devcontainer in this repository is not used']
          : []),
        billsLine + VAST_START_WAIT,
        ...netLine,
        `ENDS · when the command ends, on Ctrl+C, or after ${durationLimit(this.life)}: Mercury destroys the machine and checks that it is gone`,
        'IF THIS COMPUTER IS GONE · billing goes on until you next run Mercury, or until your Vast.ai balance runs out · a saved card removes that last limit',
        `KEY · ${vendorKeyNotice('vast')}`,
      ]
      this.tell(card.join('\n'))
      const q = pricedNet
        ? `Rent a Vast.ai machine at ${money(rate)}/hr, its network billed by the GB (watched to ${chargeMoney(maxNet)}), and run ${this.command}?`
        : `Rent a Vast.ai machine at ${money(rate)}/hr and run ${this.command}?`
      if (ask && !await ask(q)) return false
      this.started = this.lastOutput = this.now()
      this.phase('renting a Vast.ai machine…', 'Ctrl+C destroys it')
      return true
    }
    const modal = this.vendor === 'modal'
    const cap = modal ? modalCapInfo(plan.capUsd ?? 0, maxSeconds) : { life: runnerComputeSeconds(0, 0, maxSeconds * 1000), most: '$0.00' }
    this.life = cap.life
    const firstTime = modal && plan.buildsDefaultImage
      ? [`FIRST TIME · builds Mercury’s image on Modal, about ${durationLimit(plan.defaultImageBuildEstimateSeconds ?? 60)}, once · its time counts in the same limit`]
      : []
    const card = [
      join([`Run on ${this.target}`, this.command, this.parts > 1 ? `${this.parts} parts, ${parallel} at a time` : '']),
      'SENDS · every file of this commit and your changes to tracked files, secrets in them included · not its history, no untracked file, nothing from outside this repository',
      modal ? 'SEEN BY · Modal runs the sandbox and can read what is sent and everything that runs there' : `SEEN BY · whoever runs ${this.target} can read what is sent and everything that runs there`,
      ...firstTime,
      modal ? `BILLS · Modal bills your account for a sandbox · ${money(modalComputeRate)}/hr · at most ${cap.most} of compute: Modal stops it after ${durationLimit(this.life)} · a volume and network are extra` : `BILLS · nothing new · ${this.target} is a machine you already run`,
      modal ? 'ENDS · when the command ends, on Ctrl+C, or when Modal stops it, with this computer on or off' : `ENDS · when the command ends, on Ctrl+C, or after ${durationLimit(this.life)} · Mercury removes its folder and the machine stays on`,
    ]
    this.tell(card.join('\n'))
    if (ask && !await ask(modal ? `Rent a Modal sandbox (at most ${cap.most} of compute) and run ${this.command}?` : `Run ${this.command} on ${this.target}?`)) return false
    this.started = this.lastOutput = this.now()
    this.phase(modal ? 'renting a sandbox…' : 'connecting…', modal ? 'Ctrl+C ends it' : 'Ctrl+C stops · nothing has started')
    return true
  }

  confirmCi(plan: CiPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    return this.confirm(plan, ask)
  }

  private log(shard: number, text: string, flush = false): void {
    const emit = (raw: string): void => {
      const clean = collapseCr(raw)
      const prefix = this.parts > 1 && shard >= 0
        ? (clean ? `${shard + 1}│ ` : `${shard + 1}│`)
        : (clean ? '│ ' : '│')
      this.terminal.ciLine(prefix, clean)
    }
    const lines = ((this.fragments.get(shard) ?? '') + text).split('\n')
    const tail = lines.pop()!
    for (const line of lines) emit(line)
    if ((flush || tail.length >= 65536) && tail) { emit(tail); this.fragments.delete(shard) }
    else if (tail) this.fragments.set(shard, tail)
    else this.fragments.delete(shard)
  }
  readonly write = (line: string): void => {
    const r = JSON.parse(line) as CiRow
    if (r.type === 'image-build-start' || r.type === 'image-build-done') {
      this.onProgress(r); return
    }
    const say = (words: string): void => this.terminal.line(this.target + ' · ' + words)
    switch (r.type) {
      case 'lease':
        this.buildingImage = false; this.buildNote = ''
        this.id = r.runner; if (r.vendor) this.vendor = r.vendor; this.rate = r.pricePerHour ?? this.rate; this.expires = r.expiresAt
        if (r.hostKeySaved) say(`first connection to ${inline(r.hostKeySaved.host)} port ${r.hostKeySaved.port} · its host key is saved · ${inline(r.hostKeySaved.key)}`)
        if (this.vendor === 'vast' && this.rate !== undefined) say(`machine rented · ${money(this.rate)}/hr with its disk, ${this.vastNet} · runner ${this.id} · Mercury destroys it by ${clock(this.expires)}`)
        else if (this.vendor === 'modal' && this.rate !== undefined) say(`sandbox rented · ${money(this.rate)}/hr · Modal stops it by ${clock(this.expires)} · runner ${this.id}`)
        else say(`connected · runner ${this.id} · ends by ${clock(this.expires)}`)
        this.phase('sending your commit…'); break
      case 'runtime': {
        this.parts = r.shards
        const image = flagOf(this.flags, '--image')
        const runtime = r.mode === 'bare-ssh' ? 'runs on the machine itself' : r.mode === 'dockerfile' ? 'runs in an image built from its Dockerfile' : r.mode === 'devcontainer' ? 'runs in the repository’s devcontainer' : image ? `runs in the image ${image}` : 'runs in a container'
        say(join([`commit ${r.commit.slice(0, 7)} sent with your tracked changes`, runtime, r.shards > 1 ? `${r.shards} parts, ${r.parallel} at a time` : '']))
        if (r.mode === 'dockerfile') this.phase('building the image…')
        break
      }
      case 'attached':
        this.attached = true; this.startedAny = true; this.lastOutput = this.now()
        if (r.shards) this.parts = r.shards
        if (r.completed) this.ended = r.completed
        say(`following runner ${this.id} again`)
        this.phase(this.parts > 1 ? `following ${this.parts} parts…` : 'following the run…', 'Ctrl+C stops following, the run goes on'); break
      case 'log': case 'build':
        this.reconnectedIfNeeded()
        this.lastOutput = this.now(); this.log(r.shard ?? -1, r.text); this.terminal.refresh(this.status); break
      case 'setup-start':
        this.log(-1, '', true); this.startedAny = true; this.lastOutput = this.now()
        this.phase('running setup…', this.attachMode ? 'Ctrl+C stops following, the run goes on' : this.defaultCtrl()); break
      case 'setup':
        this.reconnectedIfNeeded()
        this.lastOutput = this.now(); this.log(-2, r.text); this.terminal.refresh(this.status); break
      case 'setup-verdict':
        this.reconnectedIfNeeded()
        this.log(-2, '', true)
        if (r.code !== 0) this.setupFailed = true
        say(`setup ${r.code === 0 ? 'passed' : 'failed · exit ' + r.code} · ${measuredDuration(r.wallMs)}`)
        if (r.code !== 0) this.phase(this.vendor === 'modal' ? 'ending the sandbox…' : this.vendor === 'vast' ? 'destroying the machine…' : 'removing Mercury’s folder…', '')
        break
      case 'start':
        this.log(-1, '', true); this.startedAny = true; this.active++; this.lastOutput = this.now()
        if (this.parts > 1) say(`part ${r.shard + 1} of ${this.parts} started`)
        this.phase(this.parts === 1 ? `running ${this.command || 'command'}` : `running ${this.active} of ${this.parts} parts`, this.attachMode ? 'Ctrl+C stops following, the run goes on' : this.defaultCtrl(this.parts > 1)); break
      case 'verdict':
        this.reconnectedIfNeeded()
        this.log(r.shard, '', true); this.active = Math.max(0, this.active - 1); this.ended++; if (r.code === 0) this.passed++
        say(`${this.parts === 1 ? (this.command || 'command') : `part ${r.shard + 1} of ${this.parts}`} ${r.code === 0 ? 'passed' : 'failed · exit ' + r.code} · ${measuredDuration(r.wallMs)}`)
        if (this.ended === this.parts) this.phase(this.vendor === 'modal' ? 'ending the sandbox…' : this.vendor === 'vast' ? 'destroying the machine…' : 'removing Mercury’s folder…', '')
        else { this.step = `running ${this.active} of ${this.parts} parts`; this.terminal.refresh(this.status) }
        break
      case 'reconnecting': {
        this.lastReconnectWords = inline(r.words)
        this.reconnectCount++
        if (this.reconnectStarted === undefined) {
          this.reconnectStarted = this.now()
          const detail = this.lastReconnectWords ? ` (${this.lastReconnectWords})` : ''
          say(`connection lost${detail} · reconnecting; the run goes on there`)
        }
        this.phase('reconnecting…', this.attachMode ? 'Ctrl+C stops following, the run goes on' : this.defaultCtrl()); break
      }
      case 'detached':
        this.terminal.stop()
        this.emitDetached(r.words, r.expiresAt); break
      case 'warning':
        this.terminal.line(inline(r.words))
        this.terminal.refresh(this.status); break
      case 'failed':
        if (this.replayed) for (const words of presentSharedError('ci', this.target, this.id, this.vendor, this.rate, this.expires, r.words) ?? [`${this.target} · ${inline(r.words)}`]) this.terminal.line(words)
        break
      case 'finished': this.finish = r; this.terminal.stop(); break
    }
  }

  readonly print = (text: string): void => {
    this.terminal.stop()
    if (this.finish && text === this.finish.reason) return
    if (this.buildingImage && !this.id && text === 'cancelled') {
      this.buildingImage = false
      this.terminal.line(`${this.target} · stopped waiting for the image · no sandbox was started · the build may still finish at Modal and bill its seconds; the next run finds it or builds again`)
      return
    }
    if (this.attachMode && text === 'cancelled' && this.attached && !this.finish) {
      const until = this.expires ? ` until ${clock(this.expires)}` : ''
      this.terminal.line(`${this.target} · stopped following · the run goes on there${until}`)
      this.terminal.line(`Follow it again: mercury cloud attach ${this.id} · stop it: mercury cloud down ${this.id}`)
      return
    }
    const lines = presentCommandUsage(this.attachMode ? 'attach' : 'ci', text) ?? presentSharedError('ci', this.target, this.id, this.vendor, this.rate, this.expires, text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {
    this.terminal.stop()
    for (const shard of this.fragments.keys()) this.log(shard, '', true)
    const r = this.finish
    if (!r) return
    const reason = r.reason, state = reason === 'cancelled' ? 'stopped by Ctrl+C' : reason === 'deadline' ? 'stopped at its time limit' : reason === 'idle' ? 'stopped after no use' : reason === 'operator' ? 'stopped by mercury cloud down from another terminal' : reason === 'network-limit' ? 'stopped at its network charge limit' : this.setupFailed ? 'setup failed' : this.parts > 1 && (reason === 'completed' || reason === 'failed') ? `${this.passed} of ${this.parts} parts passed` : reason === 'completed' ? 'done' : reason
    const time = r.elapsedMs !== undefined ? measuredDuration(r.elapsedMs) : ''
    const after = this.vendor === 'modal'
      ? r.estimatedComputeUsd !== undefined
        ? `the sandbox is ended · ${approxMoney(r.estimatedComputeUsd)} of compute` + (reason === 'completed' || reason === 'failed' ? ' · a volume and network are extra' : '')
        : 'the sandbox is ended'
      : this.vendor === 'vast'
        ? r.estimatedComputeUsd !== undefined
          ? `the machine is destroyed, and Vast.ai no longer lists it · ${approxMoney(r.estimatedComputeUsd)} for the machine and its disk, ${this.vastNet === 'network free' ? 'network free' : 'network extra'}`
          : 'the machine is destroyed, and Vast.ai no longer lists it'
        : (reason === 'cancelled' && this.active ? 'the command was killed there · ' : '') + 'Mercury’s folder is removed · the machine stays on'
    this.terminal.line(join([this.target, state, time, after]))
    if (reason === 'failed' && this.startedAny) this.terminal.line(`Its log again: mercury cloud logs ${this.id}`)
    else if (reason === 'deadline' && this.vendor === 'box') this.terminal.line('A longer run: add --max-seconds <N>')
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

function nodeArrivalWords(row: Extract<AgentRow, { type: 'node' }>): string {
  const site = (address: string | undefined): string => { try { return inline(new URL(address ?? '').hostname) } catch { return 'the pinned address' } }
  if (row.road === 'fetched') return `the machine downloaded Mercury’s Node from ${site(row.from)} itself · it is the archive this build pins`
  const sending = `sending Mercury’s Node from this computer (${uploadSize(row.bytes)})`
  const tool = inline(row.tool ?? '')
  switch (row.why) {
    case 'no-tool': return `${sending} · the machine has neither curl nor wget to download it itself`
    case 'digest': return `what the machine downloaded from ${site(row.from)} is not the Node archive this build pins, so none of it is used · ${sending}`
    case 'timeout': return `the machine’s own download of Mercury’s Node from ${site(row.from)} did not finish in ${row.seconds ?? 0} s · ${sending}`
    case 'failed': return `the machine could not download Mercury’s Node from ${site(row.from)} itself (${tool} exited ${row.exit ?? 0}) · ${sending}`
  }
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
  if (maxCalls) return `It has made its ${countWord(Number(maxCalls[1]), 'model call')}, the limit you set. Start it again with a larger --max-calls; its commits so far are at the ref below.`
  const buildDiff = clean.match(/^The cloud runner runs Mercury build ([^ ]+) and this computer runs ([^;]+);/u)
  if (buildDiff && id) return `Mercury on this computer changed during the run (build ${buildDiff[1]} there, ${buildDiff[2]} here) · start the agent again; its commits so far are at refs/mercury/cloud/${id}/head`
  return clean
}

class CloudAgentPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal
  private readonly flags: string[]
  private readonly task: string
  private target = ''
  private vendor: CloudVendor = 'box'
  private started = 0
  private phaseStarted = 0
  private lastRow = 0
  private startedAny = false
  private buildingImage = false
  private buildNote = ''
  private vastNet = 'network extra'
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
  private modelWait?: { waiting: number; spentUsd: number; heldUsd: number; budgetUsd: number; since: number }
  private commits = 0
  private ref?: string
  private attached = false
  private readonly callTools = new Map<string, string>()
  private readonly seenCommits = new Set<string>()
  private finish?: Extract<AgentRow, { type: 'finished' }>
  private readonly replayed: boolean
  constructor(rest: string[], out: CloudStream = process.stdout, private readonly tell: (words: string) => void = words => process.stderr.write(words + '\n'), private readonly now: () => number = Date.now, replay?: ReplaySeed, private readonly attachMode = false) {
    this.replayed = replay !== undefined
    this.terminal = new CloudTerminal(out, !this.replayed)
    const split = rest.indexOf('--')
    this.flags = split < 0 ? rest : rest.slice(0, split)
    this.task = split < 0 ? '' : truncateToWidth(inline(rest.slice(split + 1).join(' ')), 60)
    if (replay) {
      this.target = replay.target; this.vendor = replay.vendor; this.id = replay.id; this.expires = replay.expires; this.rate = replay.rate
    }
  }

  seedAttach(seed: ReplaySeed, budgetUsd?: number): void {
    this.target = seed.target; this.vendor = seed.vendor; this.id = seed.id; this.expires = seed.expires; this.rate = seed.rate
    if (budgetUsd !== undefined) this.budgetUsd = budgetUsd
    this.ref = `refs/mercury/cloud/${seed.id}/head`
    this.started = this.lastRow = this.now()
  }

  private defaultCtrl(): string {
    if (this.vendor === 'modal') return 'Ctrl+C ends the sandbox'
    if (this.vendor === 'vast') return 'Ctrl+C destroys it'
    return 'Ctrl+C stops it'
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
    const ratePart = this.vendor === 'vast' && this.rate !== undefined && this.id ? `${money(this.rate)}/hr` : ''
    const compute = this.rate === undefined || !this.id ? '' : `${approxMoney(this.rate * Math.min(elapsedMs / 1000, this.life) / 3600)} so far`
    if (this.step !== undefined) {
      const wait = this.step.endsWith('…')
      const age = formatDuration(wait ? Math.max(0, now - this.phaseStarted) : elapsedMs)
      const suffix = wait ? ' ' + age : ' · ' + age
      const extra = this.buildingImage ? [this.ctrl, this.buildNote] : [ratePart, compute, this.ctrl]
      return fitStatus(`${this.target} · `, this.step, suffix, extra, width)
    }
    if (this.modelWait) {
      const waitAge = formatDuration(Math.max(0, now - this.modelWait.since))
      const who = this.modelWait.waiting === 1 ? '1 model call waits' : `${this.modelWait.waiting} model calls wait`
      const base = `${this.target} · agent · ${who} for room in the ${exactMoney(this.modelWait.budgetUsd)} budget · ${waitAge}`
      const shortMoney = `${approxMoney(this.modelWait.spentUsd)} spent, ${money(this.modelWait.heldUsd)} held`
      const longMoney = `${shortMoney} for calls still running`
      const extras = [ratePart, compute, this.ctrl].filter(Boolean)
      const pick = (leadText: string): string => {
        let out = leadText
        for (const extra of extras) {
          if (stringWidth(out) + 3 + stringWidth(extra) > width) break
          out += ' · ' + extra
        }
        return truncateToWidth(out, width)
      }
      if (stringWidth(base) + 3 + stringWidth(longMoney) <= width) return pick(`${base} · ${longMoney}`)
      if (stringWidth(base) + 3 + stringWidth(shortMoney) <= width) return pick(`${base} · ${shortMoney}`)
      return truncateToWidth(base, width)
    }
    const age = formatDuration(Math.max(0, now - (this.toolStarted ?? this.started)))
    const spend = this.calls !== undefined && this.spentUsd !== undefined
      ? this.budgetUsd !== undefined
        ? `${countWord(this.calls, 'call')}, ~${money(this.spentUsd)} of ${exactMoney(this.budgetUsd)}`
        : `${countWord(this.calls, 'call')}, ~${money(this.spentUsd)} so far`
      : ''
    const quiet = now - this.lastRow >= 10_000 ? `quiet ${formatDuration(now - this.lastRow)}` : ''
    return fitStatus(`${this.target} · agent · `, this.doing, ` · ${age}`, [spend, ratePart, compute, quiet, this.ctrl], width)
  }

  private phase(step: string, ctrl = this.defaultCtrl()): void {
    this.step = step; this.ctrl = ctrl; this.phaseStarted = this.now()
    this.terminal.wait(this.status)
  }

  readonly onProgress = (event: CloudRentalProgress): void => {
    const step = vastStep(event)
    if (step !== undefined) { this.phase(step, 'Ctrl+C destroys it'); return }
    if (event.type === 'image-build-start') {
      this.buildingImage = true
      this.buildNote = `about ${durationLimit(event.estimatedSeconds)}, once`
      this.phase('building Mercury’s image…', 'Ctrl+C stops waiting, not the build')
      return
    }
    if (event.type === 'image-build-done') {
      this.buildingImage = false; this.buildNote = ''
      this.terminal.line(`${this.target} · image built · ${measuredDuration(event.elapsedMs)} · kept on Modal for next time`)
      this.phase('renting a sandbox…', 'Ctrl+C ends it')
    }
  }

  async confirm(plan: ExtendedAgentPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
    this.target = plan.target
    this.vendor = plan.vendor
    this.budgetUsd = plan.modelBudgetUsd
    const maxSeconds = Number(flagOf(this.flags, '--max-seconds') ?? 3600)
    const budget = exactMoney(plan.modelBudgetUsd)
    const unpriced = plan.models.filter(name => modelPricingBasis(name) === 'unpriced')
    const unpricedClause = unpriced.length ? ` · Mercury has no price for ${unpriced.join(', ')}: only the ${plan.maxCalls}-call limit stops those` : ''
    const vast = plan.vast ?? plan.facts
    for (const notice of vast?.unconfirmedNotices ?? plan.unconfirmedNotices ?? []) this.tell(notice)
    if (this.vendor === 'vast') {
      const rate = vast?.ratePerHourUsd ?? plan.ratePerHourUsd ?? 0
      this.rate = rate
      this.life = vast?.limitSeconds ?? plan.limitSeconds ?? maxSeconds
      const est = vast?.estimatedComputeUsd ?? plan.estimatedComputeUsd ?? (rate * this.life / 3600)
      const up = vast?.inetUpCostPerGb ?? plan.inetUpCostPerGb
      const down = vast?.inetDownCostPerGb ?? plan.inetDownCostPerGb
      const freeNet = up === 0 && down === 0
      const pricedNet = up !== undefined && down !== undefined && (up > 0 || down > 0)
      this.vastNet = freeNet ? 'network free' : pricedNet ? `network ${perGb(up)}/GB out and ${perGb(down)}/GB in` : 'network extra'
      const billsLine = freeNet
        ? `BILLS · Vast.ai bills your account for the machine · ${money(rate)}/hr with its disk · network is free on this machine · ~${money(est)} for ${durationLimit(this.life)} · an estimate, not a cap`
        : pricedNet
          ? `BILLS · Vast.ai bills your account for the machine · ${money(rate)}/hr with its disk · ~${money(est)} for ${durationLimit(this.life)} · an estimate, not a cap`
          : `BILLS · Vast.ai bills your account for the machine · ${money(rate)}/hr with its disk · network is extra, at the host’s price · ~${money(est)} for ${durationLimit(this.life)} · an estimate, not a cap`
      const maxNet = vast?.maxNetworkUsd ?? plan.maxNetworkUsd ?? VAST_DEFAULT_MAX_NETWORK_USD
      const netLine = pricedNet ? [vastNetworkLine(up, down, vast?.freeNetworkOffer, maxNet)] : []
      const card = [
        join([`Start an agent on ${this.target}`, this.task]),
        'SENDS · every file of this commit, secrets in them included, the task, and this build of Mercury · not its history, nothing uncommitted, nothing from outside this repository',
        NODE_DOWNLOAD,
        'SEEN BY · whoever hosts that Vast.ai machine can read what is sent and everything that runs there',
        'RUNS · without permission prompts, as the SSH user on that machine · this computer makes its model calls, so no key or sign-in goes there',
        billsLine + VAST_START_WAIT,
        ...netLine,
        `BILLS · model calls on your accounts · ${plan.models.join(', ')} · no new call once they have cost ${budget} or after ${plan.maxCalls} calls · calls already running can pass it${unpricedClause}`,
        `ENDS · when the agent finishes, on Ctrl+C, or after ${durationLimit(this.life)}: Mercury destroys the machine and checks that it is gone`,
        'IF THIS COMPUTER IS GONE · billing goes on until you next run Mercury, or until your Vast.ai balance runs out · a saved card removes that last limit',
        `KEY · ${vendorKeyNotice('vast')}`,
        'RETURNS · its commits as refs/mercury/cloud/<runner>/head · nothing is merged or checked out · they were written on that machine: read them before you merge',
      ]
      this.tell(card.join('\n'))
      const q = pricedNet
        ? `Rent a Vast.ai machine at ${money(rate)}/hr, its network billed by the GB (watched to ${chargeMoney(maxNet)}), and start the agent, with up to ${budget} of model calls?`
        : `Rent a Vast.ai machine at ${money(rate)}/hr and start the agent, with up to ${budget} of model calls?`
      if (ask && !await ask(q)) return false
      this.started = this.lastRow = this.now()
      this.phase('renting a Vast.ai machine…', 'Ctrl+C destroys it')
      return true
    }
    const modal = this.vendor === 'modal'
    const cap = modal ? modalCapInfo(plan.capUsd ?? 0, maxSeconds) : { life: runnerComputeSeconds(0, 0, maxSeconds * 1000), most: '$0.00' }
    this.life = cap.life
    const firstTime = modal && plan.buildsDefaultImage
      ? [`FIRST TIME · builds Mercury’s image on Modal, about ${durationLimit(plan.defaultImageBuildEstimateSeconds ?? 60)}, once · its time counts in the same limit`]
      : []
    const card = [
      join([`Start an agent on ${this.target}`, this.task]),
      'SENDS · every file of this commit, secrets in them included, the task, and this build of Mercury · not its history, nothing uncommitted, nothing from outside this repository',
      NODE_DOWNLOAD,
      modal ? 'SEEN BY · Modal runs the sandbox and can read what is sent and everything that runs there' : `SEEN BY · whoever runs ${this.target} can read what is sent and everything that runs there`,
      'RUNS · without permission prompts, as the SSH user on that machine · this computer makes its model calls, so no key or sign-in goes there',
      ...firstTime,
      ...(modal ? [`BILLS · Modal bills your account for a sandbox · ${money(modalComputeRate)}/hr · at most ${cap.most} of compute: Modal stops it after ${durationLimit(this.life)} · a volume and network are extra`] : []),
      `BILLS · model calls on your accounts · ${plan.models.join(', ')} · no new call once they have cost ${budget} or after ${plan.maxCalls} calls · calls already running can pass it${unpricedClause}`,
      modal
        ? `ENDS · when the agent finishes, on Ctrl+C, or when Modal stops it after ${durationLimit(this.life)}, with this computer on or off`
        : `ENDS · when the agent finishes, on Ctrl+C, or after ${durationLimit(this.life)} · Mercury removes its folder and the machine stays on`,
      'RETURNS · its commits as refs/mercury/cloud/<runner>/head · nothing is merged or checked out · they were written on that machine: read them before you merge',
    ]
    this.tell(card.join('\n'))
    if (ask && !await ask(modal ? `Rent a Modal sandbox (at most ${cap.most} of compute) and start the agent, with up to ${budget} of model calls?` : `Start the agent on ${this.target}, with up to ${budget} of model calls?`)) return false
    this.started = this.lastRow = this.now()
    this.phase(modal ? 'renting a sandbox…' : 'connecting…', modal ? 'Ctrl+C ends it' : 'Ctrl+C stops · nothing has started')
    return true
  }

  confirmAgent(plan: ExtendedAgentPlan, ask?: (question: string) => Promise<boolean>): Promise<boolean> {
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
      if (tool !== 'CrewBoard') this.terminal.line(truncateToWidth(join([this.target, tool, gist]), this.terminal.width()))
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
    if (r.type === 'image-build-start' || r.type === 'image-build-done') {
      this.onProgress(r); return
    }
    const say = (words: string): void => this.terminal.line(this.target + ' · ' + words)
    switch (r.type) {
      case 'lease':
        this.buildingImage = false; this.buildNote = ''
        this.id = r.runner; if (r.vendor) this.vendor = r.vendor; this.rate = r.pricePerHour ?? this.rate; this.expires = r.expiresAt
        if (r.hostKeySaved) say(`first connection to ${inline(r.hostKeySaved.host)} port ${r.hostKeySaved.port} · its host key is saved · ${inline(r.hostKeySaved.key)}`)
        if (this.vendor === 'vast' && this.rate !== undefined) say(`machine rented · ${money(this.rate)}/hr with its disk, ${this.vastNet} · runner ${this.id} · Mercury destroys it by ${clock(this.expires)}`)
        else if (this.vendor === 'modal' && this.rate !== undefined) say(`sandbox rented · ${money(this.rate)}/hr · Modal stops it by ${clock(this.expires)} · runner ${this.id}`)
        else say(`connected · runner ${this.id} · ends by ${clock(this.expires)}`)
        this.phase('sending your commit and Mercury’s build…'); break
      case 'node':
        say(nodeArrivalWords(r)); break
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
        this.ctrl = this.defaultCtrl()
        this.terminal.wait(this.status); break
      case 'agent':
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        if (r.row && typeof r.row === 'object') this.nested(r.row)
        else if (typeof r.text === 'string' && inline(r.text)) this.terminal.line(truncateToWidth(`${this.target} · ${inline(r.text)}`, this.terminal.width()))
        break
      case 'board': {
        this.lastRow = this.now()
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
          if (r.uninspected) {
            const cause = r.uninspected.match(/\(([^)]+)\)/)?.[1] ?? (r.uninspected.includes('too large') ? 'it is too large' : inline(r.uninspected))
            say(`${countWord(r.commits, 'commit')} fetched, not inspected (${inline(cause)}) · nothing in them has been checked: read every file before you merge`)
          } else {
            say(`${countWord(r.commits, 'commit')} fetched · ${r.head.slice(0, 7)} · ${r.ref}`)
          }
          const fresh = (r.log ?? []).filter(item => {
            if (this.seenCommits.has(item.id)) return false
            this.seenCommits.add(item.id)
            return true
          })
          for (const item of fresh.slice(0, 10)) {
            this.terminal.line(truncateToWidth(`  ${item.id.slice(0, 7)} ${inline(item.subject)}`, this.terminal.width()))
          }
          if (fresh.length > 10) this.terminal.line(`  … and ${fresh.length - 10} more: git log --oneline HEAD..${r.ref} | cat -v`)
          const cap = (items: readonly string[]): { text: string; cut: boolean } => items.length <= 4
            ? { text: items.join(', '), cut: false }
            : { text: `${items.slice(0, 4).join(', ')} and ${items.length - 4} more`, cut: true }
          let anyCut = false
          if (r.steers?.length) {
            const list = cap(r.steers.map(p => truncateToWidth(inline(p), 60)))
            anyCut ||= list.cut
            say(`these change what Mercury runs or reads here once merged: ${list.text} · read them first`)
          }
          if (r.links?.length) {
            const list = cap(r.links.map(l => `${truncateToWidth(inline(l.path), 60)} → ${truncateToWidth(inline(l.target), 60)}`))
            anyCut ||= list.cut
            say(`links in it: ${list.text}`)
          }
          if (r.collides?.length) {
            const list = cap(r.collides.map(([a, b]) => `${truncateToWidth(inline(a), 60)} / ${truncateToWidth(inline(b), 60)}`))
            anyCut ||= list.cut
            say(`names that collide on this disk: ${list.text}`)
          }
          if (anyCut) this.terminal.line(`Every changed path: git diff --stat HEAD...${r.ref} | cat -v`)
          if (r.controlChars?.length) {
            const list = cap(r.controlChars.map(p => truncateToWidth(inline(p), 60)))
            say(`${list.text} ${r.controlChars.length === 1 ? 'holds' : 'hold'} characters a terminal hides · read ${r.controlChars.length === 1 ? 'it' : 'them'} with cat -v`)
          }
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
      case 'model-wait':
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        if (r.waiting > 0) {
          this.modelWait = { waiting: r.waiting, spentUsd: r.spentUsd, heldUsd: r.heldUsd, budgetUsd: r.budgetUsd, since: this.modelWait?.since ?? this.now() }
          this.terminal.wait(this.status)
        } else {
          this.modelWait = undefined
          this.terminal.refresh(this.status)
        }
        break
      case 'returned': {
        this.lastRow = this.now()
        this.reconnectedIfNeeded()
        if (r.commits > 0 && r.ref) { this.commits = r.commits; this.ref = r.ref }
        const result = r.commits > 0 && r.ref ? `${countWord(r.commits, 'commit')} at ${r.ref}` : 'it made no commit'
        say(`${r.code === 0 ? 'the agent finished' : `the agent stopped early (exit ${r.code})`} · ${result}`)
        this.phase(this.vendor === 'modal' ? 'ending the sandbox…' : this.vendor === 'vast' ? 'destroying the machine…' : 'removing Mercury’s folder…', ''); break
      }
      case 'attached':
        this.attached = true
        this.startedAny = true
        this.calls = r.calls; this.spentUsd = r.spentUsd
        say(`following runner ${this.id} again · ${countWord(r.calls, 'model call')}, ~${money(r.spentUsd)} so far`)
        this.step = undefined
        this.doing = 'waiting for the model'
        this.lastRow = this.now()
        this.ctrl = 'Ctrl+C stops following, the agent goes on'
        this.terminal.wait(this.status); break
      case 'detached': {
        this.terminal.stop()
        this.emitDetached(r.words, r.expiresAt)
        break
      }
      case 'warning':
        this.terminal.line(inline(r.words))
        this.terminal.refresh(this.status); break
      case 'failed':
        if (this.replayed) for (const words of presentSharedError('agent', this.target, this.id, this.vendor, this.rate, this.expires, r.words) ?? [`${this.target} · ${inline(r.words)}`]) this.terminal.line(words)
        break
      case 'finished':
        this.finish = r; this.terminal.stop(); break
    }
  }

  private spendWords(): string {
    if (this.calls === undefined || this.spentUsd === undefined) return ''
    const head = countWord(this.calls, 'model call')
    return this.budgetUsd !== undefined
      ? `${head}, ~${money(this.spentUsd)} of ${exactMoney(this.budgetUsd)}`
      : `${head}, ~${money(this.spentUsd)} so far`
  }

  private emitDetached(words: string, expiresAt: string): void {
    const elapsed = formatDuration(Math.max(0, this.now() - (this.reconnectStarted ?? this.started)))
    const fromWords = words.match(/\(([^)]+)\)\./)?.[1]
    const cause = inline(this.lastReconnectWords || fromWords || '')
    this.terminal.line(join([this.target, `gave up reaching the machine after ${elapsed}`, cause, this.spendWords()]))
    const ref = this.ref ?? `refs/mercury/cloud/${this.id}/head`
    this.terminal.line(this.vendor === 'modal'
      ? `${this.target} · if the sandbox still runs it bills ${money(this.rate ?? modalComputeRate)}/hr until Modal stops it, by ${clock(expiresAt)} at the latest · commits fetched so far are at ${ref}`
      : this.vendor === 'vast'
        ? `${this.target} · if the machine still runs it bills ${money(this.rate ?? 0)}/hr until you destroy it · commits fetched so far are at ${ref}`
        : `${this.target} · the agent goes on there until ${clock(expiresAt)}, and your code stays on that machine until then · commits fetched so far are at ${ref}`)
    this.terminal.line(`Follow it again: mercury cloud attach ${this.id} · remove it now: mercury cloud down ${this.id}`)
  }

  readonly print = (text: string): void => {
    this.terminal.stop()
    if (this.finish && text === this.finish.reason) return
    if (this.buildingImage && !this.id && text === 'cancelled') {
      this.buildingImage = false
      this.terminal.line(`${this.target} · stopped waiting for the image · no sandbox was started · the build may still finish at Modal and bill its seconds; the next run finds it or builds again`)
      return
    }
    if (this.attachMode && text === 'cancelled' && this.attached && !this.finish) {
      const until = this.expires ? ` until ${clock(this.expires)}` : ''
      this.terminal.line(`${this.target} · stopped following · the agent goes on there${until}`)
      this.terminal.line(`Follow it again: mercury cloud attach ${this.id} · stop it: mercury cloud down ${this.id}`)
      return
    }
    if (this.attachMode) {
      const endedMatch = text.match(/^Runner (run-[0-9a-f-]+) is (released|unconfirmed|opening);/)
      if (endedMatch) {
        let why = endedMatch[2]!
        try {
          const rec = readRunnerRecord(endedMatch[1]!)
          why = reasonWords(rec.reason ?? rec.status)
        } catch {}
        this.terminal.line(`Runner ${endedMatch[1]} has ended (${why}), so there is nothing to follow. Its log: mercury cloud logs ${endedMatch[1]}`)
        return
      }
      const noAgent = text.match(/^Runner (run-[0-9a-f-]+) has no agent started from this computer/)
      if (noAgent) {
        this.terminal.line(`Runner ${noAgent[1]} runs a command, not an agent, and its own terminal follows it. Its log so far: mercury cloud logs ${noAgent[1]}`)
        return
      }
      if (text.startsWith('the runner cannot be reached over SSH after') && this.id) {
        this.emitDetached(text, this.expires)
        return
      }
    }
    const lines = presentCommandUsage(this.attachMode ? 'attach' : 'agent', text) ?? presentSharedError('agent', this.target, this.id, this.vendor, this.rate, this.expires, text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {
    this.terminal.stop()
    const r = this.finish
    if (!r) return
    const reason = r.reason
    const time = r.elapsedMs !== undefined ? measuredDuration(r.elapsedMs) : ''
    const spend = this.spendWords()
    const state = reason === 'cancelled' ? 'stopped by Ctrl+C' : reason === 'deadline' ? 'stopped at its time limit' : reason === 'idle' ? 'stopped after no use' : reason === 'operator' ? 'stopped by mercury cloud down from another terminal' : reason === 'network-limit' ? 'stopped at its network charge limit' : reason === 'completed' ? 'done' : reason
    const after = this.vendor === 'modal'
      ? r.estimatedComputeUsd !== undefined
        ? `the sandbox is ended · ${approxMoney(r.estimatedComputeUsd)} of compute` + (reason === 'completed' || reason === 'failed' ? ' · a volume and network are extra' : '')
        : 'the sandbox is ended'
      : this.vendor === 'vast'
        ? r.estimatedComputeUsd !== undefined
          ? `the machine is destroyed, and Vast.ai no longer lists it · ${approxMoney(r.estimatedComputeUsd)} for the machine and its disk, ${this.vastNet === 'network free' ? 'network free' : 'network extra'}`
          : 'the machine is destroyed, and Vast.ai no longer lists it'
        : (reason === 'cancelled' || reason === 'operator' ? 'the agent was ended there · ' : '') + 'Mercury’s folder is removed · the machine stays on'
    this.terminal.line(join([this.target, state, time, spend, after]))
    if (reason === 'failed' && this.startedAny) this.terminal.line(`Its log again: mercury cloud logs ${this.id}`)
    if (this.commits > 0 && this.ref) {
      this.terminal.line(`They were written on that machine. Read them before you merge: git diff HEAD...${this.ref} | cat -v`)
    }
    this.finish = undefined
  }
}

class CloudAttachPresentation implements CloudSessionPresentation {
  private readonly inner: CloudAgentPresentation | CloudCiPresentation

  constructor(rest: string[], out: CloudStream = process.stdout, tell?: (words: string) => void, now?: () => number) {
    const id = rest[0]
    const isCi = Boolean(id && /^run-[0-9a-f-]{36}$/.test(id) && existsSync(pathJoin(hostDirectory(), 'runners', `${id}.ci`)))
    if (isCi && id) {
      const ci = new CloudCiPresentation([], out, tell, now, undefined, true)
      try {
        const record = readRunnerRecord(id) as AnyRunnerRecord
        const boxes = listBoxes()
        const target = resolveTarget(record, boxes)
        let parts = 1
        try {
          const saved = JSON.parse(readFileSync(pathJoin(hostDirectory(), 'runners', `${id}.ci`), 'utf8')) as { shards?: unknown }
          if (typeof saved.shards === 'number' && saved.shards >= 1) parts = saved.shards
        } catch {}
        ci.seedAttach({
          target,
          vendor: record.vendor,
          id,
          expires: record.expiresAt,
          rate: record.vendor === 'box' ? undefined : record.pricePerHour,
        }, parts)
      } catch {}
      this.inner = ci
      return
    }
    const agent = new CloudAgentPresentation([], out, tell, now, undefined, true)
    if (id && /^run-[0-9a-f-]{36}$/.test(id)) {
      try {
        const record = readRunnerRecord(id) as AnyRunnerRecord
        const boxes = listBoxes()
        const target = resolveTarget(record, boxes)
        const relay = readRelayLedger(id)
        agent.seedAttach({
          target,
          vendor: record.vendor,
          id,
          expires: record.expiresAt,
          rate: record.vendor === 'box' ? undefined : record.pricePerHour,
        }, relay?.maxUsd)
      } catch {}
    }
    this.inner = agent
  }
  readonly write = (line: string): void => this.inner.write(line)
  readonly print = (text: string): void => this.inner.print(text)
  close(): void { this.inner.close() }
}

class CloudLsPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal

  constructor(out: CloudStream = process.stdout, private readonly now: () => number = Date.now) {
    this.terminal = new CloudTerminal(out, false)
  }

  readonly write = (line: string): void => { this.terminal.line(line) }

  readonly print = (text: string): void => {
    const lines = presentCommandUsage('ls', text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  renderLs(records: readonly AnyRunnerRecord[]): void {
    if (records.length === 0) {
      this.terminal.line('No runners yet. Start one: mercury cloud ci --target box:NAME -- COMMAND')
      return
    }
    const now = this.now()
    const boxes = listBoxes()
    const running: AnyRunnerRecord[] = []
    const toClear: AnyRunnerRecord[] = []
    const ended: AnyRunnerRecord[] = []
    for (const r of records) {
      const expired = Date.parse(r.expiresAt) <= now
      if (r.status === 'released') ended.push(r)
      else if (r.status === 'unconfirmed' && r.vendor === 'box' && expired) ended.push(r)
      else if (r.status === 'unconfirmed' || (r.status === 'running' && expired)) toClear.push(r)
      else running.push(r)
    }
    const cutoff = now - 24 * 60 * 60 * 1000
    const recentEnded = ended.filter(r => {
      const stamp = (r as { endedAt?: string }).endedAt ?? r.startedAt
      const parsed = Date.parse(stamp)
      return Number.isNaN(parsed) || parsed >= cutoff
    })
    const olderCount = ended.length - recentEnded.length

    if (running.length > 0) {
      let rentalRateSum = 0
      let rentalComputeSum = 0
      let modelSpendSum = 0
      const rows: string[] = []
      for (const record of running) {
        const target = resolveTarget(record, boxes)
        const relay = readRelayLedger(record.id)
        const what = inferRunnerKind(record, relay !== undefined)
        const startedMs = Date.parse(record.startedAt)
        const elapsedMs = Math.max(0, now - startedMs)
        const rate = record.vendor === 'box' || typeof record.pricePerHour !== 'number' || !Number.isFinite(record.pricePerHour) ? undefined : record.pricePerHour
        const rentalCompute = record.vendor === 'box' || rate === undefined
          ? 0
          : rate * Math.min(record.providerSeconds || 0, elapsedMs / 1000) / 3600
        if (rate !== undefined) {
          rentalRateSum += rate
          rentalComputeSum += rentalCompute
        }
        if (relay) modelSpendSum += relay.spentUsd
        if (record.status === 'opening') {
          rows.push('  ' + join([target, what, 'opening', `started ${formatDuration(elapsedMs)} ago`, record.id]))
        } else {
          const rentalParts = rate === undefined ? [] : [`${money(rate)}/hr`, `${approxMoney(rentalCompute)} so far`]
          const spendPart = relay ? `${countWord(relay.calls, 'call')}, ${approxMoney(relay.spentUsd)} of ${exactMoney(relay.maxUsd)}` : ''
          rows.push('  ' + join([target, what, `running ${formatDuration(elapsedMs)}`, ...rentalParts, `ends by ${clock(record.expiresAt)}`, spendPart, record.id]))
        }
      }
      const heading = ['RUNNING', String(running.length)]
      if (rentalRateSum > 0) heading.push(`${money(rentalRateSum)}/hr now`)
      if (modelSpendSum > 0 && rentalComputeSum === 0) heading.push(`${approxMoney(modelSpendSum)} of model calls so far`)
      else if (modelSpendSum + rentalComputeSum > 0) heading.push(`${approxMoney(modelSpendSum + rentalComputeSum)} so far`)
      this.terminal.line(join(heading))
      for (const row of rows) this.terminal.line(row)
    }

    if (toClear.length > 0) {
      let mayBillSum = 0
      const clearRows: string[] = []
      for (const record of toClear) {
        const target = resolveTarget(record, boxes)
        const relay = readRelayLedger(record.id)
        const what = inferRunnerKind(record, relay !== undefined)
        if (record.status === 'unconfirmed') {
          const cause = shortCause(record.reason)
          const rate = record.vendor === 'box' || typeof record.pricePerHour !== 'number' || !Number.isFinite(record.pricePerHour) ? undefined : record.pricePerHour
          if (rate !== undefined) mayBillSum += rate
          if (record.vendor === 'vast') {
            const inst = record.resourceId ? `Vast.ai instance ${record.resourceId}` : ''
            const stateWord = cause ? `destroy not confirmed (${cause})` : 'destroy not confirmed'
            clearRows.push('  ' + join([target, inst, what, stateWord, rate !== undefined ? `may still bill ${money(rate)}/hr` : '', record.id]))
          } else {
            const mayBill = rate !== undefined && record.vendor === 'modal' ? `may bill ${money(rate)}/hr until ${clock(record.expiresAt)}` : ''
            clearRows.push('  ' + join([target, what, 'cleanup not confirmed', cause, mayBill, record.id]))
          }
        } else {
          clearRows.push('  ' + join([target, what, `past its time limit since ${clock(record.expiresAt)}`, record.id]))
        }
      }
      this.terminal.line(join(['TO CLEAR', String(toClear.length), mayBillSum > 0 ? `may still bill ${money(mayBillSum)}/hr` : '', 'mercury cloud down <id> checks each and clears it']))
      for (const row of clearRows) this.terminal.line(row)
    }
    if (recentEnded.length > 0) {
      this.terminal.line(`ENDED · ${recentEnded.length} in the last 24 hours`)
      for (const record of recentEnded) {
        const target = resolveTarget(record, boxes)
        const what = inferRunnerKind(record, false)
        const stamp = (record as { endedAt?: string }).endedAt ?? (record.status === 'unconfirmed' ? record.expiresAt : record.startedAt)
        const stateText = record.status === 'unconfirmed' ? 'ended at its time limit · cleanup not confirmed' : reasonWords(record.reason)
        this.terminal.line('  ' + join([target, what, stateText, clock(stamp), record.id]))
      }
    }

    if (olderCount > 0) {
      this.terminal.line(`${olderCount} older ${olderCount === 1 ? 'runner is' : 'runners are'} not shown · mercury cloud ls --json lists every one`)
    }
    this.terminal.line('mercury cloud attach <id> follows a running runner · logs <id> prints its log · down <id> stops it')
  }
  close(): void {}
}

class CloudLogPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal
  private id = ''
  private running = false
  private inner?: CloudCiPresentation | CloudAgentPresentation

  constructor(private readonly out: CloudStream = process.stdout, private readonly now: () => number = Date.now) {
    this.terminal = new CloudTerminal(out, false)
  }

  beginLogs(id: string): void {
    this.id = id
    const record = readRunnerRecord(id) as AnyRunnerRecord
    const boxes = listBoxes()
    const target = resolveTarget(record, boxes)
    const what = inferRunnerKind(record, readRelayLedger(id) !== undefined)
    this.running = record.status === 'running' || record.status === 'opening'
    this.terminal.line(`Log of runner ${id} · ${target} · started ${clock(record.startedAt)}`)
    const seed: ReplaySeed = {
      target,
      vendor: record.vendor,
      id,
      expires: record.expiresAt,
      rate: record.vendor === 'box' ? undefined : record.pricePerHour,
    }
    this.inner = what === 'agent'
      ? new CloudAgentPresentation([], this.out, () => {}, this.now, seed)
      : new CloudCiPresentation([], this.out, () => {}, this.now, seed)
  }
  readonly write = (line: string): void => {
    const trimmed = line.trimEnd()
    if (!trimmed) return
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      this.terminal.line(trimmed)
      return
    }
    if (parsed.type === 'omitted') {
      if (typeof parsed.events === 'number') this.terminal.line(`… ${parsed.events} earlier lines are no longer kept`)
      else if (typeof parsed.bytes === 'number') this.terminal.line(`… one line too large to keep (${formatFileSize(parsed.bytes)})`)
      return
    }
    if (parsed.type === 'cursor') {
      this.inner?.close()
      if (this.running && typeof parsed.next === 'number') {
        this.terminal.line(`Still running. Later lines: mercury cloud logs ${this.id} --from ${parsed.next} · follow it live: mercury cloud attach ${this.id}`)
      }
      return
    }
    this.inner?.write(trimmed)
  }

  readonly print = (text: string): void => {
    const lines = presentCommandUsage('logs', text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {
    this.inner?.close()
  }
}

class CloudDownPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal

  constructor(out: CloudStream = process.stdout, private readonly now: () => number = Date.now) {
    this.terminal = new CloudTerminal(out)
  }

  readonly write = (line: string): void => { this.terminal.line(line) }

  readonly print = (text: string): void => {
    this.terminal.stop()
    const lines = presentCommandUsage('down', text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  async runDown(id: string, release: () => Promise<void>, forget: () => void): Promise<number> {
    const record = readRunnerRecord(id) as AnyRunnerRecord
    if (record.status === 'released') {
      forget()
      this.terminal.line(`Runner ${id} had already ended (${reasonWords(record.reason)}). Nothing was changed.`)
      return 0
    }
    const target = resolveTarget(record, listBoxes())
    const vendor = record.vendor
    const rate = vendor === 'box' ? undefined : record.pricePerHour
    const started = this.now()
    const waitWord = vendor === 'vast' ? 'destroying the machine…' : 'stopping the runner…'
    this.terminal.wait(width => fitStatus(`${target} · `, waitWord, ` ${formatDuration(Math.max(0, this.now() - started))}`, [], width))
    try {
      await release()
      forget()
      this.terminal.stop()
      this.terminal.line(vendor === 'modal'
        ? `${target} · sandbox ended · its compute bills nothing more · a volume you named still does`
        : vendor === 'vast'
          ? `${target} · the machine is destroyed, and Vast.ai no longer lists it`
          : `${target} · runner stopped · Mercury’s folder and its processes are removed · the machine stays on`)
      return 0
    } catch (error) {
      this.terminal.stop()
      const text = error instanceof Error ? error.message : String(error)
      const lines = presentSharedError('ci', target, id, vendor, rate, record.expiresAt, text)
      if (lines) { for (const line of lines) this.terminal.line(line) }
      else this.terminal.line(text)
      return 1
    }
  }

  close(): void {
    this.terminal.stop()
  }
}

class CloudModePresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal
  private readonly requested?: string

  constructor(rest: string[], out: CloudStream = process.stdout, private readonly currentMode: () => CloudRunnerMode = () => getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT) {
    this.terminal = new CloudTerminal(out, false)
    this.requested = rest[0]
  }

  readonly write = (line: string): void => { this.terminal.line(line) }

  readonly print = (text: string): void => {
    if (text === 'off') {
      this.terminal.line(this.requested === 'off'
        ? 'Cloud runners: off · nothing new starts · a runner already started goes on: mercury cloud ls'
        : 'Cloud runners: off · mercury cloud ci and agent start nothing · turn on: mercury cloud mode ask')
      return
    }
    if (text === 'ask') {
      this.terminal.line('Cloud runners: ask · Mercury asks here before each start · change: mercury cloud mode off, or auto')
      return
    }
    if (text === 'auto') {
      this.terminal.line('Cloud runners: auto · starts are not asked, an agent’s included · change: mercury cloud mode ask, or off')
      return
    }
    if (text === 'Cloud runner mode unchanged.') {
      this.terminal.line(`Cloud runners stay ${this.currentMode()}.`)
      return
    }
    const inside = ownYesReason(text)
    if (inside !== undefined && this.requested) {
      this.terminal.line(`Turning cloud runners on needs your own yes, and ${inside}, so the mode is unchanged. Run mercury cloud mode ${this.requested} in a terminal of your own, outside a Mercury session.`)
      return
    }
    const lines = presentCommandUsage('mode', text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {}
}

class CloudUnknownPresentation implements CloudSessionPresentation {
  private readonly terminal: CloudTerminal

  constructor(private readonly action: string, out: CloudStream = process.stdout) {
    this.terminal = new CloudTerminal(out, false)
  }

  readonly write = (line: string): void => { this.terminal.line(line) }

  readonly print = (text: string): void => {
    const lines = presentCommandUsage(this.action, text)
    if (lines) { for (const line of lines) this.terminal.line(line); return }
    this.terminal.line(text)
  }

  close(): void {}
}

export function createCloudSession(action: string | undefined, rest: string[], out: CloudStream = process.stdout, tell?: (words: string) => void, now?: () => number): CloudSessionPresentation | undefined {
  if (action === 'ci') return new CloudCiPresentation(rest, out, tell, now)
  if (action === 'agent') return new CloudAgentPresentation(rest, out, tell, now)
  if (action === 'attach') return new CloudAttachPresentation(rest, out, tell, now)
  if (action === 'ls') return new CloudLsPresentation(out, now)
  if (action === 'logs') return new CloudLogPresentation(out, now)
  if (action === 'down') return new CloudDownPresentation(out, now)
  if (action === 'mode') return new CloudModePresentation(rest, out)
  if (action === 'profile') return undefined
  if (action && action !== '--help' && action !== '-h') return new CloudUnknownPresentation(action, out)
  return undefined
}

export function cloudLogLines(id: string, columns: number): string[] {
  const lines: string[] = []
  const view = new CloudLogPresentation({ columns, write: words => { lines.push(...words.replace(/\n$/u, '').split('\n')) }, cursorTo: () => {}, clearLine: () => {} })
  view.beginLogs(id)
  for (const line of readRunnerEvents(id).lines) view.write(line)
  view.close()
  return lines
}

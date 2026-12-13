import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { composeCloudCiArgs, loadSavedCiProfile, summarizeCloudCiRun } from '../../integrations/skills/cloudCiSkill.js'
import { CiBudget, ciProviderName, type CiProvider } from '../../models/hosting/compute/ciBudget.js'
import { modalComputeRate } from '../../models/hosting/costs.js'
import { prepareVastRental, type VastRentSpec } from '../../models/hosting/compute/rental.js'
import { hostDirectory } from '../../models/hosting/store.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { daemonControlRpc } from '../../daemon/control/controlSocket.js'
import { spawnedDaemonLives } from '../../daemon/control/ownedDaemon.js'
import { hostRefusal, processArgv, type PeerProcess } from '../../platform/processes/operatorCaller.js'
import { peerDoor, type PeerDoor } from '../../platform/processes/peerDoor.js'
import type { PeerRead } from '../../platform/processes/peerProcess.js'
import { CLOUD_RUNNER_MODE_DEFAULT } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { CLOUD_WORDS as words } from './words.js'

type CiWindow = {
  readonly session: string
  readonly repo: string
  readonly logDir: string
  readonly host: PeerProcess
}

export type CiGrant = CiWindow & {
  readonly digest: string
  readonly target: string
  readonly capUsd?: number
  readonly vast?: { readonly askId?: number; readonly maxHourlyUsd: number; readonly maxNetworkUsd?: number }
  readonly maxSeconds: number
  readonly maxShards: number
  readonly runs: number
  runsLeft: number
}

type StartCi = (args: string[], io: { budget?: CiBudget; cwd: string; signal: AbortSignal; write(line: string): void; print(text: string): void }) => Promise<number>
type Held = CiWindow & {
  start: StartCi
  manual?: CiGrant
  budgets: Map<CiProvider, CiBudget>
  door: PeerDoor
  folder?: string
}
type Frame = { say: string } | { exit: number }

const SAID_MAX = 1500
const held = new Map<string, Held>()
let swept = false

export const vastOffer = (maxSeconds: number, askId: number | undefined, maxNetworkUsd?: number): VastRentSpec => ({
  vendor: 'vast', maxMs: maxSeconds * 1000, idleMs: 300_000, ...(askId === undefined ? {} : { askId }), ...(maxNetworkUsd === undefined ? {} : { maxNetworkUsd }),
})
function addressFile(session: string): string {
  if (!/^[0-9a-f-]{36}$/.test(session)) throw new Error('A cloud grant is named by a session id.')
  return join(hostDirectory(), 'grants', session)
}

export const ciGrantOf = (session: string): CiGrant | undefined => held.get(session)?.manual
export const ciBudgetsOf = (session: string): CiBudget[] => [...(held.get(session)?.budgets.values() ?? [])]

function close(entry: Held): Promise<void>[] {
  const { session } = entry
  if (held.get(session) !== entry) return []
  held.delete(session)
  const stopping = [...entry.budgets.values()].map(budget => budget.withdraw())
  void entry.door.shut()
  rmSync(addressFile(session), { force: true })
  if (entry.folder !== undefined) rmSync(entry.folder, { recursive: true, force: true })
  return stopping
}

export function withdrawCiGrant(session: string): void {
  const entry = held.get(session)
  if (!entry) return
  delete entry.manual
  if (!entry.budgets.size) close(entry)
}

export async function withdrawCiBudget(session: string, budget: CiBudget): Promise<void> {
  const entry = held.get(session)
  if (entry?.budgets.get(budget.vendor) !== budget) return
  entry.budgets.delete(budget.vendor)
  if (!entry.budgets.size && !entry.manual) close(entry)
  await budget.withdraw()
}

export async function grantCi(grant: CiGrant, start: StartCi): Promise<void> {
  const entry = await open(grant, start)
  entry.manual = grant
}

export async function grantCiBudget(grant: CiWindow, budget: CiBudget, start: StartCi): Promise<CiBudget> {
  const entry = await open(grant, start)
  const existing = entry.budgets.get(budget.vendor)
  if (existing) {
    existing.change(budget.amount)
    return existing
  }
  entry.budgets.set(budget.vendor, budget)
  return budget
}

async function open(grant: CiWindow, start: StartCi): Promise<Held> {
  const prior = held.get(grant.session)
  if (prior) {
    if (prior.host.pid === grant.host.pid && prior.host.startedAtMs === grant.host.startedAtMs && prior.repo === grant.repo) return prior
    close(prior)
  }
  const folder = process.platform === 'win32' ? undefined : mkdtempSync(join(tmpdir(), 'mercury-cloud-'))
  const address = folder === undefined ? `\\\\.\\pipe\\mercury-cloud-${randomUUID()}` : join(folder, 'grant.sock')
  const door = peerDoor(address, (socket, peer) => { void answer(entry, socket, peer) })
  const entry: Held = { ...grant, start, door, folder, budgets: new Map() }
  try {
    await door.open()
    mkdirSync(dirname(addressFile(grant.session)), { recursive: true, mode: 0o700 })
    publishAtomicSync(addressFile(grant.session), address + '\n', { mode: 0o600 })
  } catch (error) {
    void door.shut()
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
    throw error
  }
  held.set(grant.session, entry)
  if (!swept) {
    swept = true
    registerCleanup(async () => { await Promise.all([...held.values()].flatMap(close)) })
  }
  return entry
}

async function composed(grant: CiGrant, signal: AbortSignal): Promise<string[] | { refused: string }> {
  const unfit = (error: unknown): { refused: string } => ({ refused: `${errorMessage(error)} ${words.profileFix}` })
  let saved: ReturnType<typeof loadSavedCiProfile>
  try { saved = loadSavedCiProfile(grant.repo) } catch (error) { return unfit(error) }
  if (saved === undefined) return { refused: words.profileGone }
  if (saved.digest !== grant.digest) return { refused: words.profileChanged }
  let target = grant.target
  if (grant.vast !== undefined) {
    try {
      const { offer } = await prepareVastRental(vastOffer(grant.maxSeconds, grant.vast.askId, grant.vast.maxNetworkUsd), signal)
      if (offer.dphTotal > grant.vast.maxHourlyUsd) return { refused: words.vastDearer(offer.dphTotal, grant.vast.maxHourlyUsd) }
      target = `vast:${offer.id}`
    } catch (error) { return { refused: errorMessage(error) } }
  }
  try {
    return composeCloudCiArgs(saved.profile, { target, ...(grant.capUsd === undefined ? {} : { capUsd: grant.capUsd }), ...(grant.vast?.maxNetworkUsd === undefined ? {} : { maxNetworkUsd: grant.vast.maxNetworkUsd }), maxSeconds: grant.maxSeconds, maxShards: grant.maxShards }).args
  } catch (error) { return unfit(error) }
}

const realPath = (path: string | undefined): string | undefined => {
  try {
    return path !== undefined && isAbsolute(path) ? realpathSync(path) : undefined
  } catch {
    return undefined
  }
}

const HEAP_SIZE_OPTION = /^--max-(?:semi|old)-space-size=\d+$/

function ciArguments(argv: readonly string[] | null): string[] | undefined {
  if (argv === null) return undefined
  const [runtime = '', ...rest] = argv
  const at = rest.findIndex(word => !HEAP_SIZE_OPTION.test(word))
  const [entry, ...verb] = at < 0 ? [] : rest.slice(at)
  const ownEntry = realPath(process.argv[1])
  return /(?:^|[\\/])node(?:\.exe)?$/.test(runtime) && ownEntry !== undefined && realPath(entry) === ownEntry && verb[0] === 'cloud' && verb[1] === 'ci' ? verb.slice(2) : undefined
}

export async function grantHost(session: string): Promise<{ host: PeerProcess } | { refused: string }> {
  const focused = await daemonControlRpc({ op: 'sessionControl', action: 'focus', sessionId: session, by: `operator:${process.pid}` }, { timeoutMs: 10_000, knowHost: true })
  const host = focused.answeredBy
  if (!focused.ok || host === undefined) return { refused: words.hostUnknown }
  if (spawnedDaemonLives(host.pid)) return { host }
  const refused = await hostRefusal(host)
  return refused === null ? { host } : { refused: words.hostUntold(refused) }
}

async function asksForSession(asker: PeerProcess, grant: Held): Promise<string | string[]> {
  const placed = await daemonControlRpc({ op: 'process-session', pid: asker.pid, startedAtMs: asker.startedAtMs, sessionId: grant.session }, { timeoutMs: 10_000, host: grant.host })
  if (!placed.ok && (placed.code === 'EHOST' || placed.code === 'ENOCONN')) {
    close(grant)
    return words.hostGone
  }
  if (!placed.ok || placed.op !== 'process-session' || placed.session !== grant.session) return words.notThisSession
  return ciArguments(await processArgv(asker.pid)) ?? words.notPlainCi
}

function budgetRequest(entry: Held, args: string[]): { args: string[]; budget: CiBudget; target: string } | string {
  const end = args.indexOf('--')
  const flags = args.slice(0, end < 0 ? args.length : end)
  const at = flags.indexOf('--target')
  const target = at < 0 ? undefined : flags[at + 1]
  const vendor = target?.split(':')[0]
  if (!target || (vendor !== 'vast' && vendor !== 'modal')) return words.budgetUsage
  const budget = entry.budgets.get(vendor)
  if (!budget) return words.noBudget(ciProviderName(vendor))
  if (vendor === 'modal' && !flags.includes('--cap-usd')) args.unshift('--cap-usd', String(modalComputeRate * 24))
  return { args, budget, target }
}

async function answer(entry: Held, socket: Socket, peer: PeerRead): Promise<void> {
  const send = (frame: Frame): void => { if (!socket.destroyed) socket.write(JSON.stringify(frame) + '\n') }
  const stop = new AbortController()
  socket.on('error', () => stop.abort(new Error('cancelled')))
  socket.on('close', () => stop.abort(new Error('cancelled')))
  socket.resume()
  let code = 1
  try {
    const request = 'unread' in peer ? words.notThisSession : await asksForSession(peer, entry)
    if (typeof request === 'string') { send({ say: request }); return }
    if (held.get(entry.session) !== entry) { send({ say: words.noGrant }); return }
    if (request[0] === 'status' && (request.length === 1 || request.length === 2 && request[1] === '--json')) {
      const budgets = ciBudgetsOf(entry.session)
      await Promise.all(budgets.map(budget => budget.refresh()))
      send({ say: budgets.map(budget => budget.status()).join('\n') || words.noBudget() })
      code = 0
      return
    }
    if ((getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT) === 'off') { send({ say: words.offForGrant }); return }
    const grant = entry.manual
    let args: string[], target: string, budget: CiBudget | undefined
    if (request[0] === 'run') {
      const run = budgetRequest(entry, request.slice(1))
      if (typeof run === 'string') { send({ say: run }); return }
      args = run.args
      target = run.target
      budget = run.budget
    } else {
      if (request.length && (request.length !== 1 || request[0] !== '--json')) { send({ say: words.notPlainCi }); return }
      if (!grant) { send({ say: words.budgetUsage }); return }
      if (grant.runsLeft < 1) { send({ say: words.grantUsed(grant.runs) }); return }
      grant.runsLeft -= 1
      const plan = await composed(grant, stop.signal)
      if (!Array.isArray(plan)) { grant.runsLeft += 1; send({ say: plan.refused }); return }
      if (held.get(entry.session)?.manual !== grant) { send({ say: words.noGrant }); return }
      args = plan
      target = grant.target
    }
    const signal = budget ? AbortSignal.any([stop.signal, budget.signal]) : stop.signal
    signal.throwIfAborted()
    const rows: Record<string, unknown>[] = []
    const said: string[] = []
    let log = ''
    mkdirSync(entry.logDir, { recursive: true, mode: 0o700 })
    const keep = (row: Record<string, unknown>): void => {
      rows.push(row)
      if (row.type === 'lease' && typeof row.runner === 'string') {
        log = join(entry.logDir, row.runner + '.log')
        writeFileSync(log, '', { mode: 0o600 })
        send({ say: budget ? words.budgetStarted(row.runner, target, budget.status()) : words.started(row.runner, target, grant!.runsLeft) })
      }
      if (log === '') return
      const text = typeof row.text === 'string' ? stripTerminalControls(row.text) : ''
      if ((row.type === 'log' || row.type === 'build' || row.type === 'setup') && text !== '') appendFileSync(log, text.split('\n').map(line => `[${row.type === 'build' ? 'build' : row.type === 'setup' ? 'setup' : 'shard ' + String(row.shard)}] ${line}\n`).join(''), { mode: 0o600 })
      if (row.type === 'setup-verdict') appendFileSync(log, `[setup] exit ${String(row.code)} after ${String(row.wallMs)} ms\n`, { mode: 0o600 })
      if (row.type === 'verdict') appendFileSync(log, `[shard ${String(row.shard)}] exit ${String(row.code)} after ${String(row.wallMs)} ms\n`, { mode: 0o600 })
    }
    code = await entry.start(['ci', ...args], { cwd: entry.repo, signal, budget, write: line => keep(JSON.parse(line) as Record<string, unknown>), print: text => { said.push(text) } })
    const leased = rows.find(row => row.type === 'lease')
    const ended = rows.find(row => row.type === 'finished' || row.type === 'detached')
    const told = said.join('\n')
    const balance = budget?.status()
    send({ say: [...(ended === undefined ? [] : [summarizeCloudCiRun(rows, log)]), ...(ended?.reason === 'operator' ? [words.stopped(leased?.vendor)] : []), told.length > SAID_MAX ? told.slice(0, SAID_MAX) + '…' : told, balance && !told.includes(balance) ? balance : undefined].filter(Boolean).join('\n') })
  } catch (error) {
    send({ say: errorMessage(error) })
  } finally {
    send({ exit: code })
    socket.end()
  }
}

export function askGrantedCi(session: string, print: (text: string) => void): Promise<number> {
  return new Promise(done => {
    let code: number | undefined
    let pending = ''
    let address: string
    try { address = readFileSync(addressFile(session), 'utf8').trim() } catch { print(words.noGrant); done(1); return }
    const socket = connect(address)
    socket.setEncoding('utf8')
    socket.on('data', (text: string) => {
      const lines = (pending + text).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const frame = JSON.parse(line) as Frame
        if ('say' in frame) { if (frame.say !== '') print(frame.say) } else code = frame.exit
      }
    })
    socket.on('error', () => { print(words.noGrant); done(1) })
    socket.on('close', hadError => {
      if (hadError) return
      if (code === undefined) print(words.screenLeft)
      done(code ?? 1)
    })
  })
}
